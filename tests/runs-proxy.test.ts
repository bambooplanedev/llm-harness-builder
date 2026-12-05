import { test, expect } from 'vitest'
import { writeFile, readFile, appendFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { RunStore } from '../src/server/runs.js'
import { TraceWriter } from '../src/core/trace.js'
import { startServer } from '../src/server/index.js'
import { tmp } from './helpers.js'

const deadPid = spawnSync(process.execPath, ['-e', '0']).pid!
const proxyRun = (dir: string, id: string, pid: number) => writeFile(join(dir, `${id}.jsonl`), [
  { meta: { id, harness: 'oc', task: 't', workdir: '', started: 1, proxy: { upstream: 'http://u', pid } } },
  { seq: 0, turn: 1, ts: 1, type: 'llm_request', payload: {} },
].map(l => JSON.stringify(l) + '\n').join(''))

test('ensureDone leaves a proxy run alone while its proxy lives, and repairs it once the proxy is gone', async () => {
  const dir = await tmp('lhb-runs-')
  await proxyRun(dir, 'live0001', process.pid); await proxyRun(dir, 'dead0001', deadPid)
  const store = new RunStore(dir)
  expect(await store.ensureDone('live0001')).toBeNull()
  expect(await readFile(join(dir, 'live0001.jsonl'), 'utf8')).not.toContain('"done"')
  expect(await store.ensureDone('dead0001')).toMatchObject({ type: 'done', reason: 'aborted', seq: 1 })
})

test('TraceWriter takes its id from the caller', async () => {
  const dir = await tmp('lhb-runs-')
  const w = new TraceWriter(dir, false, 'abcd1234')
  await w.open({ harness: 'h', task: 't', workdir: '', started: 1, proxy: { upstream: 'http://u', pid: 1 } })
  const meta = JSON.parse((await readFile(join(dir, 'abcd1234.jsonl'), 'utf8')).split('\n')[0]).meta
  expect(meta).toMatchObject({ id: 'abcd1234', proxy: { upstream: 'http://u', pid: 1 } })
})

test('list() reports active only for a run this store\'s own start() is running, never for a proxy run', async () => {
  const dir = await tmp('lhb-runs-')
  await proxyRun(dir, 'live0003', process.pid) // a live proxy run: not started by this store, so never "active" here
  const store = new RunStore(dir)
  const list = await store.list()
  expect(list.find(r => r.id === 'live0003')).toMatchObject({ active: false })
})

test('the events stream of a live proxy run ends without done, and a reconnect sends only newer events', async () => {
  const dir = await tmp('lhb-runs-'), hd = await tmp('lhb-h-')
  await proxyRun(dir, 'live0002', process.pid)
  const srv = await startServer({ port: 0, runsDir: dir, harnessesDir: hd })
  try {
    const url = `http://127.0.0.1:${srv.port}/api/runs/live0002/events`
    const first = await (await fetch(url)).text()
    expect(first).toContain('"llm_request"'); expect(first).not.toContain('"done"')
    await appendFile(join(dir, 'live0002.jsonl'), JSON.stringify({ seq: 1, turn: 1, ts: 2, type: 'llm_response', raw: {}, content: 'x', latencyMs: 1 }) + '\n')
    const again = await (await fetch(url, { headers: { 'last-event-id': '0' } })).text()
    expect(again).not.toContain('"llm_request"'); expect(again).toContain('"llm_response"')
    expect(await readFile(join(dir, 'live0002.jsonl'), 'utf8')).not.toContain('"done"')
  } finally { srv.close() }
})

test('list() carries the Claude Code session fields from meta', async () => {
  const dir = await tmp('lhb-runs-')
  const line = (id: string, extra: object) => writeFile(join(dir, `${id}.jsonl`), JSON.stringify({ meta: { id, harness: 'oc', task: 't', workdir: '', started: 1, ...extra } }) + '\n' + JSON.stringify({ seq: 0, turn: 1, ts: 1, type: 'llm_request', payload: {} }) + '\n')
  await line('sub00001', { session: 's1', agent: 'agent-1', parent: 'main', agentType: 'Explore' }); await line('plain001', {})
  const list = await new RunStore(dir).list()
  expect(list.find(r => r.id === 'sub00001')).toMatchObject({ session: 's1', agent: 'agent-1', parent: 'main', agentType: 'Explore' })
  const plain = list.find(r => r.id === 'plain001')!
  for (const k of ['session', 'agent', 'parent', 'agentType']) expect(plain).not.toHaveProperty(k)
})

test('list() carries what checked a run: a final check right before its end, else nothing; a bench\'s verdict wins', async () => {
  const dir = await tmp('lhb-runs-')
  const run = (id: string, ...evs: object[]) => writeFile(join(dir, `${id}.jsonl`), [{ meta: { id, harness: 'h', task: 't', workdir: '', started: 1 } }, ...evs].map(e => JSON.stringify(e)).join('\n') + '\n')
  const check = (passed: boolean) => ({ seq: 1, turn: 2, ts: 1, type: 'final_check', command: 'npm test', passed, output: '' })
  const done = (reason: string) => ({ seq: 2, turn: 2, ts: 1, type: 'done', reason, turns: 2, toolCallCount: 1 })
  const reply = { seq: 1, turn: 2, ts: 1, type: 'llm_response', raw: {}, content: 'x', latencyMs: 1 }
  await run('pass0001', check(true), done('final'))
  await run('fail0001', check(false), done('repeat_loop'))
  await run('unch0001', reply, done('final'))
  await run('earl0001', check(false), reply, done('max_turns')) // the check is not what it ended on
  await run('torn0001', '{"seq":1,"ty' as never, done('final'))
  await run('bnch0001', reply, done('final'))
  await writeFile(join(dir, 'b.json'), JSON.stringify({ version: 1, date: '2026-01-01', harnesses: [{ name: 'h', config: { backend: {} },
    runs: [{ trace: 'bnch0001', verdict: 'FAIL' }, { trace: 'pass0001', verdict: 'nonsense' }, null] }] }))
  const list = await new RunStore(dir).list(), of = (id: string) => list.find(r => r.id === id)!
  expect(['pass0001', 'fail0001', 'bnch0001'].map(id => of(id).check)).toEqual([true, false, false])
  for (const id of ['unch0001', 'earl0001', 'torn0001']) expect(of(id), id).not.toHaveProperty('check')
})
