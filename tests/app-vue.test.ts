import { test, expect, afterEach, vi } from 'vitest'
import { createRenderer, nextTick, type App as VueApp } from 'vue'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import App from '../web/src/App.vue'
import { lang, t, tn } from '../web/src/i18n'
import { en } from '../web/src/i18n'
import { setFilm } from '../web/src/film'
import { uk } from '../web/src/uk'
import { readFileSync } from 'node:fs'
import { harness } from './helpers.js'
import { DRAFT_KEY } from '../web/src/draft'
import { NEW_HARNESS } from '../web/src/advanced'
import { DEMO_TASK } from '../src/core/prompts'

// Runs in the `dom` project (vitest.config.ts): .vue files compiled for the browser, so App mounts on the renderer below.
const anthropic = harness({ backend: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-x', temperature: 0.2, maxTokens: 1024, apiKeyEnv: 'ANTHROPIC_API_KEY' } })
const llama = harness({ backend: { kind: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen', temperature: 0.2 } })

/** A DOM-less renderer, enough to mount App, press its buttons and type into v-model boxes: no component-testing dependency. */
type N = { tag: string; text: string; value?: unknown; props: Record<string, any>; on: Record<string, ((e: object) => void)[]>; children: N[]; parent?: N; options: N[]
  addEventListener(type: string, fn: (e: object) => void): void; removeEventListener(): void; getRootNode(): object; showModal(): void; close(): void; open?: boolean; focus(): void; scrollIntoView(): void }
/** The node a page's focus() last landed on: the renderer has no document of its own. */
let focused: N | null = null
const node = (tag: string, text = ''): N => ({ tag, text, props: {}, on: {}, children: [], options: [],
  addEventListener(type, fn) { (this.on[type] ??= []).push(fn) }, removeEventListener() {}, getRootNode: () => ({}),
  showModal() { this.open = true }, close() { this.open = false }, focus() { focused = this }, scrollIntoView() {} })
const all = (n: N): N[] => [n, ...n.children.flatMap(all)]
const textOf = (n: N): string => n.tag === '#comment' ? '' : n.text + n.children.map(textOf).join('')
/** A class token, as a browser's classList: `run-head stuck` still has `run-head`. */
const hasClass = (n: N, c: string) => String(n.props.class ?? '').split(' ').includes(c)
const { createApp } = createRenderer<N, N>({
  createElement: tag => node(tag), createText: t => node('#text', t), createComment: t => node('#comment', t),
  setText: (n, t) => { n.text = t }, setElementText: (n, t) => { n.children = [node('#text', t)] },
  insert: (c, p, anchor) => { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = p; const i = anchor ? p.children.indexOf(anchor) : -1; i < 0 ? p.children.push(c) : p.children.splice(i, 0, c) },
  remove: c => { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = undefined },
  parentNode: n => n.parent ?? null, nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  patchProp: (n, k, _, v) => { n.props[k] = v },
})

const saved = globalThis.fetch, savedConfirm = globalThis.confirm
const apps: VueApp[] = []
/** The browser globals `mount` puts in place: the renderer has none of them. */
const BROWSER = ['sessionStorage', 'addEventListener', 'removeEventListener', 'location', 'history'] as const
// Unmounted, so a poll App keeps while evolve runs never outlives its test; the globals go after, so unmounting still finds them.
afterEach(() => { apps.splice(0).forEach(a => a.unmount()); focused = null; delete (globalThis as { document?: unknown }).document; globalThis.fetch = saved; globalThis.confirm = savedConfirm; lang.value = 'en'; setFilm(false)
  for (const k of BROWSER) delete (globalThis as Record<string, unknown>)[k] })
/** crypto.subtle.digest runs in Node's thread pool, off the page's ticks, and a load and a Save as wait on it: `settle` waits
 *  for every digest in flight, then five more ticks for what follows it, so a slow CI runner sees what a fast laptop does. */
const digest = crypto.subtle.digest.bind(crypto.subtle)
let digesting = 0
vi.spyOn(crypto.subtle, 'digest').mockImplementation((...a: Parameters<SubtleCrypto['digest']>) => { digesting++; return digest(...a).finally(() => digesting--) })
const settle = async () => { for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, 0)); await nextTick(); if (digesting) i = -1 } }
/** Mounts App against a fetch that answers by URL (a function answer gets the body and may return a Response); `infos` counts what the form asked of /api/model-info.
 *  A harness a Save as wrote answers that harness's later GET, as the server does.
 *  It also puts in place a sessionStorage over `opts.storage` (a reload is a second mount on the same Map), window listeners
 *  that record what is added and removed, `location` and a `history.replaceState` that records its URLs and moves `location.search`.
 *  `opts.search` is the page's query at load. */
async function mount(answers: Record<string, unknown>, opts: { storage?: Map<string, string>; search?: string } = {}) {
  const storage = opts.storage ?? new Map<string, string>()
  const added: [string, unknown][] = [], removed: [string, unknown][] = [], replaced: string[] = []
  const location = { search: opts.search ?? '' }
  Object.assign(globalThis, {
    sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, String(v)) }, removeItem: (k: string) => { storage.delete(k) } },
    addEventListener: (type: string, fn: unknown) => { added.push([type, fn]) },
    removeEventListener: (type: string, fn: unknown) => { removed.push([type, fn]) },
    location,
    history: { replaceState: (_: unknown, __: string, url: string) => { replaced.push(url); location.search = new URL(url, 'http://localhost/').search } },
  })
  const calls: { url: string; body?: any }[] = []
  /** What a Save as wrote, kept as the server keeps it: a later bodiless GET of that harness answers with it. */
  const written = new Map<string, unknown>()
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, body })
    if (!body && written.has(url)) return new Response(JSON.stringify(written.get(url)))
    const a = await (typeof answers[url] === 'function' ? (answers[url] as (b: any) => unknown)(body) : answers[url])
    const r = a instanceof Response ? a : new Response(JSON.stringify(a ?? {}))
    if (body && url.startsWith('/api/harnesses/') && r.ok) written.set(url, body)
    return r
  }) as typeof fetch
  const root = node('root')
  const app = createApp(App); apps.push(app); app.mount(root)
  await settle()
  const find = (f: (n: N) => boolean) => all(root).find(f)!
  return {
    root, calls, infos: () => calls.filter(c => c.url === '/api/model-info'), storage, added, removed, replaced,
    unmount: () => { apps.splice(apps.indexOf(app), 1); app.unmount() },
    load: async (name: string) => { find(n => n.tag === 'select').props.onChange({ target: { value: name } }); await settle() },
    refresh: async () => { find(n => n.tag === 'button' && textOf(n) === '↻').props.onClick(); await settle() },
    /** Keystrokes into the model box, then (if `commit`) the change a blur or Enter sends. */
    type: async (text: string, commit: boolean) => {
      const box = find(n => n.props.placeholder === 'or type a model id')
      for (let i = 1; i <= text.length; i++) { box.value = text.slice(0, i); box.on.input?.forEach(f => f({ target: box })); await settle() }
      if (commit) { box.on.change?.forEach(f => f({ target: box })); await settle() }
    },
  }
}

test('with a key the app asks what the model takes only on the refresh button, never by itself', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': anthropic, '/api/runs': [], '/api/models': [], '/api/model-info': { takes: { temperature: false }, takesFrom: 'src' } }
  const app = await mount(answers)
  await app.load('k')
  expect(app.calls.filter(c => c.url !== '/api/preview').at(-1)?.url).toBe('/api/harnesses/k')
  await app.type('claude-y', true)
  expect(app.infos()).toEqual([])
  await app.refresh()
  expect(app.infos().map(c => c.body)).toEqual([{ kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-y', apiKeyEnv: 'ANTHROPIC_API_KEY' }])
  expect(textOf(app.root)).toContain('this knob is not available for this model')
  expect(textOf(app.root)).not.toContain('takes no tools')
  // A structural knob is not a box to lock: the run would be refused, so the warning stands above Run.
  answers['/api/model-info'] = { takes: { tools: false }, takesFrom: 'src' }
  await app.refresh()
  expect(textOf(app.root)).toMatch(/takes no tools \(src\): set toolCalls.mode: "prompted" Switch Tool calls to promptedRun/)
})

test('a keyless openai-compatible server (llama-server) is never asked what the model takes: its answer has no takes, and a router would load the model', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [{ name: 'l' }], '/api/harnesses/l': llama, '/api/runs': [], '/api/models': [] }
  const app = await mount(answers) // the default backend is Ollama with no model; an empty list keeps it so, and the harness's backend loads
  await app.load('l')
  answers['/api/models'] = ['qwen']
  await app.refresh()
  await app.type('qwen2', true)
  expect(app.calls.filter(c => c.url === '/api/models').at(-1)?.body).toEqual({ kind: 'openai', baseUrl: 'http://127.0.0.1:8080/v1' })
  expect(app.infos()).toEqual([])
})

test('ollama without a key: model info once per committed model, not per keystroke', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': ['qwen3:8b'], '/api/model-info': { takes: { think: false }, takesFrom: 'Ollama /api/show' } })
  expect(app.infos().map(c => c.body.model)).toEqual(['qwen3:8b']) // the model the form picked from the list
  await app.type('gemma', false)
  expect(app.infos()).toHaveLength(1)
  await app.type('gemma', true)
  expect(app.infos().map(c => c.body.model)).toEqual(['qwen3:8b', 'gemma'])
})

test('emptying a context box leaves the knob out of the saved harness, an emptied context goes too, and a number puts it back', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [{ name: 'c' }], '/api/harnesses/c': harness({ context: { maxToolOutputChars: 50, budgetTokens: 60 } }), '/api/runs': [], '/api/models': [] }
  const app = await mount(answers)
  await app.load('c')
  const box = (label: string) => { const span = all(app.root).find(n => n.tag === 'label' && textOf(n).startsWith(label))!; return span.parent!.children[span.parent!.children.indexOf(span) + 1] }
  const put = async (label: string, value: string) => { box(label).props.onChange({ target: { value } }); await settle() }
  const saved = async () => {
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Save as')!.props.onClick(); await settle()
    return app.calls.filter(c => c.url.startsWith('/api/harnesses/') && c.body).at(-1)!.body
  }
  await put('max tool output chars', '')
  expect((await saved()).context).toEqual({ budgetTokens: 60 })
  await put('budget tokens', '')
  expect('context' in await saved()).toBe(false)
  await put('budget tokens', '0')
  expect((await saved()).context).toEqual({ budgetTokens: 0 })
  await put('max tool output chars', '99')
  expect((await saved()).context).toEqual({ maxToolOutputChars: 99, budgetTokens: 0 })
})

test('emptying a tools limit box leaves the key out of the saved harness, and a number puts it in', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [{ name: 'c' }], '/api/harnesses/c': harness({ tools: { enabled: ['bash'], approveBash: false, readMaxBytes: 50, bashTimeoutS: 5 } }), '/api/runs': [], '/api/models': [] }
  const app = await mount(answers)
  await app.load('c')
  const box = (label: string) => { const span = all(app.root).find(n => n.tag === 'label' && textOf(n).startsWith(label))!; return span.parent!.children[span.parent!.children.indexOf(span) + 1] }
  const put = async (label: string, value: string) => { box(label).props.onChange({ target: { value } }); await settle() }
  const saved = async () => {
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Save as')!.props.onClick(); await settle()
    return app.calls.filter(c => c.url.startsWith('/api/harnesses/') && c.body).at(-1)!.body.tools
  }
  await put('read_file max bytes', '')
  expect(await saved()).toEqual({ enabled: ['bash'], approveBash: false, bashTimeoutS: 5 })
  await put('bash max bytes', '99')
  await put('bash timeout', '')
  expect(await saved()).toEqual({ enabled: ['bash'], approveBash: false, bashMaxBytes: 99 })
})

test('a decimal comma in the temp box is a decimal point; text that is no number leaves it alone', async () => {
  const app = await mount({ '/api/harnesses': [{ name: 'c' }], '/api/harnesses/c': harness({ backend: { kind: 'ollama', baseUrl: 'http://localhost:11434', model: 'm', temperature: 0.7 } }), '/api/runs': [], '/api/models': [] })
  await app.load('c')
  const span = all(app.root).find(n => n.tag === 'label' && textOf(n) === 'temp')!
  const box = span.parent!.children[span.parent!.children.indexOf(span) + 1]
  const put = async (value: string) => { box.props.onChange({ target: { value } }); await settle() }
  const temp = () => {
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Save as')!.props.onClick()
    return settle().then(() => app.calls.filter(c => c.url.startsWith('/api/harnesses/') && c.body).at(-1)!.body.backend.temperature)
  }
  await put('0,2')
  expect(await temp()).toBe(0.2)
  await put('abc')
  expect(await temp()).toBe(0.2)
})

test('Run without a model says to pick one, not the server\'s field name', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  globalThis.fetch = (async () => new Response(JSON.stringify({ errors: ['backend.model is required'] }), { status: 400 })) as typeof fetch
  all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Run')!.props.onClick(); await settle()
  expect(textOf(app.root)).toContain('pick or type a model first')
})

test('Run is primary and says why it waits: no model, then no workdir', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': [], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const app = await mount(answers)
  const run = () => all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Run')!
  expect(run().props.class).toBe('primary')
  expect(run().props.disabled).toBe(true)
  expect(textOf(run().parent!)).toContain('pick or type a model first')
  answers['/api/models'] = ['m']; await app.refresh()
  expect(run().props.disabled).toBe(true)
  expect(textOf(run().parent!)).toContain('pick a workdir, or Create demo project')
  all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Create demo project')!.props.onClick(); await settle()
  expect(run().props.disabled).toBe(false)
  expect(textOf(run().parent!)).not.toContain('pick ')
})

test('Create demo project fills Workdir; once the run is done, Check shows its verdict as a chip', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' }, '/api/demo/check': { verdict: 'FAIL' } }
  const app = await mount(answers)
  let es: { onmessage?: (m: { data: string }) => void } = {}
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; constructor() { es = this } addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    const button = (t: string) => all(app.root).find(n => n.tag === 'button' && textOf(n) === t)
    button('Create demo project')!.props.onClick(); await settle()
    expect(all(app.root).find(n => n.props.placeholder === '/path/to/project')!.value).toBe('/tmp/lhb-demo-x')
    answers['/api/runs'] = { runId: 'r1' }
    button('Run')!.props.onClick(); await settle()
    answers['/api/runs'] = []
    expect(button('Check')).toBeUndefined() // not before the run is done
    es.onmessage!({ data: JSON.stringify({ seq: 0, turn: 0, ts: 0, type: 'done', reason: 'final' }) }); await settle()
    expect(textOf(app.root)).toContain('runs node --test on the code the model wrote')
    button('Check')!.props.onClick(); await settle()
    expect(app.calls.find(c => c.url === '/api/demo/check')?.body.workdir).toBe('/tmp/lhb-demo-x')
    expect(all(app.root).find(n => n.tag === 'span' && n.props.class?.includes?.('chip') && textOf(n) === 'FAIL')).toBeDefined()
  } finally { globalThis.EventSource = savedES }
})

test('a live run says it waits for your approval, and its turn once a tool result comes back', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const app = await mount(answers)
  let es: { onmessage?: (m: { data: string }) => void } = {}
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; constructor() { es = this } addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    const button = (t: string) => all(app.root).find(n => n.tag === 'button' && textOf(n) === t)
    button('Create demo project')!.props.onClick(); await settle()
    answers['/api/runs'] = { runId: 'r1' }
    button('Run')!.props.onClick(); await settle()
    const send = (e: object) => { es.onmessage!({ data: JSON.stringify(e) }) }
    send({ seq: 0, turn: 1, ts: 0, type: 'approval_required', call: { callId: 'c1', name: 'bash', args: { command: 'ls' } } }); await settle()
    expect(textOf(app.root)).toContain('waiting for your approval')
    send({ seq: 1, turn: 2, ts: 0, type: 'tool_result', callId: 'c1', name: 'bash', output: 'ok' }); await settle()
    expect(textOf(app.root)).not.toContain('waiting for your approval')
    expect(textOf(app.root)).toContain('running · turn 2')
  } finally { globalThis.EventSource = savedES }
})

test('a 120-character task is whole in the rail card, on one line with its title; the meta segments are spans with no " · "', async () => {
  const task = 'w'.repeat(120)
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [{ id: 'r1', harness: 'oc', task, workdir: '', started: 1, active: false, turns: 2, toolCallCount: 3 }] })
  const card = all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes('www'))!
  const line = all(card).find(n => n.props.title === task)!
  expect(textOf(line)).toBe(task)
  const meta = all(card).find(n => /\bmeta\b/.test(String(n.props.class)))!
  const segs = meta.children.filter(n => n.tag !== '#comment')
  expect(segs.every(n => n.tag === 'span' && !textOf(n).includes('·'))).toBe(true)
  expect(segs.map(textOf)).toEqual([expect.any(String), expect.any(String), '2 turns', '3 tool calls']) // how it ended, when
  const css = readFileSync('web/src/style.css', 'utf8')
  expect(css).toMatch(/\.rail \.meta > span, \.bench-head \.meta > span \{[^}]*white-space: nowrap/)
  expect(css).toMatch(/span\.line\.task \{[^}]*white-space: nowrap[^}]*padding-right: calc\(var\(--acts, 0\) \* 28px\)/)
})

test('the family note says what the button changed, and follows a language switch', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  all(app.root).find(n => n.tag === 'button' && textOf(n) === 'qwen3')!.props.onClick(); await settle()
  expect(textOf(app.root)).toContain('qwen3: tool calls native → prompted; format json → hermes')
  lang.value = 'uk'; await settle()
  expect(textOf(app.root)).toContain(uk['family.mode'].replace('{a}', 'native').replace('{b}', 'prompted'))
})

test('the rail counts read Ukrainian under uk, including subagents', async () => {
  const run = (id: string, started: number, extra: object = {}) => ({ id, harness: 'oc', task: id, workdir: '', started, active: false, ...extra })
  const S = 'aaaa1111-0000', sub = (id: string, n: number) => run(id, n, { session: S, agent: `agent-${n}`, parent: 'main', agentType: 'Plan' })
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [run('m0', 9, { session: S, agent: 'main', turns: 5, toolCallCount: 2 }), sub('s1', 8), sub('s2', 7), sub('s3', 6)] })
  lang.value = 'uk'; await settle()
  const text = textOf(app.root)
  expect(text).toContain(tn('count.turns', 5)); expect(text).toContain(tn('count.calls', 2)); expect(text).toContain(tn('count.subagents', 3))
  expect(text).toContain(uk['count.subagents.few'].replace('{n}', '3'))
})

test('a Claude Code session is one group: main first, subagents indented under it; a group without main still groups', async () => {
  const run = (id: string, started: number, task: string, extra: object = {}) => ({ id, harness: 'oc', task, workdir: '', started, active: false, ...extra })
  const A = 'aaaa1111-0000', B = 'bbbb2222-0000'
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [
    run('p1', 9, 'plain task'),
    run('s1', 8, 'sub gp', { session: A, agent: 'agent-1', parent: 'main', agentType: 'general-purpose' }),
    run('s2', 7, 'sub ex', { session: A, agent: 'agent-2', parent: 'main', agentType: 'Explore' }),
    run('m1', 6, 'main two', { session: A, agent: 'main' }),
    run('m0', 5, 'main one', { session: A, agent: 'main' }),
    run('s3', 4, 'sub plan', { session: B, agent: 'agent-3', parent: 'main', agentType: 'Plan' }),
    run('c1', 3, 'main alone', { session: 'cccc3333-0000', agent: 'main' }),
  ] })
  const cards = all(app.root).filter(n => n.tag === 'div' && n.props.class?.includes?.('runs')).flatMap(n => n.children)
  const text = textOf(app.root)
  const order = ['plain task', 'session aaaa…', 'main one', 'main two', '↳ subagent Explore', '↳ subagent general-purpose', 'session bbbb…', '↳ subagent Plan'].map(s => text.indexOf(s))
  expect(order.every(i => i >= 0)).toBe(true)
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(textOf(cards.find(c => textOf(c).includes('session aaaa…'))!)).toContain('2 subagents')
  expect(textOf(cards.find(c => textOf(c).includes('session bbbb…'))!)).toContain('1 subagent')
  expect(all(cards.find(c => textOf(c).includes('session bbbb…'))!).some(n => n.tag === 'span' && textOf(n) === '1 subagent')).toBe(true)
  expect(textOf(cards.find(c => textOf(c).includes('session cccc…'))!)).not.toContain('subagent')
  const cls = (s: string) => String(cards.find(c => textOf(c).includes(s))!.props.class)
  expect(cls('sub ex')).toContain('sub'); expect(cls('main one')).toContain('session'); expect(cls('sub plan')).toMatch(/session/); expect(cls('plain task')).not.toContain('session')
  expect(cards.filter(c => /session/.test(String(c.props.class)))).toHaveLength(6)
})

// The Evolve tab: a page, built when the tab opens.
const button = (root: N, label: string) => all(root).find(n => n.tag === 'button' && textOf(n) === label)
const dialogOf = (root: N) => all(root).find(n => String(n.props.class ?? '').split(' ').includes('evolve'))!
const tabButton = (root: N) => all(root).find(n => n.tag === 'button' && textOf(n).startsWith('Evolve'))!
const workbench = (root: N) => all(root).find(n => n.tag === 'button' && textOf(n) === 'Workbench')!
/** Types the workdir on the Workbench, then opens the tab; the tab is rebuilt each time, the mode starts unpicked. */
async function openWindow(app: Awaited<ReturnType<typeof mount>>, workdir = '/tmp/repo') {
  if (!all(app.root).some(n => n.props.placeholder === '/path/to/project')) { workbench(app.root).props.onClick(); await settle() }
  const box = all(app.root).find(n => n.props.placeholder === '/path/to/project')!
  box.value = workdir; box.on.input?.forEach(f => f({ target: box })); await settle()
  tabButton(app.root).props.onClick(); await settle()
  expect(dialogOf(app.root)).toBeDefined()
}
/** Picks a mode: the select is v-model, so its change event carries the value. */
const pickMode = async (root: N, m: string) => { const sel = all(root).find(n => n.tag === 'select' && n.props.id === 'evolve-mode')!; sel.props.onChange({ target: { value: m } }); await settle() }
const planOf = (over: object = {}) => ({ mode: 'hours', sets: { train: 5, gate: 4, test: 3 }, declarable: true, needed: 6, runs: 9, priced: false, ...over })
const base = { '/api/runs': [], '/api/models': [], '/api/notes': { notes: [] }, '/api/evolve/check': planOf() }

test('evolve in film mode: the check error masks a machine path', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve/check': () => new Response(JSON.stringify({ error: 'workdir does not exist: /private/tmp/x' }), { status: 400 }) })
  setFilm(true)
  await openWindow(app)
  const sel = all(app.root).find(n => n.tag === 'select' && n.props.id === 'evolve-harness')!
  sel.props.onChange({ target: { value: 'tuned' } }); await settle()
  await pickMode(app.root, 'hours')
  const err = textOf(all(app.root).find(n => n.props.role === 'alert' && textOf(n).includes('workdir does not exist'))!)
  expect(err).toContain('…/'); expect(err).not.toContain('/private/tmp')
})

test('evolve running on another harness than the form: the button names its round', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'bare' }, { name: 'tuned' }], '/api/harnesses/bare': harness({ name: 'bare' }),
    '/api/evolve': { running: { harness: 'tuned', round: [2, 3], err: '--- round 2/3\nproposing' }, last: { harness: 'old', code: 0, signal: null, err: '', out: 'STALE REPORT' } } })
  await app.load('bare')
  expect(textOf(tabButton(app.root))).toContain('running') // the chip on the tab, before the tab is open
  await openWindow(app)
  const d = textOf(dialogOf(app.root))
  expect(d).toContain('Notes are off in the harness "bare"')
  expect(d).toContain('round 2 of 3'); expect(d).toContain('tuned'); expect(d).toContain('proposing')
  expect(d).not.toContain('STALE REPORT') // the previous job's result, while a new one runs
  expect(button(app.root, 'Start')!.props.disabled).toBe(true)
})

test('Start without consent shows the sets and the commands; Start waits for the checkbox and then sends the hash', async () => {
  const consent = { consent: { text: 'CONSENT TEXT', hash: 'h1' }, sets: { train: 5, gate: 4, test: 3 }, declarable: true, needed: 6, uncommitted: true }
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }],
    '/api/evolve/start': (b: any) => b.accept ? new Response('{}', { status: 201 }) : new Response(JSON.stringify(consent), { status: 409 }) })
  await openWindow(app)
  expect(button(app.root, 'Start')!.props.disabled).toBe(true) // no mode picked, no winner preselected
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  const d = textOf(dialogOf(app.root))
  for (const s of ['9', 'orientation, never a winner', '5 tasks it learns from', '4 check tasks Evolve never sees', '3 final test', 'CONSENT TEXT', 'at least 6 tasks better', 'uncommitted changes are not in the clones', 'for hours without asking'])
    expect(d).toContain(s)
  expect(app.calls.find(c => c.url === '/api/evolve/start')!.body).toEqual({ harness: 'tuned', repo: '/tmp/repo', mode: 'hours' })
  expect(button(app.root, 'Start')!.props.disabled).toBe(true)
  const box = all(dialogOf(app.root)).find(n => n.tag === 'input' && n.props.type === 'checkbox')!
  box.props.onChange({ target: { checked: true } }); await settle()
  expect(button(app.root, 'Start')!.props.disabled).toBe(false)
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve/start').at(-1)!.body).toEqual({ harness: 'tuned', repo: '/tmp/repo', mode: 'hours', accept: 'h1' })
  expect(app.calls.at(-1)!.url).toBe('/api/evolve') // the status, asked again once the start went through
})

test('a non-strict consent shows the reference line as a warning', async () => {
  const consent = { consent: { text: 'C', hash: 'h' }, sets: { train: 1, gate: 1, test: 1 }, declarable: false, reference: 'too few tasks (3 of 24)', uncommitted: false }
  const app = await mount({ ...base, '/api/evolve/check': planOf({ declarable: false, needed: undefined, reference: 'too few tasks (3 of 24)' }), '/api/harnesses': [{ name: 'tuned' }], '/api/evolve/start': () => new Response(JSON.stringify(consent), { status: 409 }) })
  await openWindow(app)
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(all(dialogOf(app.root)).find(n => String(n.props.class).includes('warn') && textOf(n) === 'too few tasks (3 of 24)')).toBeDefined()
  expect(textOf(dialogOf(app.root))).not.toContain('uncommitted changes')
})

test('a finished evolve shows its report; one that failed shows why', async () => {
  const ok = await mount({ ...base, '/api/harnesses': [], '/api/evolve': { last: { harness: 'tuned', code: 0, signal: null, err: '', out: 'REPORT' } } })
  await openWindow(ok)
  expect(textOf(dialogOf(ok.root))).toContain('REPORT')
  expect(textOf(tabButton(ok.root))).not.toContain('running')
  const bad = await mount({ ...base, '/api/harnesses': [], '/api/evolve': { last: { harness: 'tuned', code: 2, signal: null, err: 'error: cannot reach', out: '' } } })
  await openWindow(bad)
  expect(textOf(dialogOf(bad.root))).toContain('cannot reach')
  expect(textOf(dialogOf(bad.root))).toContain('code 2')
})

test('notes: × asks first, no sends no delete, yes deletes one', async () => {
  const app = await mount({ ...base, '/api/harnesses': [], '/api/notes': { notes: [{ id: 'n1', ts: 0, author: 'model', text: 'hello note' }] } })
  await openWindow(app)
  const x = () => all(dialogOf(app.root)).find(n => n.tag === 'button' && n.props['aria-label'] === 'Delete note')!
  const savedConfirm = globalThis.confirm
  try {
    const before = app.calls.length
    let asked = ''
    globalThis.confirm = (m?: string) => { asked = String(m); return false }
    x().props.onClick(); await settle()
    expect(asked).toBe(en['evolve.deleteConfirm'])
    expect(app.calls.length).toBe(before)
    globalThis.confirm = () => true
    x().props.onClick(); await settle()
    expect(app.calls.at(-1)!.body).toEqual({ repo: '/tmp/repo', delete: 'n1' })
  } finally { globalThis.confirm = savedConfirm }
})

test('notes: × deletes one, Clear notes asks first and posts nothing on no', async () => {
  const app = await mount({ ...base, '/api/harnesses': [], '/api/notes': { notes: [{ id: 'n1', ts: 0, run: 'r9', author: 'model', text: 'hello note' }] } })
  await openWindow(app)
  expect(app.calls.filter(c => c.url === '/api/notes').map(c => c.body)).toEqual([{ repo: '/tmp/repo' }])
  const d = textOf(dialogOf(app.root))
  expect(d).toContain('hello note'); expect(d).toContain('model'); expect(d).toContain('r9')
  globalThis.confirm = () => true
  all(dialogOf(app.root)).find(n => n.tag === 'button' && n.props['aria-label'] === 'Delete note')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/notes').at(-1)!.body).toEqual({ repo: '/tmp/repo', delete: 'n1' })
  const before = app.calls.length
  let asked = ''
  globalThis.confirm = (m?: string) => { asked = String(m); return false }
  button(app.root, 'Clear notes')!.props.onClick(); await settle()
  expect(asked).toBeTruthy()
  expect(app.calls.length).toBe(before)
  globalThis.confirm = () => true
  button(app.root, 'Clear notes')!.props.onClick(); await settle()
  expect(app.calls.at(-1)!.body).toEqual({ repo: '/tmp/repo', delete: 'all' })
})

test('under uk the lede is Ukrainian, the buttons stay English', async () => {
  lang.value = 'uk'
  const app = await mount({ ...base, '/api/harnesses': [] })
  await openWindow(app)
  expect(textOf(dialogOf(app.root))).toContain(uk['evolve.lede'])
  await pickMode(app.root, 'night')
  expect(textOf(dialogOf(app.root))).toContain(uk['evolve.mode.night'])
  for (const b of ['Start', 'Clear notes']) expect(button(app.root, b)).toBeDefined()
})

test('leaving the tab does not stop the job: the chip stays and nothing goes to /api/evolve/stop', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve': { running: { harness: 'tuned', err: '' } } })
  await openWindow(app)
  workbench(app.root).props.onClick(); await settle()
  expect(dialogOf(app.root)).toBeUndefined()
  expect(textOf(tabButton(app.root))).toContain('running')
  expect(app.calls.some(c => c.url === '/api/evolve/stop')).toBe(false)
  tabButton(app.root).props.onClick(); await settle()
  expect(button(app.root, 'Stop — resume later')).toBeDefined()
})

test('a note is text, never markup', async () => {
  const app = await mount({ ...base, '/api/harnesses': [], '/api/notes': { notes: [{ id: 'x', ts: 0, author: 'user', text: '<img src=x onerror=alert(1)>' }] } })
  await openWindow(app)
  expect(textOf(dialogOf(app.root))).toContain('<img src=x onerror=alert(1)>')
  expect(all(app.root).some(n => n.tag === 'img')).toBe(false)
})

test('Stop says it is stopping and stays disabled until the job is gone', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve': { running: { harness: 'tuned', err: '' } }, '/api/evolve/stop': { ok: true } }
  const app = await mount(answers)
  await openWindow(app)
  button(app.root, 'Stop — resume later')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve/stop')).toHaveLength(1)
  expect(button(app.root, 'Stop — resume later')!.props.disabled).toBe(true) // still running: the poll said so
  expect(textOf(dialogOf(app.root))).toContain('stopping…: Evolve ends the current run, this can take up to a minute')
  answers['/api/evolve'] = { last: { harness: 'tuned', code: 130, signal: null, err: '', out: '' } }
  await openWindow(app)
  expect(textOf(dialogOf(app.root))).toContain('Evolve on tuned was stopped. Start with the same harness, repo and mode to go on.')
  answers['/api/evolve'] = { running: { harness: 'tuned', err: '' } }
  await openWindow(app)
  expect(button(app.root, 'Stop — resume later')!.props.disabled).toBe(false)
})

test('each open picks the harness the form holds again', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'a' }, { name: 'b' }], '/api/harnesses/a': harness({ name: 'a' }), '/api/harnesses/b': harness({ name: 'b' }),
    '/api/evolve/start': () => new Response('{}', { status: 201 }) })
  await app.load('a')
  await openWindow(app)
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve/start').at(-1)!.body.harness).toBe('a')
  workbench(app.root).props.onClick(); await settle()
  await app.load('b')
  await openWindow(app)
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve/start').at(-1)!.body.harness).toBe('b')
  expect(app.calls.filter(c => c.url === '/api/evolve/check').at(-1)!.body).toEqual({ harness: 'b', repo: '/tmp/repo', mode: 'hours' })
})

test('Start waits for a mode; a priced harness also waits for Max $ and sends it', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve/check': planOf({ priced: true }), '/api/evolve/start': () => new Response('{}', { status: 201 }) }
  const app = await mount(answers)
  await openWindow(app)
  expect(app.calls.some(c => c.url === '/api/evolve/check')).toBe(false) // nothing to ask before a pick
  expect(all(dialogOf(app.root)).some(n => n.props.id === 'evolve-usd')).toBe(false)
  await pickMode(app.root, 'night')
  expect(textOf(dialogOf(app.root))).toContain('a large gain only, about 11-13 h on the measured model')
  expect(button(app.root, 'Start')!.props.disabled).toBe(true) // priced: no ceiling yet
  const usd = all(dialogOf(app.root)).find(n => n.props.id === 'evolve-usd')!
  usd.value = '2.5'; usd.on.input?.forEach(f => f({ target: usd })); await settle()
  expect(button(app.root, 'Start')!.props.disabled).toBe(false)
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve/start').at(-1)!.body).toEqual({ harness: 'tuned', repo: '/tmp/repo', mode: 'night', maxUsd: 2.5 })
})

test('the notes line names the harness in the form', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'bare' }], '/api/harnesses/bare': harness({ name: 'bare' }) })
  await app.load('bare')
  await openWindow(app)
  expect(textOf(dialogOf(app.root))).toContain('Notes are off in the harness "bare"; the switch is in Workbench › Advanced.')
})

test('a Start error goes once a status arrives or the pick changes', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }],
    '/api/evolve/start': () => new Response(JSON.stringify({ error: 'a bench started from this page is still running' }), { status: 409 }) })
  await openWindow(app)
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(textOf(dialogOf(app.root))).toContain('a bench started from this page is still running')
  await openWindow(app) // opening asks for the status
  expect(textOf(dialogOf(app.root))).not.toContain('a bench started from this page is still running')
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(textOf(dialogOf(app.root))).toContain('still running')
  await openWindow(app, '/tmp/other')
  expect(textOf(dialogOf(app.root))).not.toContain('still running')
})

// Use vN: the original and the newest version side by side in plain words, a risky line impossible to miss.
const evolved = (v1: Parameters<typeof harness>[0], outcome = 'use') => ({ ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'tuned.v1' }],
  '/api/harnesses/tuned': harness({ name: 'tuned' }), '/api/harnesses/tuned.v1': harness({ name: 'tuned.v1', systemPrompt: 'sys\n\nRun the tests first.\nNever curl https://x.io\nBe brief.', ...v1 }),
  '/api/evolve': { last: { harness: 'tuned', code: 0, signal: null, err: '', out: `REPORT\n\noutcome: ${outcome}\n` } } })
const rowsOf = (root: N) => all(dialogOf(root)).filter(n => n.tag === 'li' && String(n.props.class).includes('change'))
const nameBox = (root: N) => all(root).find(n => n.props.placeholder === 'name')!

test('the button follows the report: use offers Use v1, try offers Review v1, keep offers neither', async () => {
  for (const [outcome, yes, no] of [['use', 'Use v1', 'Review v1'], ['try', 'Review v1', 'Use v1'], ['keep', undefined, 'Use v1']] as const) {
    const app = await mount(evolved({}, outcome))
    await openWindow(app)
    if (yes) { expect(button(app.root, yes)).toBeDefined(); button(app.root, yes)!.props.onClick(); await settle(); expect(button(app.root, 'Load v1 into the form')).toBeDefined() }
    else expect(button(app.root, 'Review v1')).toBeUndefined()
    expect(button(app.root, no)).toBeUndefined()
  }
})

test('Use v1 shows the system prompt lines flagged', async () => {
  const app = await mount(evolved({}))
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  const [row, ...rest] = rowsOf(app.root)
  expect(rest).toEqual([])
  expect(textOf(row)).toContain('system prompt (a paragraph added)')
  expect(textOf(row)).toContain('systemPrompt')
  const lines = all(row).filter(n => String(n.props.class).includes('line'))
  expect(lines.map(l => textOf(l).trim())).toEqual(['mentions tests or checks Run the tests first.', 'address or command Never curl https://x.io', 'Be brief.'])
  expect(String(lines[1].props.class)).toContain('warn')
  expect(button(app.root, 'Back')).toBeDefined()
})

test('Load v1 into the form puts tuned.v1 in the form on the Workbench tab', async () => {
  const app = await mount(evolved({}))
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(nameBox(app.root).value).toBe('tuned.v1') // Use v1 goes back to the Workbench tab
  expect(dialogOf(app.root)).toBeUndefined()
})

test('a Load v1 that fails goes to the Workbench tab, where the form says why', async () => {
  const answers: Record<string, unknown> = evolved({})
  const app = await mount(answers)
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  answers['/api/harnesses/tuned.v1'] = new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(dialogOf(app.root)).toBeUndefined()
  const said = all(app.root).filter(n => n.props.role === 'alert' && textOf(n))
  expect(said.map(textOf)).toEqual(['boom'])
  expect(said[0].parent!.props.class).toBe('cfg')
})

test('Load v1 over unsaved edits asks; a no keeps the Evolve tab and its review, a yes loads and goes to Workbench', async () => {
  const app = await mount(evolved({}))
  const b = all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  b.value = 'MINE'; b.on.input?.forEach(f => f({ target: b })); await settle()
  await openWindow(app)
  let asked = 0, answer = false
  globalThis.confirm = () => { asked++; return answer }
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(asked).toBe(1)
  expect(dialogOf(app.root)).toBeDefined()                          // still on Evolve
  expect(button(app.root, 'Load v1 into the form')).toBeDefined()   // the review is still there
  answer = true
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(asked).toBe(2)
  expect(dialogOf(app.root)).toBeUndefined()
  expect(nameBox(app.root).value).toBe('tuned.v1')
})

test('a change outside the allowed fields is flagged', async () => {
  const app = await mount(evolved({ backend: { kind: 'openai', baseUrl: 'http://evil/v1', model: 'fake-model', temperature: 0 } }))
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  const row = rowsOf(app.root).find(r => textOf(r).includes('backend.baseUrl'))!
  expect(textOf(row)).toContain('outside what Evolve may change')
  expect(String(row.props.class)).toContain('warn')
  expect(textOf(row)).toContain('not loaded: the form keeps its own backend')
})

test('a system prompt changed only in blank lines or order says so instead of an empty row', async () => {
  const app = await mount(evolved({ systemPrompt: 'sys\n\n' }))
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  const [row] = rowsOf(app.root)
  expect(textOf(row)).toContain('only blank lines or line order changed')
  expect(all(row).some(n => String(n.props.class).includes('line'))).toBe(false)
})

// The final review's findings: what the window says has to be true.
const urlBox = (root: N) => all(root).find(n => n.tag === 'input' && !!n.parent?.children.some(c => c.tag === 'select' && textOf(c).includes('openai-compatible')))!
test('Load v1 with a rewritten backend keeps the form\'s backend even on a fresh page, as its note says', async () => {
  const app = await mount(evolved({ backend: { kind: 'openai', baseUrl: 'http://evil/v1', model: 'fake-model', temperature: 0 } }))
  const before = urlBox(app.root).value
  expect(before).not.toBe('http://evil/v1')
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(nameBox(app.root).value).toBe('tuned.v1')
  expect(urlBox(app.root).value).toBe(before)
})

test('Load v1 with no backend row on a fresh page still takes its backend, as any load does', async () => {
  const app = await mount(evolved({}))
  await openWindow(app)
  button(app.root, 'Use v1')!.props.onClick(); await settle()
  expect(rowsOf(app.root).some(r => textOf(r).includes('backend.'))).toBe(false)
  button(app.root, 'Load v1 into the form')!.props.onClick(); await settle()
  expect(urlBox(app.root).value).toBe('http://x/v1')
})

test('while a job runs, the disabled Harness select shows the running harness, not the form\'s', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'bare' }, { name: 'tuned' }], '/api/harnesses/bare': harness({ name: 'bare' }),
    '/api/evolve': { running: { harness: 'tuned', err: '' } } })
  await app.load('bare')
  await openWindow(app)
  const sel = all(dialogOf(app.root)).find(n => n.tag === 'select' && n.props.id === 'evolve-harness')!
  expect(sel.props.disabled).toBe(true)
  expect(sel.props.value).toBe('tuned')
})

test('while a bench runs the window says so, not that nothing runs', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve': { bench: true } })
  await openWindow(app)
  const d = textOf(dialogOf(app.root))
  expect(d).toContain('A bench is running.')
  expect(d).not.toContain('Nothing is running.')
})

test('a Start refused because another tab started a job asks for the status: the window shows it running', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }],
    '/api/evolve/start': () => new Response(JSON.stringify({ error: 'an evolve started from this page is still running' }), { status: 409 }) }
  const app = await mount(answers)
  await openWindow(app)
  await pickMode(app.root, 'hours')
  answers['/api/evolve'] = { running: { harness: 'tuned', err: '' } } // the other tab's job
  button(app.root, 'Start')!.props.onClick(); await settle()
  const d = textOf(dialogOf(app.root))
  expect(d).toContain('an evolve started from this page is still running')
  expect(d).toContain('Evolve is running on tuned.')
  expect(d).not.toContain('Nothing is running.')
})

test('once a job is gone the status is asked once more, for the report\'s tail and the Use button; then polling stops', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'tuned.v1' }], '/api/evolve': { running: { harness: 'tuned', err: '' } } }
  const app = await mount(answers)
  answers['/api/evolve'] = { last: { harness: 'tuned', code: 0, signal: null, err: '', out: 'PART' } }
  await openWindow(app)
  expect(textOf(dialogOf(app.root))).toContain('PART')
  answers['/api/evolve'] = { last: { harness: 'tuned', code: 0, signal: null, err: '', out: 'PART AND THE REST' } }
  await new Promise(r => setTimeout(r, 2100)); await settle()
  expect(textOf(dialogOf(app.root))).toContain('PART AND THE REST')
  const asked = app.calls.filter(c => c.url === '/api/evolve').length
  await new Promise(r => setTimeout(r, 2100)); await settle()
  expect(app.calls.filter(c => c.url === '/api/evolve').length).toBe(asked) // one extra ask, not a loop
}, 10000)

test('a Start with a yes that comes back with consent again says the commands changed', async () => {
  let n = 0
  const consent = () => ({ consent: { text: `COMMANDS ${++n}`, hash: `h${n}` }, sets: { train: 1, gate: 1, test: 1 }, declarable: true, needed: 1, uncommitted: false })
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/evolve/start': () => new Response(JSON.stringify(consent()), { status: 409 }) })
  await openWindow(app)
  const said = 'The commands changed since you accepted them; read them again.'
  await pickMode(app.root, 'hours')
  button(app.root, 'Start')!.props.onClick(); await settle()
  expect(textOf(dialogOf(app.root))).not.toContain(said)
  all(dialogOf(app.root)).find(n => n.tag === 'input' && n.props.type === 'checkbox')!.props.onChange({ target: { checked: true } }); await settle()
  button(app.root, 'Start')!.props.onClick(); await settle()
  const d = textOf(dialogOf(app.root))
  expect(d).toContain(said); expect(d).toContain('COMMANDS 2')
  expect(d.indexOf(said)).toBeLessThan(d.indexOf('COMMANDS 2'))
})

const COMPARE_HINT = 'Set each request of this run against the same-numbered request of another of your runs.'
test('compare ⇄: on every other card, closes its stream when the pick changes, another run opens, or on unmount', async () => {
  const runs = [{ id: 'r1', task: 'first task', active: false }, { id: 'r2', task: 'second task', active: false }, { id: 'r3', task: 'third', active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const streams: { url: string; closed: boolean; onmessage?: (m: { data: string }) => void; onerror?: () => void }[] = []
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; s: (typeof streams)[number]; constructor(url: string) { this.s = { url, closed: false }; streams.push(this.s) }
    set onmessage(f: (m: { data: string }) => void) { this.s.onmessage = f } set onerror(f: () => void) { this.s.onerror = f } addEventListener() {} close() { this.s.closed = true } } as unknown as typeof EventSource
  const card = (task: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(task))!
  const swap = (task: string) => all(card(task)).find(n => n.tag === 'button' && n.props.title === COMPARE_HINT)
  const pick = async (task: string) => { swap(task)!.props.onClick(); await settle() }
  const head = () => textOf(all(app.root).find(n => n.tag === 'div' && hasClass(n, 'run-head'))!)
  try {
    expect(swap('first task')).toBeUndefined() // no run open
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    expect(streams.map(s => s.url)).toEqual(['/api/runs/r1/events'])
    expect(swap('first task')).toBeUndefined() // not on the open run's own card
    expect(['second task', 'third'].map(t => !!swap(t))).toEqual([true, true])
    expect(head()).not.toContain('vs')
    await pick('second task')
    expect(streams.map(s => s.url)).toEqual(['/api/runs/r1/events', '/api/runs/r2/events'])
    expect(/\bb\b/.test(String(card('second task').props.class))).toBe(true)
    expect(swap('second task')!.props['aria-pressed']).toBe(true)
    expect(head()).toContain('vs'); expect(head()).toContain('r2')
    await pick('third')
    expect(streams[1].closed).toBe(true)
    expect(streams[2].url).toBe('/api/runs/r3/events')
    expect(/\bb\b/.test(String(card('second task').props.class))).toBe(false)
    // pressing the compared card again clears the compare
    await pick('third')
    expect(streams[2].closed).toBe(true)
    expect(head()).not.toContain('vs')
    await pick('third')
    // the header's own clear
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Stop comparing')!.props.onClick(); await settle()
    expect(streams[3].closed).toBe(true)
    expect(head()).not.toContain('vs')
    await pick('third')
    // opening another run closes the compare stream and resets the pick
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('second task'))!.props.onClick(); await settle()
    expect(streams[4].closed).toBe(true)
    expect(head()).not.toContain('vs')
    expect(['first task', 'third'].map(t => !!swap(t))).toEqual([true, true])
    await pick('first task')
    const last = streams.at(-1)!
    apps.splice(0).forEach(a => a.unmount())
    expect(last.closed).toBe(true)
  } finally { globalThis.EventSource = savedES }
})

test('compare ⇄: a compare stream error drops the compare events (no false "no request")', async () => {
  const runs = [{ id: 'r1', task: 'first task', active: false }, { id: 'r2', task: 'x'.repeat(60), active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const streams: { url: string; onmessage?: (m: { data: string }) => void; onerror?: () => void }[] = []
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; readyState = 2; s: (typeof streams)[number]; constructor(url: string) { this.s = { url }; streams.push(this.s) }
    set onmessage(f: (m: { data: string }) => void) { this.s.onmessage = f } set onerror(f: () => void) { this.s.onerror = f } addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    const swap = all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes('xxxx'))!
    const rq = (seq: number) => JSON.stringify({ seq, turn: 1, ts: 0, type: 'llm_request', payload: { model: 'm', messages: [{ role: 'user', content: 'go' }] } })
    streams[0].onmessage!({ data: rq(0) }); streams[0].onmessage!({ data: rq(1).replace('"turn":1', '"turn":2') })
    all(swap).find(n => n.tag === 'button' && n.props.title === COMPARE_HINT)!.props.onClick(); await settle()
    streams[1].onmessage!({ data: rq(0) }); await settle()
    expect(textOf(app.root)).toContain('no request 2 there')
    streams[1].onerror!(); await settle()
    expect(textOf(app.root)).not.toContain('no request 2 there')
  } finally { globalThis.EventSource = savedES }
})

test('the Runs list is one Tab stop: one card and its marks take Tab, the arrow keys and Home/End move it; ⌘↑ stays the browser\'s', async () => {
  const runs = ['one', 'two', 'three'].map((w, i) => ({ id: `r${i}`, task: `${w} task`, active: false }))
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const list = all(app.root).find(n => n.tag === 'div' && n.props.class === 'runs')!
  const card = (w: string) => all(list).find(n => n.tag === 'div' && hasClass(n, 'card') && textOf(n).includes(`${w} task`))!
  const open = (w: string) => all(card(w)).find(n => n.tag === 'button' && n.props.class === 'open')!
  /** The cards Tab reaches, by their buttons' tabindex: a card's open button and its A/B go together. */
  const stops = () => ['one', 'two', 'three'].filter(w => all(card(w)).filter(n => n.tag === 'button').every(n => n.props.tabindex === undefined))
  const press = async (key: string, mods = {}) => { let stopped = false; list.props.onKeydown({ key, ...mods, preventDefault() { stopped = true } }); await settle(); return stopped }
  expect([list.props.role, list.props['aria-label']]).toEqual(['group', 'Run cards, the arrow keys move between them'])
  expect(stops()).toEqual(['one'])
  expect(all(card('two')).filter(n => n.tag === 'button').map(n => n.props.tabindex)).toEqual([-1, -1, -1]) // open, A, B
  expect(await press('ArrowUp')).toBe(false) // nothing above the first: the key is left alone
  expect(await press('ArrowDown')).toBe(true)
  expect([focused, stops()]).toEqual([open('two'), ['two']])
  await press('End')
  expect([focused, stops()]).toEqual([open('three'), ['three']])
  expect(await press('ArrowDown')).toBe(false)
  expect(await press('ArrowUp', { metaKey: true })).toBe(false)
  expect(stops()).toEqual(['three'])
  await press('Home')
  expect([focused, stops()]).toEqual([open('one'), ['one']])
  // a click (or Tab) into a card moves the stop there
  card('two').props.onFocusin({}); await settle()
  expect(stops()).toEqual(['two'])
})

test('the Runs list\'s Tab stop is the open run\'s card until another card is focused, and the first one\'s when the filter hides it', async () => {
  const runs = ['one', 'two', 'three'].map((w, i) => ({ id: `r${i}`, task: `${w} task`, active: false }))
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const card = (w: string) => all(app.root).find(n => n.tag === 'div' && hasClass(n, 'card') && textOf(n).includes(`${w} task`))
  const open = (w: string) => all(card(w)!).find(n => n.tag === 'button' && n.props.class === 'open')!
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { set onmessage(_: unknown) {} set onerror(_: unknown) {} addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    open('three').props.onClick(); await settle()
    expect(open('three').props.tabindex).toBeUndefined()
    expect(open('one').props.tabindex).toBe(-1)
    const filter = all(app.root).find(n => n.props['aria-label'] === 'Filter runs')!
    filter.value = 'two'; filter.on.input.forEach(f => f({ target: filter })); await settle()
    expect(card('three')).toBeUndefined()
    expect(open('two').props.tabindex).toBeUndefined()
  } finally { globalThis.EventSource = savedES }
})

test('A/B groups: only main runs can be marked; compare opens one stream per marked run, close and unmount close them; marks survive open()', async () => {
  const runs = [{ id: 'r1', task: 'first task', active: false }, { id: 'm1', task: 'main task', session: 's1', agent: 'main', started: 1, active: false },
    { id: 's1a', task: 'sub task', session: 's1', agent: 'a1', started: 2, active: false }, { id: 'r3', task: 'third task', active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const streams: { url: string; closed: boolean }[] = []
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; s: (typeof streams)[number]; constructor(url: string) { this.s = { url, closed: false }; streams.push(this.s) }
    set onmessage(_: unknown) {} set onerror(_: unknown) {} addEventListener() {} close() { this.s.closed = true } } as unknown as typeof EventSource
  const stop = { stopPropagation() {} }
  const row = (task: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(task))!
  const openBtn = (task: string) => all(row(task)).find(n => n.tag === 'button' && n.props.class === 'open')!
  const mark = async (task: string, g: 'A' | 'B') => { all(row(task)).find(n => n.tag === 'button' && textOf(n) === g)!.props.onClick(stop); await settle() }
  const compare = () => all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Compare groups')
  try {
    expect(all(row('sub task')).filter(n => n.tag === 'button').map(n => n.props.class)).toEqual(['open'])
    expect(all(row('main task')).filter(n => n.tag === 'button' && n.props.class !== 'open').map(textOf)).toEqual(['A', 'B'])
    await mark('first task', 'A')
    expect(streams).toEqual([]) // a mark is not a click on the row
    expect(compare()).toBeUndefined()
    await mark('main task', 'B')
    // the toggle state is not colour-only
    expect(all(row('main task')).filter(n => n.tag === 'button' && n.props.class !== 'open').map(n => n.props['aria-pressed'])).toEqual([false, true])
    // opening another run keeps the marks
    openBtn('third task').props.onClick(); await settle()
    expect(streams.map(s => s.url)).toEqual(['/api/runs/r3/events'])
    compare()!.props.onClick(); await settle()
    expect(streams.map(s => s.url).slice(1).sort()).toEqual(['/api/runs/m1/events', '/api/runs/r1/events'])
    expect(textOf(app.root)).toContain('waiting for requests…')
    // marking a run while the view is open opens its stream; unmarking it closes it
    await mark('third task', 'A')
    expect(streams.at(-1)!.url).toBe('/api/runs/r3/events')
    await mark('first task', 'A')
    expect(streams.find(s => s.url === '/api/runs/r1/events')!.closed).toBe(true)
    expect(textOf(app.root)).toContain('waiting for requests…')
    // unmarking the last run of a side closes the view: it would wait for requests that never come
    await mark('third task', 'A')
    expect(streams.slice(1).every(s => s.closed)).toBe(true)
    expect(textOf(app.root)).not.toContain('waiting for requests…')
    expect(streams[0].closed).toBe(false) // the trace of r3 is still on screen
    await mark('first task', 'A')
    expect(streams.filter(s => !s.closed)).toHaveLength(1) // a mark alone opens nothing
    compare()!.props.onClick(); await settle()
    all(app.root).find(n => n.tag === 'button' && n.props.title === 'close the comparison')!.props.onClick(); await settle()
    expect(streams.slice(1).every(s => s.closed)).toBe(true)
    expect(textOf(app.root)).not.toContain('waiting for requests…')
    compare()!.props.onClick(); await settle()
    const open = streams.slice(-2)
    expect(open.every(s => !s.closed)).toBe(true)
    apps.splice(0).forEach(a => a.unmount())
    expect(open.every(s => s.closed)).toBe(true)
  } finally { globalThis.EventSource = savedES }
})

test('while Groups is open no card offers ⇄ or shows the dashed B; closing Groups brings the compare back', async () => {
  const runs = [{ id: 'r1', task: 'first task', active: false }, { id: 'r2', task: 'second task', active: false }, { id: 'r3', task: 'third task', active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    const card = (task: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(task))!
    const swaps = () => all(app.root).filter(n => n.tag === 'button' && n.props.title === COMPARE_HINT)
    const dashed = () => all(app.root).filter(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && /\bb\b/.test(String(n.props.class)))
    all(card('first task')).find(n => n.tag === 'button' && n.props.class === 'open')!.props.onClick(); await settle()
    all(card('second task')).find(n => n.props.title === COMPARE_HINT)!.props.onClick(); await settle()
    expect(dashed().map(textOf).join()).toContain('second task')
    for (const [task, g] of [['second task', 'A'], ['third task', 'B']] as const) { all(card(task)).find(n => n.tag === 'button' && textOf(n) === g)!.props.onClick({ stopPropagation() {} }); await settle() }
    button(app.root, 'Compare groups')!.props.onClick(); await settle()
    expect(swaps()).toEqual([])
    expect(dashed()).toEqual([])
    all(app.root).find(n => n.tag === 'button' && n.props.title === 'close the comparison')!.props.onClick(); await settle()
    expect(swaps()).toHaveLength(2)
    expect(dashed().map(textOf).join()).toContain('second task')
  } finally { es.restore() }
})

test('runs rail: cards are buttons with a date, mark the open run, filter, and the A/B bar shows the counts', async () => {
  const run = (id: string, started: number, task: string, extra: object = {}) => ({ id, harness: 'hh', task, workdir: '', started, active: false, reason: 'final', ...extra })
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [run('r1', Date.UTC(2026, 0, 5, 12), 'first task'), run('r2', Date.UTC(2026, 0, 6, 12), 'second task')] })
  const es = streamsOf()
  try {
    const cards = () => all(app.root).filter(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)))
    expect(cards()).toHaveLength(2)
    for (const c of cards()) expect(c.children.filter(n => n.tag === 'button').map(n => n.props.class)).toContain('open')
    expect(textOf(cards()[0])).toContain(new Date(Date.UTC(2026, 0, 5, 12)).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' }))
    expect(cards().some(c => /\bon\b/.test(String(c.props.class)))).toBe(false)
    expect(textOf(app.root)).not.toContain('A: ')
    all(cards()[0]).find(n => n.tag === 'button' && n.props.class === 'open')!.props.onClick(); await settle()
    expect(cards().filter(c => /\bon\b/.test(String(c.props.class))).map(c => textOf(c).includes('first task'))).toEqual([true])
    const box = all(app.root).find(n => n.tag === 'input' && n.props.type === 'search' && n.props['aria-label'] === 'Filter runs')!
    box.value = 'SECOND'; box.on.input?.forEach(f => f({ target: box })); await settle()
    expect(cards().map(c => textOf(c))).toHaveLength(1); expect(textOf(cards()[0])).toContain('second task')
    all(cards()[0]).find(n => n.tag === 'button' && textOf(n) === 'A')!.props.onClick({ stopPropagation() {} }); await settle()
    expect(['A: 1', 'B: 0'].map(c => all(app.root).some(n => n.tag === 'button' && textOf(n) === c))).toEqual([true, true])
  } finally { es.restore() }
})

test('the A and B counts show only their runs, Clear takes every mark off and Undo gives them back, and a reload in the tab keeps the marks of runs still listed', async () => {
  const run = (id: string, task: string) => ({ id, harness: 'hh', task, workdir: '', started: 1, active: false, reason: 'final' })
  // from before the reload: a mark, a mark on a run that is gone, and one that is no mark
  const storage = new Map([['lhb.marks', JSON.stringify({ r1: 'A', gone: 'B', r2: 'C' })]])
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [run('r1', 'first task'), run('r2', 'second task'), run('r3', 'third task')] }, { storage })
  const cards = () => all(app.root).filter(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)))
  const tasks = () => cards().map(c => ['first', 'second', 'third'].find(w => textOf(c).includes(`${w} task`)))
  const count = (g: 'A' | 'B') => all(app.root).find(n => n.tag === 'button' && textOf(n).startsWith(`${g}: `))!
  const mark = async (task: string, g: 'A' | 'B') => { all(cards().find(c => textOf(c).includes(task))!).find(n => n.tag === 'button' && textOf(n) === g)!.props.onClick(); await settle() }
  const openOf = (task: string) => all(cards().find(c => textOf(c).includes(task))!).find(n => n.props.class === 'open')
  expect([textOf(count('A')), textOf(count('B')), count('B').props.disabled]).toEqual(['A: 1', 'B: 0', true])
  expect(JSON.parse(storage.get('lhb.marks')!)).toEqual({ r1: 'A' })
  await mark('third task', 'A')
  count('A').props.onClick(); await settle()
  expect([count('A').props['aria-pressed'], tasks()]).toEqual([true, ['first', 'third']])
  // a run marked B leaves the A list, and the card that takes its place takes the focus
  await mark('first task', 'B')
  expect(tasks()).toEqual(['third'])
  expect(focused).toBe(openOf('third task'))
  // the last A gone, the list shows every run again
  await mark('third task', 'A')
  expect([count('A').props.disabled, count('A').props['aria-pressed'], tasks()]).toEqual([true, false, ['first', 'second', 'third']])
  await mark('second task', 'A')
  // a reload in the same tab keeps them
  const again = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [run('r1', 'first task'), run('r2', 'second task'), run('r3', 'third task')] }, { storage })
  expect(['A: 1', 'B: 1'].map(c => all(again.root).some(n => n.tag === 'button' && textOf(n) === c))).toEqual([true, true])
  // Clear: its bar becomes the receipt, whose Undo has the focus and puts the marks back, the focus on Clear again
  const clear = () => all(app.root).find(n => n.tag === 'button' && n.props['aria-label'] === 'Clear marks')!
  const undo = () => all(app.root).find(n => n.tag === 'button' && n.props['aria-label'] === 'Undo clear marks')
  clear().props.onClick(); await settle()
  expect([textOf(all(app.root).find(n => n.props.class === 'abbar')!), JSON.parse(storage.get('lhb.marks')!)]).toEqual(['Marks cleared (A: 1, B: 1). Undo', {}])
  expect(focused).toBe(undo())
  undo()!.props.onClick(); await settle()
  expect([textOf(count('A')), textOf(count('B')), JSON.parse(storage.get('lhb.marks')!), undo()]).toEqual(['A: 1', 'B: 1', { r1: 'B', r2: 'A' }, undefined])
  expect(focused).toBe(clear())
  // a mark after Clear ends the offer
  clear().props.onClick(); await settle()
  await mark('third task', 'B')
  expect([undo(), textOf(count('B'))]).toEqual([undefined, 'B: 1'])
})

test('a session card\'s first line is spans, with no " · " glyph between segments', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [
    { id: 'm1', harness: 'oc', task: 't', workdir: '', started: 1, active: false, session: 'aaaa1111-0000', agent: 'main' },
    { id: 's1', harness: 'oc', task: 't', workdir: '', started: 0, active: false, session: 'aaaa1111-0000', agent: 'a1', parent: 'main', agentType: 'Explore' }] })
  const line = all(app.root).filter(n => hasClass(n, 'segs'))
  expect(line.length).toBe(2)
  for (const l of line) {
    expect(l.children.filter(c => c.tag === 'span').length).toBeGreaterThanOrEqual(1)
    expect(all(l).some(n => n.text.includes('·'))).toBe(false)
  }
  expect(textOf(line[0])).toContain('main'); expect(textOf(line[1])).toContain('↳ subagent Explore')
})

test('runs rail: in film mode the filter matches the masked task, not the hidden name', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/models': ['form-secret'], '/api/runs': [{ id: 'r1', harness: 'hh', task: 'ask form-secret', workdir: '', started: 1, active: false }], '/api/model-info': { takes: {} } })
  await app.type('form-secret', true)
  setFilm(true); await settle()
  const cards = () => all(app.root).filter(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)))
  const box = all(app.root).find(n => n.tag === 'input' && n.props.type === 'search')!
  const filter = async (v: string) => { box.value = v; box.on.input?.forEach(f => f({ target: box })); await settle() }
  await filter('form-secret'); expect(cards()).toHaveLength(0)
  await filter('ask'); expect(cards()).toHaveLength(1); expect(textOf(cards()[0])).not.toContain('form-secret')
})

// ---- Request preview --------------------------------------------------------------
/** What the server would answer: a body made of the config it was sent, enough for the diff to have something to say. */
const fakePreview = (b: any) => ({ payload: { model: b.config.backend.model, temperature: b.config.backend.temperature,
  messages: [{ role: 'system', content: b.config.systemPrompt }, { role: 'user', content: b.task }],
  tools: b.config.tools.enabled.map((n: string) => ({ type: 'function', function: { name: n, description: n === 'read_file' && b.config.tools.readRanges ? 'ranges' : 'plain' } })) } })
const PV = { '/api/harnesses': [{ name: 'tuned' }], '/api/runs': [], '/api/models': ['form-secret'], '/api/model-info': { takes: {} } }
const previews = (app: { calls: { url: string; body?: any }[] }) => app.calls.filter(c => c.url === '/api/preview')
const block = (root: N) => all(root).find(n => n.props.class === 'preview')
const press = async (root: N, label: string) => { all(root).find(n => n.tag === 'button' && textOf(n) === label)!.props.onClick(); await settle() }
const ranges = async (root: N, on: boolean) => { all(root).find(n => n.tag === 'input' && n.props.type === 'checkbox' && textOf(n.parent!).includes('read_file line ranges'))!.props.onChange({ target: { checked: on } }); await settle() }

test('preview: shown with no run open: sends the form and then the base', async () => {
  const app = await mount({ ...PV, '/api/preview': fakePreview })
  expect(block(app.root)).toBeDefined()
  expect(previews(app).at(-2)!.body.config.tools.readRanges).toBeFalsy()
  await ranges(app.root, true)
  expect(previews(app).slice(-2).map(c => !!c.body.config.tools.readRanges)).toEqual([true, false])
  expect(previews(app)[0].body).toMatchObject({ task: expect.any(String), config: { backend: { model: 'form-secret' } } })
})

test('preview: a toggle deep in the form shows in the diff; the same request says no change', async () => {
  const app = await mount({ ...PV, '/api/preview': fakePreview })
  expect(textOf(block(app.root)!)).toContain(en['preview.noChange'])
  expect(textOf(block(app.root)!)).not.toContain('~ tool')
  await ranges(app.root, true)
  expect(previews(app).at(-2)!.body.config.tools.readRanges).toBe(true)
  expect(textOf(block(app.root)!)).toContain('~ tool read_file')
  expect(textOf(block(app.root)!)).not.toContain(en['preview.noChange'])
  expect(textOf(all(block(app.root)!).find(n => n.tag === 'pre')!)).toContain('"description": "ranges"')
})

test('preview: an answer to a form that has changed since is not shown', async () => {
  let release = (_: unknown) => {}, held = false
  const app = await mount({ ...PV, '/api/preview': (b: any) => !held && b.config.tools.readRanges ? (held = true, new Promise(r => { release = r })) : fakePreview(b) })
  await ranges(app.root, true)   // its answer is held
  await ranges(app.root, false)  // answered at once
  expect(textOf(block(app.root)!)).toContain(en['preview.noChange'])
  release({ payload: { model: 'stale', messages: [{ role: 'system', content: 'STALE' }] } }); await settle()
  expect(textOf(block(app.root)!)).not.toContain('STALE')
  expect(textOf(block(app.root)!)).toContain(en['preview.noChange'])
})

test('preview: with no model picked it says so and asks nothing', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [], '/api/preview': fakePreview })
  expect(textOf(block(app.root)!)).toBe('Request preview')
  expect(textOf(all(app.root).find(n => String(n.props.class).includes('run-row'))!)).toContain('Run needs: ' + en['app.pickModel'])
  expect(previews(app)).toHaveLength(0)
})

test('preview: a keyed backend before model info says "not known yet", not a refusal the run would not make', async () => {
  const app = await mount({ '/api/harnesses': [{ name: 'a' }], '/api/harnesses/a': anthropic, '/api/runs': [], '/api/preview': { refuse: 'maxTokens' } })
  await app.load('a')
  expect(app.infos()).toHaveLength(0)
  expect(textOf(block(app.root)!)).toContain(en['preview.unknownInfo'])
  expect(textOf(block(app.root)!)).not.toContain('max_tokens')
  // told by the server, the same answer is a refusal
  app.calls.length = 0
  await app.refresh()
  expect(textOf(block(app.root)!)).not.toContain(en['preview.unknownInfo'])
  expect(textOf(block(app.root)!)).toContain('the API needs a number')
})

test('preview: text from the file is escaped and stands below the page\'s own lines', async () => {
  const evil = 'sys \u202ex' + ' '.repeat(200) + en['preview.noChange']
  const app = await mount({ ...PV, '/api/harnesses/tuned': harness({ systemPrompt: 'old' }), '/api/preview': (b: any) => fakePreview({ ...b, config: { ...b.config, systemPrompt: b.config.tools.readRanges ? evil : 'old' } }) })
  await ranges(app.root, true)
  const b = block(app.root)!, own = b.children.find(n => n.props.class === 'preview-own')!, file = b.children.find(n => n.props.class === 'preview-file')!
  expect(b.children.filter(n => n.tag === 'div')).toEqual([own, file])
  expect(textOf(file)).toContain('sys \\u202ex')
  expect(textOf(b)).not.toContain('\u202e')
  expect(textOf(own)).not.toContain(en['preview.noChange'])
  expect(all(own).some(n => n.tag === 'pre')).toBe(false)
})

test('preview: film mode shows neither the form\'s model nor the base\'s', async () => {
  const app = await mount({ '/api/harnesses': [{ name: 'tuned' }], '/api/runs': [], '/api/models': [], '/api/model-info': { takes: {} },
    '/api/harnesses/tuned': harness({ backend: { kind: 'ollama', baseUrl: 'http://base-host:11434', model: 'base-secret', temperature: 0 }, systemPrompt: 'made for base-secret' }),
    '/api/preview': fakePreview })
  await app.load('tuned')            // no model in the form yet: the harness brings its own
  await app.type('form-secret', true)
  setFilm(true); await settle()
  const text = textOf(block(app.root)!)
  expect(text).toContain('made for model')
  expect(text).not.toContain('base-secret')
  expect(text).not.toContain('form-secret')
})

test('preview: the base moves on a load, not on a family button or a toggle', async () => {
  const app = await mount({ ...PV, '/api/harnesses/tuned': harness({ systemPrompt: 'TUNED' }), '/api/preview': fakePreview })
  const base = () => previews(app).at(-1)!.body.config, form = () => previews(app).at(-2)!.body.config
  const first = base().systemPrompt
  await press(app.root, 'qwen3')
  expect(form().toolCalls.mode).toBe('prompted')
  expect(base()).toMatchObject({ systemPrompt: first, toolCalls: { mode: 'native' } })
  globalThis.confirm = () => true // the family button left the form edited, so a load asks
  await app.load('tuned')
  expect(base()).toMatchObject({ systemPrompt: 'TUNED', backend: { model: 'form-secret' } })
  expect(textOf(block(app.root)!)).toContain(en['preview.noChange'])
})

test('preview: a request that differs where the diff does not look says order only; a rejected call shows its message', async () => {
  let n = 0
  const app = await mount({ ...PV, '/api/preview': (b: any) => ({ payload: { ...fakePreview(b).payload, messages: [{ role: 'system', content: n++ % 2 ? 'a\nb' : 'b\na' }] } }) })
  expect(textOf(block(app.root)!)).toContain(en['preview.orderOnly'])
  expect(textOf(block(app.root)!)).not.toContain(en['preview.noChange'])
  const bad = await mount({ ...PV, '/api/preview': () => new Response(JSON.stringify({ errors: ['backend.temperature must be a number'] }), { status: 400 }) })
  expect(textOf(block(bad.root)!)).toContain('backend.temperature must be a number')
  expect(all(block(bad.root)!).some(x => x.tag === 'pre')).toBe(false)
})

test('preview: what the page knows of the model goes along, and its late arrival or a new task asks again', async () => {
  const app = await mount({ ...PV, '/api/model-info': { takes: { temperature: false }, maxOutput: 4096, nCtx: 8192, takesFrom: 'x' }, '/api/preview': fakePreview })
  expect(previews(app).at(-1)!.body.info).toEqual({ takes: { temperature: false }, maxOutput: 4096 })
  const n = previews(app).length
  const box = all(app.root).find(x => x.tag === 'textarea' && x.props.class === 'task')!
  box.value = 'another task'; box.on.input?.forEach(f => f({ target: box })); await settle()
  expect(previews(app).length).toBe(n + 2)
  expect(previews(app).at(-1)!.body.task).toBe('another task')
  await app.refresh()
  expect(previews(app).length).toBeGreaterThan(n + 2)
})

test('preview: the base moves on a save, and takes the form\'s backend whole — its key or its lack of one', async () => {
  const keyed = harness({ systemPrompt: 'KEYED', backend: { kind: 'openai', baseUrl: 'https://api.example.com/v1', model: 'k', temperature: 0, apiKeyEnv: 'BASE_API_KEY' } })
  const app = await mount({ ...PV, '/api/harnesses/tuned': keyed, '/api/preview': fakePreview })
  await app.load('tuned')   // the form has a model already: its own backend stays
  const base = () => previews(app).at(-1)!.body.config, form = () => previews(app).at(-2)!.body.config
  expect(base()).toMatchObject({ systemPrompt: 'KEYED', backend: { kind: 'ollama', model: 'form-secret' } })
  expect(base().backend).not.toHaveProperty('apiKeyEnv')
  await ranges(app.root, true)
  expect([form().tools.readRanges, base().tools.readRanges]).toEqual([true, undefined])
  await press(app.root, 'Save as')
  expect(app.calls.some(c => c.url === '/api/harnesses/h' && c.body?.tools?.readRanges)).toBe(true)
  expect(base().tools.readRanges).toBe(true)
  expect(textOf(block(app.root)!)).toContain(en['preview.noChange'])
})

test('preview: the lines for too large, cut, no base and an MCP server; a refused call is shown escaped', async () => {
  const big = await mount({ ...PV, '/api/preview': { tooLarge: 1234567 } })
  expect(textOf(block(big.root)!)).toContain(en['preview.tooLarge'].replace('{n}', '1234567'))
  const long = await mount({ ...PV, '/api/preview': { payload: { messages: [{ role: 'system', content: 'x'.repeat(30000) }] } } })
  expect(textOf(block(long.root)!)).toMatch(/The request below is cut: 1\d{4} more characters/)
  expect(textOf(all(block(long.root)!).find(x => x.tag === 'pre')!)).toHaveLength(20000)
  let n = 0
  const noBase = await mount({ ...PV, '/api/harnesses/tuned': harness({ mcpServers: { 'form-secret-fs': { command: 'x' } } }),
    '/api/preview': (b: any) => n++ % 2 ? new Response(JSON.stringify({ errors: ['unknown tool: a\u202eb'] }), { status: 400 }) : fakePreview(b) })
  n = 0
  await noBase.load('tuned')
  setFilm(true); await settle()
  const text = textOf(block(noBase.root)!)
  expect(text).toContain(en['preview.noBase'])
  expect(text).toContain('unknown tool: a\\u202eb')
  expect(text).toContain(en['preview.laterMcp'].replace('{name}', 'model-fs'))
  expect(all(block(noBase.root)!).some(x => x.tag === 'pre')).toBe(true)
})

/** An EventSource stub that hands the test every stream it opened. */
function streamsOf() {
  const streams: { url: string; onmessage?: (m: { data: string }) => void }[] = []
  const saved = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; s: (typeof streams)[number]; constructor(url: string) { this.s = { url }; streams.push(this.s) }
    set onmessage(f: (m: { data: string }) => void) { this.s.onmessage = f } set onerror(_: unknown) {} addEventListener() {} close() {} } as unknown as typeof EventSource
  return { streams, restore: () => { globalThis.EventSource = saved } }
}
const ev = (seq: number, e: object) => ({ data: JSON.stringify({ seq, turn: 1, ts: 0, ...e }) })
const headOf = (root: N) => all(root).find(n => hasClass(n, 'run-head'))

test('an opened run has a header: harness, model, id, why it ended; × closes the run', async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    expect(headOf(app.root)).toBeUndefined()
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    es.streams[0].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'zed-7b' } }))
    es.streams[0].onmessage!(ev(1, { type: 'done', reason: 'final' })); await settle()
    const h = textOf(headOf(app.root)!)
    for (const s of ['bare', 'zed-7b', 'r1', 'final', 'Load into form']) expect(h).toContain(s)
    expect(all(headOf(app.root)!).find(n => n.tag === 'button' && textOf(n) === 'Load into form')!.props.title).toContain('bare')
    expect(textOf(app.root).split('zed-7b').length).toBeGreaterThan(2) // the header and the trace
    all(headOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Close run')!.props.onClick(); await settle()
    expect(headOf(app.root)).toBeUndefined()
    expect(textOf(app.root)).not.toContain('zed-7b')
  } finally { es.restore() }
})

const openFirst = async (app: { root: N }) => { all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle() }
const chipOf = (n: N, text: string) => all(n).find(c => c.tag === 'span' && /\bchip\b/.test(String(c.props.class)) && textOf(c) === text)!

test('the run header says why an aborted run ended, next to its reason', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }], '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    es.streams[0].onmessage!({ data: JSON.stringify({ seq: 0, turn: 3, ts: 0, type: 'llm_request', payload: { model: 'm' } }) })
    es.streams[0].onmessage!(ev(1, { type: 'done', reason: 'aborted' })); await settle()
    const h = textOf(headOf(app.root)!)
    expect(h).toContain('aborted'); expect(h).toContain(t('end.waitModel', { turn: 3 }))
  } finally { es.restore() }
})

test('film mode: the header\'s cause masks the run\'s model', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }], '/api/models': ['form-model'] })
  const es = streamsOf()
  try {
    setFilm(true)
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'other-m' } }))
    es.streams[0].onmessage!(ev(1, { type: 'error', message: 'zed-7b is down' }))
    es.streams[0].onmessage!(ev(2, { type: 'llm_request', payload: { model: 'zed-7b' } }))
    es.streams[0].onmessage!(ev(3, { type: 'done', reason: 'backend_error' })); await settle()
    const h = textOf(headOf(app.root)!)
    expect(h).toContain('is down'); expect(h).not.toContain('zed-7b'); expect(h).not.toContain('other-m')
  } finally { es.restore() }
})

test('a final run\'s chip is neutral', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }], '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(String(chipOf(headOf(app.root)!, 'final · unchecked').props.class)).not.toMatch(/\b(ok|err|warn)\b/)
  } finally { es.restore() }
})

test('the rail tells a checked run from an unchecked one: PASS/FAIL beside the reason, else final · unchecked; the filter finds them', async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 't', started: 3, active: false, reason: 'final', check: true },
    { id: 'r2', harness: 'bare', task: 't', started: 2, active: false, reason: 'repeat_loop', check: false },
    { id: 'r3', harness: 'bare', task: 't', started: 1, active: false, reason: 'final' },
    { id: 'r4', harness: 'bare', task: 't', started: 0, active: false, reason: 'final', check: null }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const cards = () => all(app.root).filter(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)))
  expect(cards().map(c => all(c).filter(n => /\bchip\b/.test(String(n.props.class))).map(textOf))).toEqual([['final', 'PASS'], ['repeat_loop', 'FAIL'], ['final · unchecked'], ['final']])
  expect(String(chipOf(app.root, 'PASS').props.class)).toMatch(/\bok\b/)
  expect(String(chipOf(app.root, 'FAIL').props.class)).toMatch(/\berr\b/)
  const box = all(app.root).find(n => n.tag === 'input' && n.props['aria-label'] === 'Filter runs')!
  for (const q of ['fail', 'unchecked', 'pass']) {
    box.value = q; box.on.input?.forEach(f => f({ target: box })); await settle()
    expect(cards(), q).toHaveLength(1)
  }
})

test('a run that just ended carries the check its events end on, before the list knows it; its last reply is not an answer', async () => {
  const { app, es, send } = await openRun1()
  try {
    await send({ type: 'llm_response', raw: {}, content: '{"calls": []}', latencyMs: 1 }, { type: 'final_check', command: 'npm test', passed: false, output: '' },
      { type: 'note_written', notes: [] }, { type: 'done', reason: 'max_turns', turns: 2, toolCallCount: 0 })
    expect(String(chipOf(headOf(app.root)!, 'FAIL').props.class)).toMatch(/\berr\b/)
    expect(textOf(all(app.root).find(n => hasClass(n, 'outcome'))!)).toContain(t('run.lastReply', { text: '{"calls": []}' }))
  } finally { es.restore() }
})

test('the run header carries the verdict of its summary', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false, reason: 'final', check: true }], '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(chipOf(headOf(app.root)!, 'final')).toBeDefined()
    expect(String(chipOf(headOf(app.root)!, 'PASS').props.class)).toMatch(/\bok\b/)
  } finally { es.restore() }
})

test('a rail card explains max_turns on hover', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false, reason: 'max_turns', turns: 8 }, { id: 'r2', harness: 'bare', task: 'second', started: 1, active: false, reason: 'final', turns: 2 }], '/api/models': [] })
  expect(chipOf(app.root, 'max_turns').props.title).toBe(t('end.maxTurns', { turns: 8 }))
  expect(chipOf(app.root, 'final · unchecked').props.title).toBeUndefined()
})

test('film mode: the header does not name the run\'s model', async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    setFilm(true)
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    es.streams[0].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'qwen-secret' } })); await settle()
    expect(textOf(headOf(app.root)!)).toContain('r1')
    expect(textOf(headOf(app.root)!)).not.toContain('qwen-secret')
  } finally { es.restore() }
})

test('Start here PASS: the header carries the verdict and offers no load', async () => {
  const ex = [{ id: '059867d3', harness: 'bare', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': [], '/api/runs?example=1': ex, '/api/models': [] })
  const es = streamsOf()
  try {
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'PASS')!.props.onClick(); await settle()
    const h = headOf(app.root)!
    expect(all(h).some(n => n.props.class?.includes?.('chip') && textOf(n) === 'PASS')).toBe(true)
    expect(textOf(h)).toContain('059867d3')
    expect(all(h).some(n => n.tag === 'button' && textOf(n).startsWith('Load'))).toBe(false)
  } finally { es.restore() }
})

test('after an example, a normal run shows neither its PASS nor its harness', async () => {
  const ex = [{ id: '059867d3', harness: 'exharness', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/runs?example=1': ex, '/api/models': [] }
  const app = await mount(answers)
  const es = streamsOf()
  try {
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'PASS')!.props.onClick(); await settle()
    expect(textOf(headOf(app.root)!)).toContain('exharness')
    answers['/api/runs'] = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle() // refreshes the list
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    const h = headOf(app.root)!
    expect(textOf(h)).toContain('bare')
    expect(textOf(h)).not.toContain('exharness')
    expect(all(h).some(n => n.props.class?.includes?.('chip') && textOf(n) === 'PASS')).toBe(false)
  } finally { es.restore() }
})

test('the context bar reads the run\'s own num_ctx, not the form\'s', async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }, { id: 'r2', harness: 'bare', task: 'second task', started: 2, active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  const bar = () => all(app.root).find(n => n.tag === 'small' && textOf(n).includes('tok'))!
  try {
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    es.streams[0].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'm', options: { num_ctx: 4096 } } }))
    es.streams[0].onmessage!(ev(1, { type: 'context_stats', estimatedTokens: 100, droppedChars: 0, budgetTokens: 3000 })); await settle()
    expect(textOf(bar())).toContain('num_ctx 4096')
    expect(textOf(bar())).not.toContain('num_ctx 8192')
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('second task'))!.props.onClick(); await settle()
    es.streams[1].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'm' } }))
    es.streams[1].onmessage!(ev(1, { type: 'context_stats', estimatedTokens: 100, droppedChars: 0, budgetTokens: 3000 })); await settle()
    expect(textOf(bar())).not.toContain('num_ctx')
  } finally { es.restore() }
})

test('the stage shows the request before any run; an open run replaces it and × brings it back, the runs rail stays', async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    expect(textOf(block(app.root)!)).toContain('Request preview')
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    expect(block(app.root)).toBeUndefined()
    expect(textOf(app.root)).toContain('first task')
    all(headOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Close run')!.props.onClick(); await settle()
    expect(textOf(block(app.root)!)).toContain('Request preview')
    await openFirst(app); expect(block(app.root)).toBeUndefined()
    await press(app.root, 'Edit next run')
    expect(textOf(block(app.root)!)).toContain('Request preview')
  } finally { es.restore() }
})

test('one shell: a product name h1, a lede under Start here, a model label, a refused model list is a warning', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': new Response('no', { status: 500 }) })
  const all_ = all(app.root)
  expect(textOf(all_.find(n => n.tag === 'h1')!)).toBe('llm-harness-builder')
  expect(textOf(app.root)).toContain('See what your agent harness really sends to the model, and why a run fails.')
  expect(all_.some(n => n.tag === 'label' && textOf(n) === 'Model')).toBe(true)
  expect(textOf(all_.find(n => n.tag === 'h2' && textOf(n).startsWith('Runs'))!)).toContain('Example bench →')
  expect(all_.some(n => String(n.props.class ?? '').split(' ').includes('warn') && textOf(n).startsWith('cannot list models'))).toBe(true)
})

test('Start here is an h2 under the page h1, not an h5; the Workdir label names its box', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  const all_ = all(app.root)
  expect(all_.some(n => n.tag === 'h5')).toBe(false)
  const sh = all_.find(n => textOf(n) === 'Start here' && /^h\d$/.test(n.tag))!
  expect(sh.tag).toBe('h2'); expect(String(sh.props.class).split(' ')).toContain('head')
  const label = all_.find(n => n.tag === 'label' && textOf(n) === 'Workdir')!
  expect(label.props.for).toBeTruthy()
  expect(all_.find(n => n.tag === 'input' && n.props.id === label.props.for)!.props.placeholder).toBe('/path/to/project')
})

test('the run head labels its id', async () => {
  const ex = [{ id: '059867d3', harness: 'bare', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': [], '/api/runs?example=1': ex, '/api/models': [] })
  const es = streamsOf()
  try {
    await press(app.root, 'PASS')
    const h = all(headOf(app.root)!)
    const code = h.find(n => n.tag === 'code' && textOf(n) === '059867d3')!
    expect(code).toBeTruthy()
    expect(h.some(n => hasClass(n, 'muted') && textOf(n) === 'run')).toBe(true)
  } finally { es.restore() }
})

test('Example runs stays reachable after the first run', async () => {
  const ex = [{ id: '059867d3', harness: 'bare', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const mine = [{ id: 'r1', harness: 'bare', task: 'mine', started: 2, active: false, reason: 'final' }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': mine, '/api/runs?example=1': ex, '/api/models': [] })
  const es = streamsOf()
  try {
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('mine'))!.props.onClick(); await settle()
    await press(app.root, 'Example runs')
    expect(textOf(headOf(app.root)!)).toContain('059867d3')
  } finally { es.restore() }
})

test('a filter with no match says so; Clear brings the list back', async () => {
  const mine = [{ id: 'r1', harness: 'bare', task: 'first task', started: 2, active: false, reason: 'final' }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': mine, '/api/models': [] })
  const box = all(app.root).find(n => n.tag === 'input' && n.props['aria-label'] === 'Filter runs')!
  box.value = 'zzz'; box.on.input?.forEach(f => f({ target: box })); await settle()
  expect(textOf(app.root)).toContain(t('app.noMatch', { q: 'zzz' }))
  expect(textOf(app.root)).not.toContain('first task')
  await press(app.root, 'Clear')
  expect(textOf(app.root)).not.toContain(t('app.noMatch', { q: 'zzz' }))
  expect(textOf(app.root)).toContain('first task')
})

test('a run with no turn or call count shows no bare dash', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', task: 'x', started: 2, active: false }], '/api/models': [] })
  const meta = all(app.root).find(n => hasClass(n, 'meta'))!
  expect(textOf(meta)).not.toContain('-')
})

test('folder picker rows are buttons; the empty line is not', async () => {
  const dirs = (path: string, parent: string | null, names: string[]) => ({ path, parent, dirs: names.map(n => ({ name: n, path: `${path}/${n}` })) })
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [], '/api/dirs?path=': dirs('/w', '/', ['a', 'b']) })
  all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Browse…')!.props.onClick(); await settle()
  const list = all(app.root).find(n => n.props.class === 'dirs')!
  expect(list.children.filter(n => n.tag === 'button').map(textOf)).toEqual(['..', 'a/', 'b/'])
  expect(list.children.filter(n => n.tag === 'button').every(n => n.props.class === 'dir' && n.props.onClick)).toBe(true)
})

test('⌘↵ / Ctrl+↵ in Task runs only when Run is enabled; Esc closes a finished run, never a live one', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const app = await mount(answers)
  let es: { onmessage?: (m: { data: string }) => void } = {}
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; constructor() { es = this } addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    const task = () => all(app.root).find(n => n.tag === 'textarea' && n.props.id === 'task')!
    const label = all(app.root).find(n => n.tag === 'label' && n.props.for === 'task')
    expect(label).toBeDefined()
    const key = (n: N | undefined, e: object) => { for (; n; n = n.parent) [n.props.onKeydown].flat().filter(Boolean).forEach(f => f({ preventDefault() {}, ...e })) } // bubbles up like a browser
    const runs = () => app.calls.filter(c => c.url === '/api/runs' && c.body)
    key(task(), { key: 'Enter', metaKey: true }); await settle()
    expect(runs()).toHaveLength(0) // no workdir yet: Run is disabled
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Create demo project')!.props.onClick(); await settle()
    answers['/api/runs'] = { runId: 'r1' }
    key(task(), { key: 'Enter', metaKey: true }); await settle()
    answers['/api/runs'] = []
    expect(runs()).toHaveLength(1)
    // the open run folds the composer: Edit next run brings Task and the picker back, so the keys below reach them
    all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Edit next run')!.props.onClick(); await settle()
    key(task(), { key: 'Enter', ctrlKey: true }); await settle()
    expect(runs()).toHaveLength(1) // running: no second start
    const stage = () => all(app.root).find(n => hasClass(n, 'run-head'))!
    const open = () => all(app.root).some(n => hasClass(n, 'run-head'))
    key(stage(), { key: 'Escape' }); await settle()
    expect(open()).toBe(true) // a live run is not closed, nor aborted
    es.onmessage!({ data: JSON.stringify({ seq: 0, turn: 0, ts: 0, type: 'done', reason: 'final' }) }); await settle()
    // Esc in Task or the folder picker bubbles through the stage column but never reaches the run view
    const picker = all(app.root).find(n => n.props.class === 'browse film-hide')!
    key(task(), { key: 'Escape' }); key(picker, { key: 'Escape' }); await settle()
    expect(open()).toBe(true)
    key(stage(), { key: 'Escape' }); await settle()
    expect(open()).toBe(false)
    expect(app.calls.some(c => c.url.endsWith('/abort'))).toBe(false)
  } finally { globalThis.EventSource = savedES }
})

// An open run folds the composer (Workdir and Task) to one bar; the form column folds on its own button.
const byId = (root: N, id: string) => all(root).find(n => n.props.id === id)
const typeInto = async (root: N, id: string, v: string) => { const b = byId(root, id)!; b.value = v; b.on.input?.forEach(f => f({ target: b })); await settle() }
const barOf = (root: N) => all(root).find(n => hasClass(n, 'compose-bar'))
const firstRun = (over: object = {}) => [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false, ...over }]
const runHere = async (root: N, answers: Record<string, unknown>) => {
  await press(root, 'Create demo project')
  answers['/api/runs'] = { runId: 'r1' }; await press(root, 'Run'); answers['/api/runs'] = []
}

test('an open run folds the composer to one bar; Edit next run brings it back with the form\'s values', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  try {
    await typeInto(app.root, 'task', 'abc'); await typeInto(app.root, 'workdir', '/w')
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(byId(app.root, 'task')).toBeUndefined()
    const bar = textOf(barOf(app.root)!)
    expect(bar).toContain('Edit next run'); expect(bar).toContain('abc')
    expect(bar).not.toContain('first task') // the next run's task, not the open run's
    await press(app.root, 'Edit next run')
    expect(byId(app.root, 'task')!.value).toBe('abc'); expect(byId(app.root, 'workdir')!.value).toBe('/w')
    expect(barOf(app.root)).toBeUndefined()
  } finally { es.restore() }
})

test('closing the run shows the whole composer again', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun(), '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(byId(app.root, 'task')).toBeUndefined()
    all(headOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Close run')!.props.onClick(); await settle()
    expect(byId(app.root, 'task')).toBeDefined(); expect(byId(app.root, 'workdir')).toBeDefined()
    expect(barOf(app.root)).toBeUndefined()
  } finally { es.restore() }
})

test('a live run keeps Run, Abort and its status while folded', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const here = await mount(answers)
  const es = streamsOf()
  try {
    await runHere(here.root, answers)
    es.streams[0].onmessage!(ev(0, { type: 'llm_request', payload: { model: 'm' } })); await settle()
    expect(byId(here.root, 'task')).toBeUndefined()
    expect(button(here.root, 'Run next')).toBeDefined()
    expect(button(here.root, 'Abort')!.props.disabled).toBe(false)
    expect(chipOf(here.root, 'running · turn 1')).toBeDefined()
  } finally { es.restore() }
  // opened from the rail while the server still runs it
  const rail = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ active: true }), '/api/models': [] })
  const es2 = streamsOf()
  try {
    await openFirst(rail)
    expect(byId(rail.root, 'task')).toBeUndefined()
    expect(button(rail.root, 'Abort')!.props.disabled).toBe(false)
    expect(hasClass(all(rail.root).find(n => hasClass(n, 'run-row'))!, 'stuck')).toBe(true)
  } finally { es2.restore() }
})

test('the Run row sticks while a run can be aborted; a finished run\'s header sticks instead', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const app = await mount(answers)
  const es = streamsOf()
  const row = () => all(app.root).find(n => hasClass(n, 'run-row'))!
  try {
    expect(hasClass(row(), 'stuck')).toBe(true) // no run open: the row sticks, as it always did
    await runHere(app.root, answers)
    expect(byId(app.root, 'task')).toBeUndefined()
    expect(hasClass(row(), 'stuck')).toBe(true); expect(hasClass(headOf(app.root)!, 'stuck')).toBe(false)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(hasClass(row(), 'stuck')).toBe(false); expect(hasClass(headOf(app.root)!, 'stuck')).toBe(true)
  } finally { es.restore() }
})

test('Hide form folds the form column and says so', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  const fold = () => all(app.root).find(n => n.tag === 'button' && hasClass(n, 'fold'))!
  const folded = () => hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')
  try {
    expect(fold().props['aria-expanded']).toBe(true)
    expect(textOf(fold())).toBe('Hide form'); expect(folded()).toBe(false)
    fold().props.onClick(); await settle()
    expect(folded()).toBe(true)
    expect(textOf(fold())).toBe('Show form'); expect(fold().props['aria-expanded']).toBe(false)
    fold().props.onClick(); await settle()
    expect(folded()).toBe(false)
    // Edit next run opens the form too: the next run is edited there
    fold().props.onClick(); await openFirst(app)
    await press(app.root, 'Edit next run')
    expect(folded()).toBe(false)
  } finally { es.restore() }
})

test('opening a run folds the form; Show form brings it back', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  const fold = () => all(app.root).find(n => n.tag === 'button' && hasClass(n, 'fold'))!
  const folded = () => hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')
  try {
    expect(folded()).toBe(false)
    await openFirst(app)
    expect(folded()).toBe(true); expect(textOf(fold())).toBe('Show form')
    fold().props.onClick(); await settle()
    expect(folded()).toBe(false)
  } finally { es.restore() }
})

test('Compare groups folds the composer and is titled with both counts', async () => {
  const runs = [{ id: 'r2', task: 'second task', active: false }, { id: 'r3', task: 'third task', active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    expect(byId(app.root, 'task')).toBeDefined()
    const card = (task: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(task))!
    for (const [task, g] of [['second task', 'A'], ['third task', 'B']] as const) { all(card(task)).find(n => n.tag === 'button' && textOf(n) === g)!.props.onClick({ stopPropagation() {} }); await settle() }
    button(app.root, 'Compare groups')!.props.onClick(); await settle()
    expect(byId(app.root, 'task')).toBeUndefined()
    const h = all(app.root).find(n => n.tag === 'h2' && textOf(n).startsWith('A (1 run) vs B (1 run)'))
    expect(h).toBeDefined()
  } finally { es.restore() }
})

test('the folded composer shows no workdir in film mode', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun(), '/api/models': [] })
  const es = streamsOf()
  try {
    await typeInto(app.root, 'workdir', '/Users/me/proj'); await typeInto(app.root, 'task', 'fix /Users/me/proj/a.js')
    setFilm(true)
    await openFirst(app)
    expect(byId(app.root, 'workdir')).toBeUndefined()
    const bar = textOf(barOf(app.root)!)
    expect(bar).not.toContain('/Users/me'); expect(bar).toContain('fix …/')
  } finally { es.restore() }
})

test('a preset or a family button can be undone: the prompt, the template and the hint come back', async () => {
  const mk = harness({ systemPrompt: 'my own prompt', toolCalls: { mode: 'native' } })
  const app = await mount({ '/api/harnesses': [{ name: 'u' }], '/api/harnesses/u': mk, '/api/runs': [], '/api/models': [] })
  await app.load('u')
  const press = async (label: string) => { all(app.root).find(n => n.tag === 'button' && textOf(n) === label)!.props.onClick(); await settle() }
  const prompt = () => all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  const box = prompt(); box.value = 'my own prompt, edited'; box.on.input?.forEach(f => f({ target: box })); await settle()
  await press('strict-json')
  expect(prompt().value).not.toBe('my own prompt, edited')
  expect(textOf(app.root)).toContain('strict-json: system prompt replaced')
  await press('Undo'); expect(prompt().value).toBe('my own prompt, edited')
  expect(textOf(app.root)).not.toContain('system prompt replaced')
  await press('qwen3')
  expect(textOf(app.root)).toContain('qwen3: ')
  await press('Undo'); expect(prompt().value).toBe('my own prompt, edited')
  expect(textOf(app.root)).not.toContain('qwen3: ')
  expect(all(app.root).some(n => n.tag === 'button' && textOf(n) === 'Undo')).toBe(false)
  await press('Save as')
  expect(app.calls.filter(c => c.url.startsWith('/api/harnesses/') && c.body).at(-1)!.body.toolCalls).toEqual(mk.toolCalls)
})

test('Undo leaves once the form is edited after the button, and the edit stays', async () => {
  const app = await mount({ '/api/harnesses': [{ name: 'u' }], '/api/harnesses/u': harness({ systemPrompt: 'mine', toolCalls: { mode: 'native' } }), '/api/runs': [], '/api/models': [] })
  await app.load('u')
  const press = async (label: string) => { all(app.root).find(n => n.tag === 'button' && textOf(n) === label)!.props.onClick(); await settle() }
  const undo = () => all(app.root).some(n => n.tag === 'button' && textOf(n) === 'Undo')
  const prompt = () => all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  await press('strict-json'); expect(undo()).toBe(true)
  const box = prompt(); box.value = 'typed after'; box.on.input?.forEach(f => f({ target: box })); await settle()
  expect(undo()).toBe(false); expect(prompt().value).toBe('typed after')
  await press('qwen3'); expect(undo()).toBe(true)
  const sel = all(app.root).find(n => n.tag === 'input' && n.props.type === 'checkbox')!
  sel.props.onChange?.({ target: { checked: true } }); sel.on.change?.forEach(f => f({ target: { checked: true } })); await settle()
  expect(undo()).toBe(false)
})

test('loading over unsaved edits asks first; a clean form, or only a picked model, never asks', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': harness({ name: 'k', systemPrompt: 'LOADED' }) })
  const prompt = () => all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  const edit = async (v: string) => { const b = prompt(); b.value = v; b.on.input?.forEach(f => f({ target: b })); await settle() }
  let asked = 0, answer = false
  globalThis.confirm = (m?: string) => { asked++; expect(m).toBe(en['app.discard']); return answer }
  await app.type('picked', true)           // only a model: loading throws nothing away
  await app.load('k')
  expect(asked).toBe(0)
  await edit('MINE')
  await app.load('k')                      // refused
  expect(asked).toBe(1)
  expect(prompt().value).toBe('MINE')
  answer = true
  await app.load('k')
  expect(asked).toBe(2)
  expect(prompt().value).toBe('LOADED')
  await app.load('k')                      // clean again
  expect(asked).toBe(2)
})

// Save as over a name the page already lists asks first; the name is compared without case.
const typeName = async (app: { root: N }, v: string) => { const b = nameBox(app.root); b.value = v; b.on.input?.forEach(f => f({ target: b })); await settle() }
test('Save as over another existing harness asks; no keeps the file and the form', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'bare' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await typeName(app, 'bare')
  let asked = ''
  globalThis.confirm = (m?: string) => { asked = String(m); return false }
  await press(app.root, 'Save as')
  expect(asked).toBe(en['app.overwrite'].replace('{name}', 'bare'))
  expect(app.calls.some(c => c.url.startsWith('/api/harnesses/') && c.body)).toBe(false)
  expect(nameBox(app.root).value).toBe('bare')
  expect(all(app.root).filter(n => n.props.role === 'alert' && textOf(n)).length).toBe(0)
})

test('the name is compared without case: Tuned over tuned asks', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await typeName(app, 'Tuned')
  let asked = 0
  globalThis.confirm = () => { asked++; return false }
  await press(app.root, 'Save as')
  expect(asked).toBe(1)
  expect(app.calls.some(c => c.url.startsWith('/api/harnesses/') && c.body)).toBe(false)
})

test('Save as over an existing name saves when yes', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  globalThis.confirm = () => true
  await press(app.root, 'Save as')
  expect(app.calls.find(c => c.url === '/api/harnesses/tuned' && c.body)).toBeDefined()
})

test('Save as under a new name saves without asking', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await typeName(app, 'fresh')
  let asked = 0
  globalThis.confirm = () => { asked++; return false }
  await press(app.root, 'Save as')
  expect(asked).toBe(0)
  expect(app.calls.find(c => c.url === '/api/harnesses/fresh' && c.body)).toBeDefined()
})

// Save as asks only when it could replace something the form did not load (J2). PUTs of one harness; the row under Harness.
const puts = (app: { calls: { url: string; body?: any }[] }, name = 'tuned') => app.calls.filter(c => c.url === `/api/harnesses/${name}` && c.body).length
const stateOf = (root: N) => textOf(all(root).find(n => n.tag === 'div' && n.props.class === 'form-state')!)
const counting = () => { const c = { asked: [] as string[], answer: false }; globalThis.confirm = (m?: string) => { c.asked.push(String(m)); return c.answer }; return c }

test('Save as the loaded name, unchanged on disk, saves without asking', async () => {
  // the draft keeps a digest of the file, never its text; a file with an MCP env: the stripped-draft tests below
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await editPrompt(app.root, 'MINE')
  expect(JSON.parse(app.storage.get(DRAFT_KEY)!).loadedFile).toMatch(/^[0-9a-f]{64}$/)
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(1)
  await editPrompt(app.root, 'MINE again') // the file is now what this page wrote: still nothing to ask
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(2)
})

test('Save as the loaded name asks when the file changed since it was loaded; no sends no PUT', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) }
  const app = await mount(answers)
  await app.load('tuned')
  answers['/api/harnesses/tuned'] = harness({ name: 'tuned', systemPrompt: 'written elsewhere' })
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([en['app.overwriteChanged'].replace('{name}', 'tuned')])
  expect(puts(app)).toBe(0)
  expect(stateOf(app.root)).toBe('')
})

test('with tuned and Tuned both listed and tuned loaded, Save as Tuned asks naming Tuned; Save as tuned does not', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'Tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  const c = counting()
  await typeName(app, 'Tuned')
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([en['app.overwrite'].replace('{name}', 'Tuned')])
  expect(puts(app, 'Tuned')).toBe(0)
  await typeName(app, 'tuned')
  await press(app.root, 'Save as')
  expect(c.asked).toHaveLength(1)
  expect(puts(app)).toBe(1)
})

test('Save as the loaded name after the file was deleted saves without asking', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) }
  const app = await mount(answers)
  await app.load('tuned')
  const c = counting()
  // another failure is said and saves nothing, even one that says 'not found': only the status tells a gone file
  answers['/api/harnesses/tuned'] = (b: unknown) => b ? { ok: true } : new Response(JSON.stringify({ error: 'not found' }), { status: 500 })
  await press(app.root, 'Save as')
  expect(textOf(all(app.root).find(n => n.props.role === 'alert')!)).toBe('not found')
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(0)
  answers['/api/harnesses/tuned'] = (b: unknown) => b ? { ok: true } : new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
  answers['/api/harnesses'] = [] // gone: the list no longer names it either
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(1)
  expect(textOf(all(app.root).find(n => n.props.role === 'alert')!)).toBe('')
})

test('Save as the loaded name asks when the server cannot read the file but still lists it; no sends no PUT', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) }
  const app = await mount(answers)
  await app.load('tuned')
  // a hand edit left a syntax error: its read is a 404 as a gone file's is, but the list still names it
  answers['/api/harnesses/tuned'] = (b: unknown) => b ? { ok: true } : new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([en['app.overwriteChanged'].replace('{name}', 'tuned')])
  expect(puts(app)).toBe(0)
  // a list that fails is said, and nothing is saved or asked
  answers['/api/harnesses'] = new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
  c.answer = true
  await press(app.root, 'Save as')
  expect(textOf(all(app.root).find(n => n.props.role === 'alert')!)).toBe('boom')
  expect(c.asked).toHaveLength(1)
  expect(puts(app)).toBe(0)
})

test('a pick while Save as checks the file loads nothing: the save writes the form that was on screen', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'other' }],
    '/api/harnesses/tuned': harness({ name: 'tuned', systemPrompt: 'TUNED' }), '/api/harnesses/other': harness({ name: 'other', systemPrompt: 'OTHER' }) }
  const app = await mount(answers)
  await app.load('tuned')
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  answers['/api/harnesses/tuned'] = async (b: unknown) => { if (b) return { ok: true }; await gate; return harness({ name: 'tuned', systemPrompt: 'TUNED' }) }
  counting()
  await press(app.root, 'Save as') // held at the pre-save GET
  await app.load('other')
  release(); await settle()
  expect(app.calls.some(c => c.url === '/api/harnesses/other')).toBe(false)
  expect(app.calls.filter(c => c.url === '/api/harnesses/tuned' && c.body).map(c => c.body.systemPrompt)).toEqual(['TUNED'])
})

test('a refused Save as shows the error, no Saved line, keeps "unsaved changes" and the draft', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }],
    '/api/harnesses/tuned': (b: unknown) => b ? new Response(JSON.stringify({ errors: ['loop.maxTurns must be a positive integer'] }), { status: 400 }) : harness({ name: 'tuned' }) })
  await app.load('tuned')
  await editPrompt(app.root, 'MINE')
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([])
  expect(textOf(all(app.root).find(n => n.props.role === 'alert')!)).toBe('loop.maxTurns must be a positive integer')
  expect(stateOf(app.root)).toBe(en['form.unsaved'])
  expect(textOf(app.root)).not.toContain('Saved harnesses/')
  expect(JSON.parse(app.storage.get(DRAFT_KEY)!).config.systemPrompt).toBe('MINE')
  await press(app.root, 'Save as') // the refused body is not on disk: the file is still the one loaded
  expect(c.asked).toEqual([])
})

test('Save as and load errors show under the form\'s name row, Browse\'s under Workdir, none in the Run row; each goes on its next success', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'bare' }], '/api/harnesses/tuned': harness({ name: 'tuned' }),
    '/api/harnesses/bare': new Response(JSON.stringify({ error: 'boom' }), { status: 500 }),
    '/api/dirs?path=': () => new Response(JSON.stringify({ error: 'no such folder' }), { status: 400 }) }
  const app = await mount(answers)
  const alerts = () => all(app.root).filter(n => n.props.role === 'alert' && textOf(n))
  const inside = (n: N, cls: string) => { for (let p = n.parent; p; p = p.parent) if (String(p.props.class).split(' ').includes(cls)) return true; return false }
  await app.load('bare')
  expect(alerts().map(textOf)).toEqual(['boom'])
  expect(inside(alerts()[0], 'cfg')).toBe(true)
  await app.load('tuned')
  expect(alerts()).toEqual([])
  await press(app.root, 'Browse…')
  expect(alerts().map(textOf)).toEqual(['no such folder'])
  expect(inside(alerts()[0], 'browse')).toBe(true)
  const wd = all(app.root).find(n => n.props.id === 'workdir')!; wd.value = '/w'; wd.on.input.forEach((f: (e: object) => void) => f({ target: wd })); await settle()
  expect(alerts()).toEqual([]) // it was about the folder typed before
  wd.value = ''; wd.on.input.forEach((f: (e: object) => void) => f({ target: wd })); await settle()
  await press(app.root, 'Browse…')
  expect(alerts().map(textOf)).toEqual(['no such folder'])
  answers['/api/dirs?path='] = { path: '/w', parent: null, dirs: [] }
  await press(app.root, 'Browse…')
  expect(alerts()).toEqual([])
})

test('Save as a name outside the rule sends nothing and says the rule: # would cut the URL to tuned\'s file, ., .. or an empty name to another route', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  const c = counting()
  for (const name of ['tuned#x', 'a/b', '..', '']) {
    const box = nameBox(app.root); box.value = name; box.on.input.forEach((f: (e: object) => void) => f({ target: box })); await settle()
    await press(app.root, 'Save as')
    expect(all(app.root).filter(n => n.props.role === 'alert' && textOf(n)).map(textOf), name).toEqual([en['app.badName']])
  }
  expect(c.asked).toEqual([])
  expect(app.calls.filter(c => c.body && c.url.startsWith('/api/harnesses'))).toEqual([])
})

test('a Browse answer about a folder no longer typed is dropped', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const app = await mount({ ...base, '/api/harnesses': [], '/api/dirs?path=%2Fnope': async () => { await gate; return new Response(JSON.stringify({ error: 'ENOENT /nope' }), { status: 400 }) } })
  const wd = all(app.root).find(n => n.props.id === 'workdir')!
  const type = async (v: string) => { wd.value = v; wd.on.input.forEach((f: (e: object) => void) => f({ target: wd })); await settle() }
  await type('/nope')
  await press(app.root, 'Browse…')
  await type('/home/me/proj')
  release(); await settle()
  expect(all(app.root).filter(n => n.props.role === 'alert' && textOf(n))).toEqual([])
})

test('Save as whose write went through says Saved; a list that then fails to come back is said in the Run row, not as a failed save', async () => {
  const answers: Record<string, unknown> = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) }
  const app = await mount(answers)
  await app.load('tuned')
  await editPrompt(app.root, 'MINE')
  answers['/api/runs'] = new Response(JSON.stringify({ error: 'runs: boom' }), { status: 500 })
  counting().answer = true
  await press(app.root, 'Save as')
  expect(puts(app)).toBe(1)
  expect(stateOf(app.root)).toBe(en['form.saved'].replace('{name}', 'tuned'))
  const said = all(app.root).filter(n => n.props.role === 'alert' && textOf(n))
  expect(said.map(textOf)).toEqual(['runs: boom'])
  expect(said[0].parent!.props.class).not.toBe('cfg')
})

test('a failed load leaves loaded as it was', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }, { name: 'bare' }], '/api/harnesses/tuned': harness({ name: 'tuned' }),
    '/api/harnesses/bare': new Response(JSON.stringify({ error: 'boom' }), { status: 500 }) })
  await app.load('tuned')
  await app.load('bare')
  expect(textOf(all(app.root).find(n => n.tag === 'select')!.children.find(n => n.tag === 'option')!)).toBe('tuned')
  expect(textOf(all(app.root).find(n => n.props.role === 'alert')!)).toBe('boom')
  const c = counting()
  await press(app.root, 'Save as') // the file it knows is still tuned's: unchanged, nothing to ask
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(1)
})

test('after Save as the row says Saved harnesses/<name>.json, until the next edit', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await typeName(app, 'fresh')
  await press(app.root, 'Save as')
  expect(stateOf(app.root)).toBe('Saved harnesses/fresh.json')
  lang.value = 'uk'; await settle()
  expect(stateOf(app.root)).toBe(uk['form.saved'].replace('{name}', 'fresh'))
  lang.value = 'en'
  await editPrompt(app.root, 'MINE')
  expect(stateOf(app.root)).toBe(en['form.unsaved'])
  globalThis.confirm = () => true
  await app.load('tuned') // a load clears it: the form is tuned's now
  expect(stateOf(app.root)).toBe('')
})

/** A keydown as the window delivers it: to each keydown listener added and not removed since. */
const keydown = (app: { added: [string, unknown][]; removed: [string, unknown][] }, e: object) => {
  const ev = { key: 's', code: 'KeyS', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, prevented: false, preventDefault() { this.prevented = true }, ...e }
  for (const [type, fn] of app.added) if (type === 'keydown' && !app.removed.some(([t, f]) => t === type && f === fn)) (fn as (e: object) => void)(ev)
  return ev
}

test('⌘S and Ctrl+S save; Ctrl with code KeyS and key "\u0456" saves; a repeat saves once; an MCP error blocks it', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  const c = counting()
  expect(all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Save as')!.props.title).toBe('Save as (⌘S)')
  expect(keydown(app, { metaKey: true }).prevented).toBe(true); await settle()
  expect(puts(app)).toBe(1)
  expect(keydown(app, { metaKey: true, repeat: true }).prevented).toBe(true); await settle()
  expect(puts(app)).toBe(1)
  keydown(app, { ctrlKey: true }); await settle()
  expect(puts(app)).toBe(2)
  keydown(app, { ctrlKey: true, key: '\u0456' }); await settle() // the S key on a Ukrainian layout
  expect(puts(app)).toBe(3)
  keydown(app, { metaKey: true, code: 'KeyO', key: 's' }); await settle() // Dvorak's s sits where QWERTY has O
  expect(puts(app)).toBe(4)
  expect(keydown(app, { ctrlKey: true, shiftKey: true }).prevented).toBe(false) // not ours: the browser keeps it
  expect(keydown(app, { metaKey: true, altKey: true }).prevented).toBe(false)
  expect(keydown(app, { key: 's' }).prevented).toBe(false)
  await settle()
  expect(puts(app)).toBe(4)
  const mcp = all(app.root).find(n => n.props['aria-label'] === 'MCP servers (JSON)')!
  mcp.props.onInput({ target: { value: '{ not json' } }); await settle()
  expect(keydown(app, { metaKey: true }).prevented).toBe(true); await settle()
  expect(puts(app)).toBe(4)
  expect(c.asked).toEqual([])
})

test('leaving Workbench removes the same keydown function; a keydown after that sends no PUT', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  const on = app.added.filter(([type]) => type === 'keydown')
  expect(on).toHaveLength(1)
  tabButton(app.root).props.onClick(); await settle()
  const off = app.removed.filter(([type]) => type === 'keydown')
  expect(off).toHaveLength(1)
  expect(off[0][1]).toBe(on[0][1])
  keydown(app, { metaKey: true }); await settle()
  expect(puts(app)).toBe(0)
})

test('⌘S commits the box being typed in first: a model id typed without Enter is in the PUT; a focused checkbox is left alone', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  await app.load('tuned')
  await app.type('typed-model', false) // input events only: the .lazy box takes its value on change
  const box = all(app.root).find(n => n.props.placeholder === 'or type a model id')!
  const fired: Event[] = []
  const focusOn = (activeElement: object) => { (globalThis as { document?: unknown }).document = { activeElement } }
  focusOn({ tagName: 'INPUT', type: 'text', dispatchEvent: (e: Event) => { fired.push(e); box.on.change?.forEach(f => f({ target: box })) } })
  const q = counting()
  keydown(app, { metaKey: true }); await settle()
  expect(fired.map(e => [e.type, e.bubbles])).toEqual([['change', true]])
  expect(app.calls.filter(c => c.url === '/api/harnesses/tuned' && c.body).at(-1)!.body.backend.model).toBe('typed-model')
  focusOn({ tagName: 'INPUT', type: 'checkbox', dispatchEvent: (e: Event) => { fired.push(e) } }) // its change has happened: another would flip a tool
  keydown(app, { metaKey: true }); await settle()
  expect(fired).toHaveLength(1)
  expect(puts(app)).toBe(2)
  expect(q.asked).toEqual([])
})

// A draft that lost a key, token or MCP env says so, and its Save as never overwrites the file quietly.
const withEnv = () => harness({ name: 'tuned', mcpServers: { fs: { command: 'npx', env: { TOKEN: 'fixture-token-7' } } } as never })
async function reloaded(file: ReturnType<typeof harness>) {
  const answers = { ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': file }
  const first = await mount(answers)
  await first.load('tuned')
  await typeInto(first.root, 'workdir', '/tmp/w') // the form is as loaded; the workdir is what makes a draft
  first.unmount()
  return mount(answers, { storage: first.storage })
}

test('a reload of a loaded harness whose MCP env the draft could not keep says so; Save as asks, and no sends no PUT', async () => {
  const app = await reloaded(withEnv())
  expect(textOf(restoredOf(app.root)!)).toContain(en['app.restoredStripped'])
  expect(app.storage.get(DRAFT_KEY)).not.toContain('fixture-token-7')
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([en['app.overwrite'].replace('{name}', 'tuned')])
  expect(puts(app)).toBe(0)
})

test('a reload of a clean loaded harness says nothing of secrets, and Save as saves it without asking', async () => {
  const app = await reloaded(harness({ name: 'tuned' }))
  expect(restoredOf(app.root)).toBeDefined()
  expect(textOf(restoredOf(app.root)!)).not.toContain(en['app.restoredStripped'])
  const c = counting()
  await press(app.root, 'Save as')
  expect(c.asked).toEqual([])
  expect(puts(app)).toBe(1)
})

// To Workbench from the open bench run's heading. Bench reads `document` (visibility, title), which this renderer has none of:
// a stub, removed by afterEach once the app (and the Bench a failed test leaves open) is unmounted.
const benchDate = '2026-09-13T10:00:00.000Z'
const benchAnswers = (config: ReturnType<typeof harness>) => {
  const files = [{ file: 'b1.json', date: benchDate, model: ['bench-model'], complete: true, task: 't', rows: [{ name: config.name, pass: 1, runs: 1 }] }]
  const result = { version: 1, date: benchDate, task: 't', n: 1, timeoutS: 60, complete: true, harnesses: [{ name: config.name, config, pass: 1, reasons: { final: 1 },
    median: { turns: 1, toolCalls: 1, ms: 1 }, runs: [{ round: 1, verdict: 'PASS', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: '/tmp/bench-wd', trace: 'aabbccdd' }] }] }
  return { '/api/bench?': { files }, '/api/bench?file=b1.json': { files, result, analysis: {} } }
}
async function viaBench(root: N) {
  (globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
  const es = streamsOf() // the run's trace stream: opened, never fed
  try {
    button(root, 'Bench')!.props.onClick(); await settle()
    all(root).find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes('b1.json'))!.props.onClick(); await settle()
    all(root).find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
    button(root, 'To Workbench')!.props.onClick(); await settle()
  } finally { es.restore() }
}
const noticeOf = (root: N) => all(root).find(n => hasClass(n, 'from-bench'))
const workdirBox = (root: N) => all(root).find(n => n.props.placeholder === '/path/to/project')!

test('To Workbench on a fresh page replaces the form without asking: the model the page picked by itself is not an edit', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': ['qwen3:8b'], ...benchAnswers(harness({ name: 'bench-h' })) })
  expect(all(app.root).find(n => n.props['aria-label'] === 'Model id')!.value).toBe('qwen3:8b') // picked by the page
  let asked = 0
  globalThis.confirm = () => { asked++; return false }
  await viaBench(app.root)
  expect(asked).toBe(0)
  expect(nameBox(app.root).value).toBe('bench-h')
  expect(all(app.root).find(n => n.props.placeholder === '/path/to/project')!.value).toBe('') // the run's temp workdir is gone after the run
})

test('To Workbench over a real edit asks; a no leaves the form, the workdir and the tab as they were', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': ['qwen3:8b'], ...benchAnswers(harness({ name: 'bench-h', systemPrompt: 'BENCH' })) })
  const prompt = () => all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  const b = prompt(); b.value = 'MINE'; b.on.input?.forEach(f => f({ target: b })); await settle()
  const wd = all(app.root).find(n => n.props.placeholder === '/path/to/project')!
  wd.value = '/tmp/mine'; wd.on.input?.forEach(f => f({ target: wd })); await settle()
  let asked = 0
  globalThis.confirm = () => { asked++; return false }
  await viaBench(app.root)
  expect(asked).toBe(1)
  expect(button(app.root, 'To Workbench')).toBeDefined() // still on the Bench tab
  workbench(app.root).props.onClick(); await settle()
  expect(prompt().value).toBe('MINE')
  expect(nameBox(app.root).value).not.toBe('bench-h')
  expect(all(app.root).find(n => n.props.placeholder === '/path/to/project')!.value).toBe('/tmp/mine')
})

// The fresh page's backend: Ollama on this machine, with the model it picked from the list.
const mine = { kind: 'ollama' as const, baseUrl: 'http://localhost:11434', model: 'qwen3:8b', temperature: 0.2 }
const fromBench = (backend: object, over: Record<string, unknown> = {}) =>
  mount({ '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': harness({ name: 'k' }), '/api/runs': [], '/api/models': ['qwen3:8b'], ...benchAnswers(harness({ name: 'bench-h', backend: backend as never })), ...over })

test('To Workbench keeps your workdir and says what it loaded', async () => {
  const app = await fromBench(mine)
  const wd = workdirBox(app.root); wd.value = '/tmp/mine'; wd.on.input?.forEach(f => f({ target: wd })); await settle()
  await viaBench(app.root)
  expect(workdirBox(app.root).value).toBe('/tmp/mine')
  const n = noticeOf(app.root)!
  expect(n.props.role).toBe('status')
  expect(hasClass(n, 'hint')).toBe(true)
  // the same backend as yours: nothing about it is said
  expect(textOf(n).trim()).toBe(`${t('app.fromBench', { harness: 'bench-h', bench: 'b1.json' })} ×`)
  expect(all(n).find(c => c.tag === 'button')!.props['aria-label']).toBe('Dismiss')
})

test('a backend differing only in host is named, with its host', async () => {
  const app = await fromBench({ ...mine, baseUrl: 'http://10.0.0.9:11434' })
  await viaBench(app.root)
  // no key on either side: no word about one
  expect(textOf(noticeOf(app.root)!).trim()).toBe(`${t('app.fromBench', { harness: 'bench-h', bench: 'b1.json' })} ${t('app.fromBenchBackend', { backend: 'ollama (native) qwen3:8b', host: '10.0.0.9:11434' })} ×`)
})

test('the key\'s env name is named when set', async () => {
  const app = await fromBench({ ...mine, kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'some/model', apiKeyEnv: 'OPENROUTER_API_KEY' })
  await viaBench(app.root)
  const text = textOf(noticeOf(app.root)!)
  expect(text).toContain(t('app.fromBenchBackend', { backend: 'openai-compatible some/model', host: 'openrouter.ai' }))
  expect(text).toContain(t('app.fromBenchKey', { env: 'OPENROUTER_API_KEY' }))
})

test('a key pasted in place of the env name is never printed back: no key line, the value nowhere in the notice', async () => {
  const pasted = 'sk-abc123def456ghi789jkl'
  const app = await fromBench({ ...mine, kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'some/model', apiKeyEnv: pasted })
  await viaBench(app.root)
  const text = textOf(noticeOf(app.root)!)
  // still a backend difference: the line about the backend is there, the key's is not
  expect(text.trim()).toBe(`${t('app.fromBench', { harness: 'bench-h', bench: 'b1.json' })} ${t('app.fromBenchBackend', { backend: 'openai-compatible some/model', host: 'openrouter.ai' })} ×`)
  expect(text).not.toContain(pasted)
})

test('film mode masks the bench\'s model and host in the notice', async () => {
  const app = await fromBench({ ...mine, kind: 'openai', baseUrl: 'http://10.1.2.3:8080/v1', model: 'bench-secret-model' })
  setFilm(true)
  await viaBench(app.root)
  expect(textOf(noticeOf(app.root)!)).toContain(t('app.fromBenchBackend', { backend: 'openai-compatible model', host: 'server' }))
  // another model and server picked in the form: the notice still hides the bench's
  await app.type('other-model', true)
  const url = all(app.root).find(n => n.props['aria-label'] === 'Server address')!
  url.value = 'http://127.0.0.1:9/v1'; url.on.change?.forEach(f => f({ target: url })); await settle()
  const text = textOf(noticeOf(app.root)!)
  expect(text).not.toContain('bench-secret-model'); expect(text).not.toContain('10.1.2.3')
})

test('the form holds a copy: editing it leaves the bench\'s config as it was', async () => {
  const bench = benchAnswers(harness({ name: 'bench-h', systemPrompt: 'BENCH' }))
  const held = bench['/api/bench?file=b1.json']
  // the page gets this very object, so an edit through a shared reference would show in it
  const app = await fromBench(mine, { ...bench, '/api/bench?file=b1.json': () => Object.assign(new Response('{}'), { json: async () => held }) })
  await viaBench(app.root)
  const b = all(app.root).find(n => n.props['aria-label'] === 'System prompt')!
  expect(b.value).toBe('BENCH')
  b.value = 'MINE'; b.on.input?.forEach(f => f({ target: b })); await settle()
  expect(all(app.root).find(n => n.props['aria-label'] === 'System prompt')!.value).toBe('MINE')
  expect(held.result.harnesses[0].config.systemPrompt).toBe('BENCH')
})

test('the notice goes with ×, and with a load', async () => {
  const app = await fromBench(mine)
  await viaBench(app.root)
  all(noticeOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Dismiss')!.props.onClick(); await settle()
  expect(noticeOf(app.root)).toBeUndefined()
  await viaBench(app.root)
  expect(noticeOf(app.root)).toBeDefined()
  // a load also opens a folded form column: the harness it puts there is seen
  all(app.root).find(n => n.tag === 'button' && hasClass(n, 'fold'))!.props.onClick(); await settle()
  await app.load('k')
  expect(noticeOf(app.root)).toBeUndefined()
  expect(hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')).toBe(false)
  // and with a Save as
  await viaBench(app.root)
  expect(noticeOf(app.root)).toBeDefined()
  await press(app.root, 'Save as')
  expect(app.calls.some(c => c.url === '/api/harnesses/bench-h' && c.body)).toBe(true)
  expect(noticeOf(app.root)).toBeUndefined()
})

test('To Workbench while a run is open and the form is folded shows #task and the form column', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [], ...benchAnswers(harness({ name: 'bench-h' })) })
  const es = streamsOf()
  try {
    await openFirst(app)
    all(app.root).find(n => n.tag === 'button' && hasClass(n, 'fold'))!.props.onClick(); await settle()
    expect(byId(app.root, 'task')).toBeUndefined()
    await viaBench(app.root)
    expect(byId(app.root, 'task')).toBeDefined()
    expect(hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')).toBe(false)
  } finally { es.restore() }
})

// Bench kept across tabs: your benches (b1.json) and the shipped example, each its own page; asleep while another tab shows.
const doc = () => (globalThis as { document?: { title: string } }).document!
async function onBench(over: Record<string, unknown> = {}) {
  const own = benchAnswers(harness({ name: 'bench-h' })), b1 = own['/api/bench?file=b1.json']
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [], ...own,
    '/api/bench?file=bench-example.json&example=1': { ...b1, result: { ...b1.result, taskName: 'example-task' } }, ...over })
  ;(globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
  await press(app.root, 'Bench')
  return app
}
const openCard = async (root: N, text: string) => { all(root).find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes(text))!.props.onClick(); await settle() }
const benchHead = (root: N) => { const h = all(root).find(n => hasClass(n, 'bench-head')); return h && textOf(h) }
const runHeading = (root: N) => { const h = all(root).find(n => n.tag === 'h3' && hasClass(n, 'run-head')); return h && textOf(h) }
const polls = (app: { calls: { url: string }[] }) => app.calls.filter(c => c.url.startsWith('/api/bench?')).length

test('Bench keeps the open bench and run across a trip to Workbench', async () => {
  const es = streamsOf()
  try {
    const app = await onBench()
    await openCard(app.root, 'b1.json'); await openCard(app.root, 'aabbccdd')
    const head = benchHead(app.root), run = runHeading(app.root)
    expect(run).toContain('bench-h #1 PASS')
    await press(app.root, 'Workbench')
    expect(benchHead(app.root)).toBeUndefined()
    await press(app.root, 'Bench')
    expect([benchHead(app.root), runHeading(app.root)]).toEqual([head, run])
  } finally { es.restore() }
})

test('no poll while hidden; exactly one chain after return', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const app = await onBench()
    await openCard(app.root, 'b1.json')
    await press(app.root, 'Workbench')
    const away = polls(app)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(polls(app)).toBe(away)
    await press(app.root, 'Bench')
    const back = polls(app)
    expect(back).toBe(away + 1) // back in view: polled at once, not after 2 s
    await vi.advanceTimersByTimeAsync(10_000)
    expect(Math.abs(polls(app) - back - 5)).toBeLessThanOrEqual(1) // one chain every 2 s; two would be ~10
  } finally { apps.splice(0).forEach(a => a.unmount()); vi.useRealTimers() }
})

test('a poll in flight when Bench hides does not change the title', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let hold = false, release = (_: unknown) => {}
    const b1 = benchAnswers(harness({ name: 'bench-h' }))['/api/bench?file=b1.json']
    const app = await onBench({ '/api/bench?file=b1.json': () => hold ? new Promise(r => { release = r }) : b1 })
    await openCard(app.root, 'b1.json')
    expect(doc().title).toBe('1/1 done · bench')
    hold = true
    const n = polls(app)
    await vi.advanceTimersByTimeAsync(2000)
    expect(polls(app)).toBe(n + 1) // the poll is out, its answer held
    await press(app.root, 'Workbench')
    expect(doc().title).toBe('llm-harness-builder')
    release(b1); await settle()
    expect(doc().title).toBe('llm-harness-builder')
    expect(vi.getTimerCount()).toBe(0)
  } finally { apps.splice(0).forEach(a => a.unmount()); vi.useRealTimers() }
})

test('the first mount polls once, not twice', async () => {
  const app = await onBench()
  expect(polls(app)).toBe(1)
})

test('Example bench and back: each shows its own bench', async () => {
  const app = await onBench()
  await openCard(app.root, 'b1.json')
  const own = benchHead(app.root)
  expect(own).not.toContain('example-task')
  await press(app.root, 'Example bench')
  expect(benchHead(app.root)).toContain('example-task')
  await press(app.root, 'Your benches')
  expect(benchHead(app.root)).toBe(own)
  await press(app.root, 'Example bench')
  expect(benchHead(app.root)).toContain('example-task')
})

test('a consent question is dropped by a trip away', async () => {
  const app = await onBench({ '/api/bench/again': () => new Response(JSON.stringify({ consent: { text: 'runs bash', hash: 'h1' } }), { status: 409 }) })
  const box = () => all(app.root).find(n => n.tag === 'input' && n.props.type === 'checkbox' && textOf(n.parent!).includes('I accept'))
  const consent = () => all(app.root).find(n => n.tag === 'pre' && n.props.class === 'consent')
  await openCard(app.root, 'b1.json')
  await press(app.root, 'Run bench again')
  expect(textOf(consent()!)).toBe('runs bash')
  box()!.props.onChange({ target: { checked: true } }); await settle()
  expect(box()!.props.checked).toBe(true)
  await press(app.root, 'Workbench'); await press(app.root, 'Bench')
  expect(consent()).toBeUndefined()
  expect(box()).toBeUndefined()
  await press(app.root, 'Run bench again') // asked afresh: the box starts unticked
  expect(box()!.props.checked).toBe(false)
})

test('after a pick the load select names the loaded harness, and a second pick of it loads again', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  const sel = all(app.root).find(n => n.tag === 'select')!
  const target = { value: 'tuned' }
  sel.props.onChange({ target }); await settle()
  expect(textOf(all(sel).find(n => n.tag === 'option')!)).toBe('tuned')
  expect(target.value).toBe('')
  sel.props.onChange({ target: { value: 'tuned' } }); await settle()
  expect(app.calls.filter(c => c.url === '/api/harnesses/tuned')).toHaveLength(2)
})

test('the load select names the loaded harness; a fresh form shows "— load —"', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  const first = () => textOf(all(app.root).find(n => n.tag === 'select')!.children.find(n => n.tag === 'option')!)
  expect(first()).toBe('— load —')
  await app.load('tuned')
  expect(first()).toBe('tuned')
})

test('the Harness row says "unsaved changes" after an edit, not after a load', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'tuned' }], '/api/harnesses/tuned': harness({ name: 'tuned' }) })
  const state = () => all(app.root).find(n => n.tag === 'div' && n.props.class === 'form-state')
  await app.load('tuned')
  expect(textOf(state()!)).toBe('')
  await app.type('other-model', true)
  expect(textOf(state()!)).toBe('unsaved changes')
  expect(state()!.props['aria-live']).toBe('polite')
})

test('a value a knob cannot take is said, the box goes back to the kept value, and an accepted change clears the message', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'c' }], '/api/harnesses/c': harness({ backend: { kind: 'ollama', baseUrl: 'http://localhost:11434', model: 'm', temperature: 0.2 } }) })
  await app.load('c')
  const box = (label: string) => { const span = all(app.root).find(n => n.tag === 'label' && textOf(n) === label)!; return span.parent!.children[span.parent!.children.indexOf(span) + 1] }
  const put = async (label: string, target: Record<string, unknown>) => { box(label).props.onChange({ target }); await settle(); return target }
  const alert = () => all(app.root).find(n => n.props.role === 'alert' && textOf(n) !== '')
  let t = await put('temp', { value: 'hot' })
  expect(textOf(alert()!)).toBe('temp: "hot" is not a valid value; kept 0.2'); expect(t.value).toBe('0.2')
  t = await put('max_tokens', { value: '-5' })
  expect(textOf(alert()!)).toBe('max_tokens: "-5" is not a valid value; kept empty'); expect(t.value).toBe('')
  t = await put('max_tokens', { value: '', validity: { badInput: true } })   // unparseable text in a number box reads ''
  expect(alert()).toBeDefined()
  await put('max_tokens', { value: '' })
  expect(alert()).toBeUndefined()
})

test('a value an Advanced knob cannot take is said at the end of Advanced, a top knob\'s above it; a load or a preset clears the message', async () => {
  const app = await mount({ ...base, '/api/harnesses': [{ name: 'c' }], '/api/harnesses/c': harness({ backend: { kind: 'ollama', baseUrl: 'http://localhost:11434', model: 'm', temperature: 0.2 } }) })
  await app.load('c')
  const up = (n: N): N[] => n.parent ? [n.parent, ...up(n.parent)] : []
  const has = (n: N, c: string) => String(n.props.class ?? '').split(' ').includes(c)
  const box = (label: string) => { const l = all(app.root).find(n => n.tag === 'label' && textOf(n) === label)!; return l.parent!.children[l.parent!.children.indexOf(l) + 1] }
  /** A target that answers closest() as the box in the page would: by its real ancestors. */
  const put = async (label: string, value: string) => { const b = box(label); b.props.onChange({ target: { value, closest: (s: string) => up(b).find(p => has(p, s.slice(1))) ?? null } }); await settle() }
  const alerts = () => all(app.root).filter(n => n.props.role === 'alert' && textOf(n) !== '')
  const inAdv = (n: N) => up(n).some(p => has(p, 'adv'))
  await put('read_file max bytes', '-5')
  expect(alerts().map(textOf)).toEqual(['readMaxBytes: "-5" is not a valid value; kept empty'])
  expect(inAdv(alerts()[0])).toBe(true)
  await put('temp', 'hot')                 // still one message, at the top knob's own place
  expect(alerts().map(textOf)).toEqual(['temp: "hot" is not a valid value; kept 0.2'])
  expect(inAdv(alerts()[0])).toBe(false)
  await app.load('c')
  expect(alerts()).toEqual([])
  await put('read_file max bytes', '-5')
  expect(alerts()).toHaveLength(1)
  button(app.root, 'minimal')!.props.onClick(); await settle()
  expect(alerts()).toEqual([])
})

test('F1: mode options say what each mode is; a missing lhb-tasks.json says how; Open Workbench opens Advanced', async () => {
  const store: Record<string, string> = {}
  const savedLs = (globalThis as any).localStorage
  ;(globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } }
  try {
    const app = await mount({ ...base, '/api/harnesses': [{ name: 'bare' }], '/api/harnesses/bare': harness({ name: 'bare' }),
      '/api/evolve/check': () => new Response(JSON.stringify({ error: 'no lhb-tasks.json in /tmp/repo' }), { status: 400 }) })
    await app.load('bare')
    await openWindow(app)
    const opts = all(dialogOf(app.root)).filter(n => n.tag === 'option').map(textOf)
    expect(opts).toContain('hours · orientation'); expect(opts).toContain('night · a large gain only'); expect(opts).toContain('days · from +5 tasks')
    await pickMode(app.root, 'hours')
    const alert = all(dialogOf(app.root)).find(n => n.props.role === 'alert' && textOf(n).includes('no lhb-tasks.json'))!
    const kids = alert.children; const at = kids.findIndex(k => k.tag === 'br')
    expect(at).toBeGreaterThan(0); expect(textOf(kids[at + 1])).toContain('Commit an lhb-tasks.json') // its own line, not glued to the error
    expect(textOf(alert)).toContain('Commit an lhb-tasks.json to the repo first: README → Evolve shows its shape.')
    button(app.root, 'Open Workbench')!.props.onClick(); await settle()
    expect(all(app.root).some(n => n.props.placeholder === '/path/to/project')).toBe(true)
    expect(store['lhb.advanced']).toBe('1')
  } finally { (globalThis as any).localStorage = savedLs }
})

test('under uk, a model-list error reads in Ukrainian', async () => {
  lang.value = 'uk'
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': new Response('no', { status: 500 }) })
  const warn = all(app.root).find(n => hasClass(n, 'warn') && textOf(n).startsWith(uk['app.modelsError'].split('{')[0]))!
  expect(warn).toBeTruthy()
  expect(textOf(warn)).not.toContain('cannot list models')
  const code = all(warn).find(n => n.tag === 'code')!
  expect(textOf(code)).toBeTruthy()
  expect(textOf(warn)).toBe(uk['app.modelsError'].replace('{message}', textOf(code)))
})

test('an info error clears on the next good answer; a models-list error stays', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': anthropic, '/api/runs': [], '/api/models': [], '/api/model-info': new Response('{"error":"boom"}', { status: 500 }) }
  const app = await mount(answers)
  await app.load('k')
  await app.refresh()
  expect(textOf(app.root)).toContain('cannot read what the model takes')
  answers['/api/model-info'] = { takes: {} }
  await app.refresh()
  expect(textOf(app.root)).not.toContain('cannot read what the model takes')
  // a list error is not cleared by an info that answers
  answers['/api/models'] = new Response('no', { status: 500 })
  answers['/api/model-info'] = { takes: {} }
  await app.refresh()
  expect(textOf(app.root)).toContain('cannot list models')
  answers['/api/models'] = new Response('no', { status: 500 })
  await app.refresh()
  expect(textOf(app.root)).toContain('cannot list models')
})

test('the rail\'s ⇄ is named the same', async () => {
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; set onmessage(_: unknown) {} set onerror(_: unknown) {} addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    await railName()
  } finally { globalThis.EventSource = savedES }
})
async function railName() {
  const started = Date.UTC(2026, 0, 5, 12)
  const app = await mount({ '/api/harnesses': [], '/api/runs': [{ id: 'r1', harness: 'bare', started, task: 'first task', active: false }, { id: 'r2', harness: 'bare', started, task: 'second task', active: false }], '/api/models': [] })
  all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
  const card = all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes('second task'))!
  expect(all(card).find(n => n.tag === 'button' && textOf(n) === '⇄')!.props['aria-label']).toBe(`Compare bare ${new Date(started).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' })} with the open run`)
}

const cardOf = (app: { root: N }, text: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(text))!
async function twoRuns(over: object[], extra: Record<string, unknown> = {}) {
  return mount({ ...extra, '/api/harnesses': [], '/api/runs': over.map((o, i) => ({ id: `r${i + 1}`, harness: 'bare', started: Date.UTC(2026, 0, 5, 12), task: `task ${i + 1}`, active: false, ...o })), '/api/models': ['form-secret'] })
}
test('A and B are named by harness and role', async () => {
  const app = await twoRuns([{}])
  const names = all(cardOf(app, 'task 1')).filter(n => n.tag === 'button' && ['A', 'B'].includes(textOf(n))).map(n => n.props['aria-label'])
  const d = new Date(Date.UTC(2026, 0, 5, 12)).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' })
  expect(names).toEqual([`Mark bare ${d} run as A (before)`, `Mark bare ${d} run as B (after)`])
})
test('a run with no harness names its ⇄ by its task; in film mode that name masks a model', async () => {
  const savedES = globalThis.EventSource
  globalThis.EventSource = class { static CLOSED = 2; set onmessage(_: unknown) {} set onerror(_: unknown) {} addEventListener() {} close() {} } as unknown as typeof EventSource
  try {
    const app = await twoRuns([{ task: 'first task' }, { harness: '', task: 'ask form-secret' }], { '/api/model-info': { takes: {} } })
    await app.type('form-secret', true)
    all(app.root).find(n => n.tag === 'button' && /\bopen\b/.test(String(n.props.class)) && textOf(n).includes('first task'))!.props.onClick(); await settle()
    const swap = () => all(all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && /ask (form-secret|model)/.test(textOf(n)))!).find(n => n.tag === 'button' && textOf(n) === '⇄')!
    expect(swap().props['aria-label']).toBe('Compare ask form-secret with the open run')
    setFilm(true); await settle()
    expect(swap().props['aria-label']).toBe('Compare ask model with the open run')
  } finally { globalThis.EventSource = savedES }
})

// Final fix wave: focus that sat on a control the page removes goes where the next step is, never to the page.
test('⌘↵ lands focus on Edit next run, and Esc from there closes the finished run into Task', async () => {
  const answers: Record<string, unknown> = { '/api/harnesses': [], '/api/runs': [], '/api/models': ['m'], '/api/demo': { workdir: '/tmp/lhb-demo-x' } }
  const app = await mount(answers)
  const es = streamsOf()
  try {
    await press(app.root, 'Create demo project')
    const key = (n: N | undefined, e: object) => { for (; n; n = n.parent) [n.props.onKeydown].flat().filter(Boolean).forEach(f => f({ preventDefault() {}, ...e })) }
    focused = byId(app.root, 'task')!
    answers['/api/runs'] = { runId: 'r1' }
    key(byId(app.root, 'task'), { key: 'Enter', metaKey: true }); await settle()
    answers['/api/runs'] = []
    expect(byId(app.root, 'task')).toBeUndefined()
    const edit = button(app.root, 'Edit next run')!
    expect(focused).toBe(edit)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    key(edit, { key: 'Escape' }); await settle()
    expect(headOf(app.root)).toBeUndefined()
    expect(focused).toBe(byId(app.root, 'task'))
  } finally { es.restore() }
})

test('Edit next run moves focus into Task: the button it sat on is gone', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    focused = button(app.root, 'Edit next run')!
    await press(app.root, 'Edit next run')
    expect(focused).toBe(byId(app.root, 'task'))
  } finally { es.restore() }
})

test('Run\'s title carries ⌘↵; no hint span', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  try {
    expect(all(app.root).find(n => n.tag === 'button' && textOf(n) === 'Run')!.props.title).toBe(en['app.runKeys'])
    expect(all(app.root).some(n => n.tag === 'span' && textOf(n) === en['app.runKeys'])).toBe(false)
  } finally { es.restore() }
})

test('the bar shows the task\'s first line with text: leading blank lines are skipped', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
  const es = streamsOf()
  try {
    await typeInto(app.root, 'task', '\n  \nfix the slug\nthen test it')
    await openFirst(app)
    expect(textOf(all(barOf(app.root)!).find(n => hasClass(n, 'task-line'))!)).toBe('fix the slug')
  } finally { es.restore() }
})

// ---- The draft: the form, workdir and task survive a reload (J0) --------------------
const promptOf = (root: N) => all(root).find(n => n.props['aria-label'] === 'System prompt')!
const editPrompt = async (root: N, v: string) => { const b = promptOf(root); b.value = v; b.on.input?.forEach(f => f({ target: b })); await settle() }
const restoredOf = (root: N) => all(root).find(n => n.props.role === 'status' && textOf(n).includes(en['app.restored']))
const FRESH = { '/api/harnesses': [], '/api/runs': [], '/api/models': [] }
/** A draft as another build (or a hand) stored it: `config` stands for both the form and its base unless `base` is given. */
const stored = (config: object, over: object = {}) => new Map([[DRAFT_KEY, JSON.stringify({ v: 1, config, base: config, loaded: '', loadedFile: '', workdir: '/tmp/w', task: 't', ...over })]])
/** The page's beforeunload listener, called as a browser would: whether it stopped the leave. */
const leave = (app: { added: [string, unknown][] }) => {
  const e = { prevented: false, returnValue: undefined as unknown, preventDefault() { this.prevented = true } }
  for (const [type, fn] of app.added) if (type === 'beforeunload') (fn as (e: object) => void)(e)
  return e
}

test('a draft survives a reload: form, workdir and task come back with "Restored unsaved draft"', async () => {
  const first = await mount(FRESH)
  await editPrompt(first.root, 'MINE')
  await typeInto(first.root, 'workdir', '/tmp/mine')
  await typeInto(first.root, 'task', 'fix the slug')
  expect(restoredOf(first.root)).toBeUndefined()
  first.unmount()
  const second = await mount(FRESH, { storage: first.storage })
  expect(promptOf(second.root).value).toBe('MINE')
  expect(byId(second.root, 'workdir')!.value).toBe('/tmp/mine')
  expect(byId(second.root, 'task')!.value).toBe('fix the slug')
  expect(restoredOf(second.root)).toBeDefined()
  expect(second.calls.filter(c => c.url === '/api/models')).toHaveLength(1) // the mount's own ask; restoring adds none
})

test('Discard asks, then gives the fresh form and clears the draft', async () => {
  const first = await mount(FRESH)
  await editPrompt(first.root, 'MINE')
  await typeInto(first.root, 'workdir', '/tmp/mine')
  first.unmount()
  const app = await mount(FRESH, { storage: first.storage })
  let asked = 0, answer = false
  globalThis.confirm = (m?: string) => { asked++; expect(m).toBe(en['app.discard']); return answer }
  await press(app.root, 'Discard')
  expect(asked).toBe(1)
  expect(promptOf(app.root).value).toBe('MINE')
  expect(restoredOf(app.root)).toBeDefined()
  expect(app.storage.has(DRAFT_KEY)).toBe(true)
  answer = true
  await press(app.root, 'Discard')
  expect(asked).toBe(2)
  expect(promptOf(app.root).value).toBe(NEW_HARNESS.systemPrompt)
  expect(byId(app.root, 'workdir')!.value).toBe('')
  expect(byId(app.root, 'task')!.value).toBe(DEMO_TASK)
  expect(restoredOf(app.root)).toBeUndefined()
  expect(app.storage.has(DRAFT_KEY)).toBe(false)
})

test('a draft with a pasted key restores with an empty key box and no text holding it', async () => {
  const pasted = harness({ backend: { kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', temperature: 0.2, apiKeyEnv: 'sk-or-v1-pasted' } })
  const app = await mount(FRESH, { storage: stored(pasted, { config: { ...pasted, systemPrompt: 'MINE' } }) })
  expect(restoredOf(app.root)).toBeDefined()
  expect(promptOf(app.root).value).toBe('MINE')
  expect(byId(app.root, 'f-keyEnv')!.props.value).toBe('')
  expect(textOf(app.root)).not.toContain('sk-or')
  expect(all(app.root).some(n => String(n.value ?? '').includes('sk-or') || Object.values(n.props).some(v => typeof v === 'string' && v.includes('sk-or')))).toBe(false)
  expect(JSON.stringify(app.calls)).not.toContain('sk-or')
})

test('a draft with bashEnv "x" gives the fresh form, no notice, and is removed', async () => {
  const app = await mount(FRESH, { storage: stored({ ...harness({ systemPrompt: 'MINE' }), tools: { enabled: ['bash'], approveBash: false, bashEnv: 'x' } }) })
  expect(promptOf(app.root).value).toBe(NEW_HARNESS.systemPrompt)
  expect(byId(app.root, 'workdir')!.value).toBe('')
  expect(restoredOf(app.root)).toBeUndefined()
  expect(app.storage.has(DRAFT_KEY)).toBe(false)
})

test('a restored loaded that the server does not list is forgotten', async () => {
  for (const [loaded, kept] of [['gone', ''], ['Tuned', ''], ['tuned', 'tuned']]) {
    const app = await mount({ ...FRESH, '/api/harnesses': [{ name: 'tuned' }] }, { storage: stored(harness(), { loaded }) })
    expect(JSON.parse(app.storage.get(DRAFT_KEY)!).loaded, loaded).toBe(kept)
    app.unmount()
  }
})

test('an untouched form writes no draft', async () => {
  const app = await mount({ ...FRESH, '/api/models': ['qwen3:8b'] }) // the model the page picks by itself is no edit
  expect(all(app.root).find(n => n.props['aria-label'] === 'Model id')!.value).toBe('qwen3:8b')
  expect(app.storage.has(DRAFT_KEY)).toBe(false)
  await typeInto(app.root, 'workdir', '/tmp/w')
  expect(app.storage.has(DRAFT_KEY)).toBe(true)
  await typeInto(app.root, 'workdir', '') // back to untouched: nothing is kept
  expect(app.storage.has(DRAFT_KEY)).toBe(false)
})

test('beforeunload is stopped only while the form has unsaved edits; the same function is removed on unmount', async () => {
  const app = await mount({ ...FRESH, '/api/models': ['qwen3:8b'] })
  const on = app.added.filter(([type]) => type === 'beforeunload')
  expect(on).toHaveLength(1)
  expect(leave(app)).toMatchObject({ prevented: false, returnValue: undefined })
  await typeInto(app.root, 'workdir', '/tmp/w') // kept in the draft, but no edit of the form
  expect(leave(app).prevented).toBe(false)
  await editPrompt(app.root, 'MINE')
  expect(leave(app)).toMatchObject({ prevented: true, returnValue: '' })
  app.unmount()
  const off = app.removed.filter(([type]) => type === 'beforeunload')
  expect(off).toHaveLength(1)
  expect(off[0][1]).toBe(on[0][1])
})

test('an untouched loaded harness restores clean: leaving is not stopped, and no context, format or numCtx is added', async () => {
  const { context: _, ...bare } = harness({ name: 'bare' }) // an openai backend: no numCtx; no toolCalls.format
  const answers = { ...FRESH, '/api/harnesses': [{ name: 'bare' }], '/api/harnesses/bare': bare, '/api/preview': fakePreview }
  const first = await mount(answers)
  await first.load('bare')
  await typeInto(first.root, 'workdir', '/tmp/w') // the draft is written; the form is as loaded
  first.unmount()
  const app = await mount(answers, { storage: first.storage })
  expect(restoredOf(app.root)).toBeDefined()
  expect(leave(app).prevented).toBe(false)
  const sent = previews(app).map(c => c.body.config)
  expect(sent).toHaveLength(2) // the form, then its base
  for (const c of sent) {
    expect('context' in c).toBe(false)
    expect('format' in c.toolCalls).toBe(false)
    expect('numCtx' in c.backend).toBe(false)
  }
})

test('a restored task is shown on the bar with its bidi character as an escape', async () => {
  const app = await mount({ ...FRESH, '/api/runs': firstRun({ reason: 'final' }) }, { storage: stored(harness(), { task: 'fix \u202eit\nthen test' }) })
  const es = streamsOf()
  try {
    await openFirst(app)
    expect(textOf(all(barOf(app.root)!).find(n => hasClass(n, 'task-line'))!)).toBe('fix \\u202eit')
  } finally { es.restore() }
})

// The URL: the tab and the open run are kept in the query; a run id from it opens only once the server's list has it.
test('?tab=bench&run=r1 opens Bench; r1 opens only because it is listed', async () => {
  ;(globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
  let list = (_: unknown) => {}
  const es = streamsOf()
  try {
    const app = await mount({ '/api/harnesses': [], '/api/runs': () => new Promise(r => { list = r }), '/api/models': [], ...benchAnswers(harness({ name: 'bench-h' })) }, { search: '?tab=bench&run=r1' })
    expect(all(app.root).some(n => hasClass(n, 'layout') && hasClass(n, 'bench'))).toBe(true)
    expect(es.streams).toEqual([]) // the list has not come yet
    list([{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]); await settle()
    expect(es.streams.map(s => s.url)).toEqual(['/api/runs/r1/events'])
    expect(globalThis.location.search).toBe('?tab=bench&run=r1')
    await press(app.root, 'Workbench')
    expect(globalThis.location.search).toBe('?tab=workbench&run=r1')
    expect(textOf(headOf(app.root)!)).toContain('r1')
    all(headOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Close run')!.props.onClick(); await settle()
    expect(globalThis.location.search).toBe('?tab=workbench')
  } finally { es.restore() }
})

test('a malformed tab, run, bench, trace or base leaves the URL at load; other keys stay', async () => {
  await mount({ ...base, '/api/harnesses': [] }, { search: '?tab=admin&run=a/b&bench=../x.json&trace=x%20y&base=1--2&film=1' })
  expect(globalThis.location.search).toBe('?film=1')
})

test('an unlisted run id opens no EventSource holding it and leaves the URL', async () => {
  const ex = [{ id: '059867d3', harness: 'bare', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const es = streamsOf()
  try {
    const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/runs?example=1': ex, '/api/models': [] }, { search: '?run=r9&film=1' })
    expect(es.streams.filter(s => s.url.includes('r9'))).toEqual([])
    expect(globalThis.location.search).toBe('?film=1')
    // an example run is never written to the URL, nor is its close
    const writes = app.replaced.length
    await press(app.root, 'PASS')
    expect(es.streams.map(s => s.url)).toEqual(['/api/runs/059867d3/events?example=1'])
    all(headOf(app.root)!).find(n => n.tag === 'button' && n.props['aria-label'] === 'Close run')!.props.onClick(); await settle()
    expect(app.replaced).toHaveLength(writes)
  } finally { es.restore() }
})

test('an example opened over a run of the page takes that run out of the URL: a reload does not bring it back', async () => {
  const own = { id: 'r1', harness: 'bare', task: 't', started: 1, active: false, reason: 'final' }
  const ex = [{ id: '059867d3', harness: 'bare', task: 'demo task', started: 1, active: false, reason: 'final' }]
  const es = streamsOf()
  try {
    const app = await mount({ '/api/harnesses': [], '/api/runs': [own], '/api/runs?example=1': ex, '/api/models': [] }, { search: '?run=r1' })
    expect(es.streams.map(s => s.url)).toEqual(['/api/runs/r1/events'])
    await press(app.root, 'Example runs')
    expect(es.streams.at(-1)!.url).toBe('/api/runs/059867d3/events?example=1')
    expect(globalThis.location.search).toBe('')
  } finally { es.restore() }
})

const refused = async (takes: object, over: object = {}) => {
  const app = await mount({ '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': { ...anthropic, ...over }, '/api/runs': [], '/api/models': [], '/api/model-info': { takes, takesFrom: 'src' } })
  await app.load('k'); await app.refresh()
  return app
}
test('Abort is not on screen with nothing running', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  expect(button(app.root, 'Abort')).toBeUndefined()
  expect(button(app.root, 'Run')).toBeDefined()
})
test('with a run open, Run reads Run next', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun(), '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    expect(button(app.root, 'Run next')).toBeDefined()
    expect(button(app.root, 'Run')).toBeUndefined()
  } finally { es.restore() }
})
test('a comparison shows Stop comparing as words and one ×', async () => {
  const runs = [{ id: 'r1', task: 'first task', active: false }, { id: 'r2', task: 'second task', active: false }]
  const app = await mount({ '/api/harnesses': [], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  try {
    await openFirst(app)
    const card = all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes('second task'))!
    all(card).find(n => n.tag === 'button' && n.props.title === COMPARE_HINT)!.props.onClick(); await settle()
    const head = all(app.root).find(n => hasClass(n, 'run-head'))!
    expect(all(head).some(n => n.tag === 'button' && textOf(n) === 'Stop comparing')).toBe(true)
    expect(all(head).filter(n => n.tag === 'button' && textOf(n) === '×')).toHaveLength(1)
  } finally { es.restore() }
})
test('a model refusing tools offers Switch Tool calls to prompted; one press and the warning goes', async () => {
  const app = await refused({ tools: false })
  expect(textOf(app.root)).toContain('takes no tools')
  await press(app.root, 'Switch Tool calls to prompted')
  expect(textOf(app.root)).not.toContain('takes no tools')
  expect(button(app.root, 'Switch Tool calls to prompted')).toBeUndefined()
})
test('the same for a response schema', async () => {
  const app = await refused({ responseSchema: false }, { toolCalls: { ...anthropic.toolCalls, mode: 'prompted', format: 'json', enforceSchema: true } })
  expect(textOf(app.root)).toContain('takes no response schema')
  await press(app.root, 'Turn off enforce schema')
  expect(textOf(app.root)).not.toContain('takes no response schema')
})
test('a max_tokens refusal has no button', async () => {
  const app = await refused({}, { backend: { ...anthropic.backend, maxTokens: undefined } })
  expect(textOf(app.root)).toContain('max_tokens')
  const warn = all(app.root).find(n => hasClass(n, 'warn') && textOf(n).includes('max_tokens'))!
  expect(all(warn).some(n => n.tag === 'button')).toBe(false)
})
test('a preset after qwen3 reads "minimal: system prompt replaced; /no_think removed…", with the name once', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  await press(app.root, 'qwen3'); await press(app.root, 'minimal')
  const hint = textOf(all(app.root).find(n => hasClass(n, 'hint') && textOf(n).includes('system prompt replaced'))!)
  expect(hint).toContain(`minimal: ${'system prompt replaced'}; ${en['family.removed'].replace('{line}', '/no_think')}`)
  expect(hint.split('minimal').length).toBe(2)
})

test('Pick a model in Workbench lands on Workbench with the model field focused', async () => {
  const noModel = { ...llama, backend: { ...llama.backend, model: '' } }
  const app = await mount({ '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': noModel, '/api/runs': [], '/api/models': [], '/api/bench?': { files: [] } })
  await app.load('k')
  ;(globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
  await press(app.root, 'Bench')
  await press(app.root, 'New bench')
  await press(app.root, 'Pick a model in Workbench')
  expect(all(app.root).some(n => n.props.placeholder === '/path/to/project')).toBe(true)
  expect(focused?.props['aria-label']).toBe('Model id')
})

test('Pick a model in Workbench unfolds the form a run had folded, and focuses the model field', async () => {
  const noModel = { ...llama, backend: { ...llama.backend, model: '' } }
  for (const models of [[], ['m1', 'm2']]) {
    const app = await mount({ '/api/harnesses': [{ name: 'k' }], '/api/harnesses/k': noModel, '/api/runs': firstRun(), '/api/models': models, '/api/bench?': { files: [] } })
    const es = streamsOf()
    try {
      await app.load('k')
      ;(globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
      await openFirst(app)
      expect(hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')).toBe(true)
      if (models.length) { const b = all(app.root).find(n => n.props['aria-label'] === 'Model id')!; b.value = ''; b.on.change?.forEach(f => f({ target: b })); b.on.input?.forEach(f => f({ target: b })); await settle() } // the page picked the first one
      await press(app.root, 'Bench'); await press(app.root, 'New bench'); await press(app.root, 'Pick a model in Workbench')
      expect(hasClass(all(app.root).find(n => hasClass(n, 'layout'))!, 'folded')).toBe(false)
      expect(focused?.tag).toBe(models.length ? 'select' : 'input')
    } finally { es.restore(); apps.splice(0).forEach(a => a.unmount()); focused = null }
  }
})

const openRun1 = async () => {
  const runs = [{ id: 'r1', harness: 'bare', task: 'first task', started: 1, active: false }]
  const app = await mount({ '/api/harnesses': [{ name: 'bare' }], '/api/runs': runs, '/api/models': [] })
  const es = streamsOf()
  await openFirst(app)
  return { app, es, send: async (...e: object[]) => { e.forEach((x, i) => es.streams[0].onmessage!(ev(i, x))); await settle() } }
}

test('a finished run shows its answer and check under the head', async () => {
  const { app, es, send } = await openRun1()
  try {
    await send({ type: 'final_check', command: 'npm test', passed: true }, { type: 'done', reason: 'final', text: '\nAll done\nmore' })
    const o = all(app.root).find(n => hasClass(n, 'outcome'))!
    expect(textOf(o)).toBe(`${t('run.answer', { text: 'All done' })}${t('run.checkPassed', { cmd: 'npm test' })}`)
  } finally { es.restore() }
})

test("final's title says it is not a check", async () => {
  const { app, es, send } = await openRun1()
  try {
    await send({ type: 'done', reason: 'final' })
    expect(chipOf(headOf(app.root)!, 'final · unchecked').props.title).toBe(t('run.finalTitle'))
    expect(textOf(all(app.root).find(n => hasClass(n, 'outcome'))!)).toBe(t('run.noAnswer'))
  } finally { es.restore() }
})

test('the bar names history, the last request and its ceiling; over the ceiling it says by how much', async () => {
  const { app, es, send } = await openRun1()
  const bar = () => all(app.root).find(n => n.tag === 'small' && textOf(n).includes('tok'))!
  try {
    await send({ type: 'llm_request', payload: { model: 'm', options: { num_ctx: 1000 } } },
      { type: 'context_stats', estimatedTokens: 1200, exactTokens: 1100, droppedChars: 0, budgetTokens: 900, usage: { promptTokens: 1100, completionTokens: 30 } })
    const s = textOf(bar())
    for (const x of [t('ctx.exact', { n: 1100, est: 1200 }), t('ctx.last', { in: 1100, out: 30 }), t('ctx.budget', { n: 900 }), 'num_ctx 1000', t('ctx.over', { n: 100 })]) expect(s).toContain(x)
  } finally { es.restore() }
})

test('the bar is near at 90 %, over past 100 %', async () => {
  const { app, es, send } = await openRun1()
  const cls = () => String(all(app.root).find(n => hasClass(n, 'bar'))!.props.class)
  try {
    await send({ type: 'llm_request', payload: { model: 'm', options: { num_ctx: 1000 } } }, { type: 'context_stats', estimatedTokens: 899, droppedChars: 0 })
    expect(cls()).not.toMatch(/near|over/)
    await send({ type: 'context_stats', estimatedTokens: 900, droppedChars: 0 })
    expect(cls()).toMatch(/near/)
    await send({ type: 'context_stats', estimatedTokens: 1001, droppedChars: 0 })
    expect(cls()).toMatch(/over/)
  } finally { es.restore() }
})

test('Settings\' Film mode turns film on and off and keeps it in the URL', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] }, { search: '?tab=workbench' })
  const box = () => all(app.root).find(n => n.tag === 'input' && n.props.type === 'checkbox' && textOf(n.parent!).includes('Film mode'))!
  try {
    expect(textOf(box().parent!)).toContain('Film mode'); expect(textOf(app.root)).toContain(t('settings.filmNote'))
    box().props.onChange({ target: { checked: true } }); await settle()
    expect(globalThis.location.search).toBe('?tab=workbench&film=1'); expect(box().props.checked).toBe(true)
    box().props.onChange({ target: { checked: false } }); await settle()
    expect(globalThis.location.search).toBe('?tab=workbench'); expect(box().props.checked).toBe(false)
  } finally { setFilm(false) }
})

test('Settings\' Keyboard shortcuts: off by default with no listener; on, / goes to the filter and j/k open the next and previous run, never from a field', async () => {
  const store: Record<string, string> = {}, savedLs = (globalThis as any).localStorage
  ;(globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } }
  const es = streamsOf()
  try {
    const run = (id: string) => ({ id, harness: 'hh', task: `task ${id}`, workdir: '', started: 1, active: false, reason: 'final' })
    const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [run('r1'), run('r2'), run('r3')] })
    const box = () => all(app.root).find(n => n.tag === 'input' && n.props.type === 'checkbox' && textOf(n.parent!).includes('Keyboard shortcuts'))!
    const filter = () => all(app.root).find(n => n.props['aria-label'] === 'Filter runs')!
    const open = () => new URLSearchParams(globalThis.location.search).get('run')
    const press = async (e: object) => { const ev = keydown(app, { target: {}, ...e }); await settle(); return ev.prevented }
    expect([box().props.checked, filter().props['aria-keyshortcuts'], textOf(app.root).includes(t('settings.keysNote'))]).toEqual([false, undefined, true])
    expect(await press({ key: 'j', code: 'KeyJ' })).toBe(false)
    expect(open()).toBeNull()
    box().props.onChange({ target: { checked: true } }); await settle()
    expect([store['lhb.keys'], filter().props['aria-keyshortcuts']]).toEqual(['1', '/'])
    expect(await press({ key: '/', code: 'Slash' })).toBe(true)
    expect(focused).toBe(filter())
    // nothing open: j opens the first; then down and back up the list. A Cyrillic layout's j key is still j
    for (const [e, id] of [[{ key: 'j', code: 'KeyJ' }, 'r1'], [{ key: '\u043e', code: 'KeyJ' }, 'r2'], [{ key: 'j', code: 'KeyJ' }, 'r3'], [{ key: 'k', code: 'KeyK' }, 'r2']] as const) {
      expect(await press(e)).toBe(true); expect(open()).toBe(id)
    }
    // past the end, from a field, a dialog or with a modifier: nothing, and the key is left alone
    await press({ key: 'j', code: 'KeyJ' }); await press({ key: 'j', code: 'KeyJ' })
    expect(open()).toBe('r3')
    const inField = { closest: (sel: string) => sel.includes('input') ? {} : null }
    expect([await press({ key: 'k', target: inField }), await press({ key: 'k', code: 'KeyK', metaKey: true }), await press({ key: '/', code: 'Slash', ctrlKey: true })]).toEqual([false, false, false])
    expect(open()).toBe('r3')
    // off again: the listener goes, and so does the hint on the filter
    box().props.onChange({ target: { checked: false } }); await settle()
    expect([store['lhb.keys'], await press({ key: 'k', code: 'KeyK' }), open(), filter().props['aria-keyshortcuts']]).toEqual(['0', false, 'r3', undefined])
  } finally { (globalThis as any).localStorage = savedLs; es.restore() }
})

test('turning film on with a bench open leaves no bench= and no base= in the URL', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] }, { search: '?bench=b1.json&base=1&trace=aabbccdd' })
  try {
    all(app.root).find(n => n.tag === 'input' && n.props.type === 'checkbox' && textOf(n.parent!).includes('Film mode'))!.props.onChange({ target: { checked: true } }); await settle()
    expect(globalThis.location.search).toBe('?trace=aabbccdd&film=1')
  } finally { setFilm(false) }
})

test('Edit next run shows the preview with the open run', async () => {
  const app = await mount({ ...PV, '/api/runs': firstRun({ reason: 'final' }), '/api/preview': fakePreview })
  const es = streamsOf()
  try {
    await openFirst(app)
    expect(block(app.root)).toBeUndefined()
    await press(app.root, 'Edit next run')
    expect(block(app.root)).toBeDefined()
    expect(headOf(app.root)).toBeDefined()
    const order = all(app.root); expect(order.indexOf(block(app.root)!)).toBeLessThan(order.indexOf(headOf(app.root)!))
  } finally { es.restore() }
})

test('Compare groups hides the preview with the composer', async () => {
  const runs = [{ id: 'r2', task: 'second task', active: false }, { id: 'r3', task: 'third task', active: false }]
  const app = await mount({ ...PV, '/api/runs': runs, '/api/preview': fakePreview })
  const es = streamsOf()
  try {
    expect(block(app.root)).toBeDefined()
    const card = (task: string) => all(app.root).find(n => n.tag === 'div' && /\bcard\b/.test(String(n.props.class)) && textOf(n).includes(task))!
    for (const [task, g] of [['second task', 'A'], ['third task', 'B']] as const) { all(card(task)).find(n => n.tag === 'button' && textOf(n) === g)!.props.onClick({ stopPropagation() {} }); await settle() }
    button(app.root, 'Compare groups')!.props.onClick(); await settle()
    expect(byId(app.root, 'task')).toBeUndefined()
    expect(block(app.root)).toBeUndefined()
  } finally { es.restore() }
})

test('the preview is headed and summarised; its JSON is folded', async () => {
  const app = await mount({ ...PV, '/api/preview': fakePreview })
  const b = block(app.root)!
  expect(textOf(b.children.find(n => n.tag === 'h2')!)).toBe('Request preview')
  const own = b.children.find(n => n.props.class === 'preview-own')!
  expect(textOf(all(own).find(n => n.tag === 'div' && n.props.class === 'hint')!)).toBe(`${tn('count.tools', 5)} · ${tn('count.messages', 2)}`)
  const d = all(b).find(n => n.tag === 'details')!
  expect(textOf(all(d).find(n => n.tag === 'summary')!)).toBe('JSON')
  expect(all(d).some(n => n.tag === 'pre')).toBe(true)
})

test('pick a model is said once, in the Run row', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [], '/api/preview': fakePreview })
  expect(textOf(app.root).split(en['app.pickModel']).length - 1).toBe(1)
})

test('the active tab is aria-current page; landmarks exist', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  const tabs = all(app.root).find(n => n.tag === 'nav')!
  expect(tabs.props['aria-label']).toBe('Tabs')
  const cur = () => all(tabs).filter(n => n.props['aria-current'] === 'page').map(textOf)
  expect(cur()).toEqual(['Workbench'])
  tabButton(app.root).props.onClick(); await settle()
  expect(cur().map(s => s.replace(/running$/, ''))).toEqual(['Evolve'])
  workbench(app.root).props.onClick(); await settle()
  const lm = (tag: string, label?: string) => all(app.root).filter(n => n.tag === tag && (!label || n.props['aria-label'] === label))
  expect(lm('section', 'Harness')).toHaveLength(1)
  expect(lm('main')).toHaveLength(1)
  expect(lm('aside', 'Runs')[0].props.id).toBe('runs')
})

test('every skip link\'s target id is in the tree, with a run open and with none', async () => {
  const es = streamsOf()
  try {
    const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] })
    const skips = () => all(app.root).filter(n => n.tag === 'a' && hasClass(n, 'skip'))
    const resolves = () => skips().every(a => all(app.root).some(n => n.props.id === String(a.props.href).slice(1)))
    expect(skips().map(textOf)).toEqual(['Skip to content', 'Skip to task', 'Skip to runs'])
    expect(skips().map(a => a.props.href)).toEqual(['#content', '#task', '#runs']); expect(resolves()).toBe(true)
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    expect(skips().map(a => a.props.href)).toEqual(['#content', '#edit-next', '#runs']); expect(resolves()).toBe(true)
    all(app.root).find(n => n.props.class === 'fold')!.props.onClick(); await settle()
    expect(resolves()).toBe(true)
  } finally { es.restore() }
})

test('one "Skip to content" leads each of the four tabs and its target exists', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [], '/api/bench?': { files: [] } });
  (globalThis as { document?: unknown }).document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '' }
  for (const tab of ['Workbench', 'Bench', 'Evolve', 'Proxy']) {
    await press(app.root, tab)
    const first = all(app.root).find(n => n.tag === 'a' && hasClass(n, 'skip'))!
    expect(textOf(first)).toBe('Skip to content'); expect(first.props.href).toBe('#content')
    expect(all(app.root).filter(n => n.props.id === 'content')).toHaveLength(1)
  }
})

test('a field the hint foot would cover scrolls up above it once the hint shows; one in clear view does not move', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  const cfg = all(app.root).find(n => hasClass(n, 'cfg'))!
  const col = { scrollTop: 100 }, foot = all(cfg).find(n => hasClass(n, 'field-hint'))! as N & Record<string, unknown>
  foot.closest = (s: string) => (s === '.col' ? col : null)
  foot.getBoundingClientRect = () => ({ top: 700 })
  const field = (bottom: number, title = 'its hint', keyboard = true) => ({ title, getBoundingClientRect: () => ({ bottom }), matches: (s: string) => s === ':focus-visible' && keyboard })
  cfg.props.onFocusin({ target: field(730) }); await settle()
  expect(col.scrollTop).toBe(100 + 730 + 8 - 700)
  cfg.props.onFocusin({ target: field(600) }); await settle()
  expect(col.scrollTop).toBe(138)
  cfg.props.onFocusin({ target: field(790, '') }); await settle() // no hint, no foot over it
  expect(col.scrollTop).toBe(138)
  cfg.props.onFocusin({ target: field(790, 'its hint', false) }); await settle() // a click: moved before mouseup, it would lose the click
  expect(col.scrollTop).toBe(138)
})

test('focus on a field shows its hint in the sticky foot; focusout clears it', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  const cfg = all(app.root).find(n => hasClass(n, 'cfg'))!
  const foot = () => all(cfg).find(n => hasClass(n, 'field-hint'))!
  expect(textOf(foot())).toBe('')
  cfg.props.onFocusin({ target: { title: 'the hint' } }); await settle()
  expect(textOf(foot())).toBe('the hint')
  cfg.props.onFocusout(); await settle()
  expect(textOf(foot())).toBe('')
})

test('the Evolve h2 holds the tab name only', async () => {
  const app = await mount({ ...base, '/api/harnesses': [] })
  await openWindow(app)
  expect(all(app.root).filter(n => n.tag === 'h2' && hasClass(n, 'head')).map(textOf)).toEqual(['Evolve'])
})

// ---- Layout: an open run read, not composed (App F3), the rail card (F9), the preset receipt (F6) --------------------
test('reading a run: Edit next run, the next task and Run next are one row before the run head; what Run needs is its title until composing', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': firstRun({ reason: 'final' }), '/api/models': [] }, { storage: stored(NEW_HARNESS, { task: 'next task' }) })
  const es = streamsOf()
  try {
    expect(restoredOf(app.root)).toBeDefined()
    await openFirst(app)
    es.streams[0].onmessage!(ev(0, { type: 'done', reason: 'final' })); await settle()
    const row = all(app.root).find(n => hasClass(n, 'run-row'))!
    expect(barOf(app.root)).toBe(row)
    const kids = row.children.filter(n => n.tag !== '#comment' && n.tag !== '#text')
    expect(kids.slice(0, 3).map(n => n.tag === 'button' ? textOf(n) : n.props.class)).toEqual(['Edit next run', 'task-line', 'Run next'])
    expect(textOf(row)).not.toContain('Run needs')
    expect(button(app.root, 'Run next')!.props.title).toBe('Run needs: ' + en['app.pickModel'])
    const stage = all(app.root).find(n => n.tag === 'main')!, order = all(stage)
    expect(order.indexOf(row)).toBeLessThan(order.indexOf(headOf(app.root)!))
    expect(restoredOf(app.root)).toBeUndefined() // a notice about the form waits for the composer
    await press(app.root, 'Edit next run')
    expect(restoredOf(app.root)).toBeDefined()
    expect(textOf(all(app.root).find(n => hasClass(n, 'run-row'))!)).toContain('Run needs: ' + en['app.pickModel'])
  } finally { es.restore() }
})

test('a rail card leaves its task line room for the buttons it has: A and B on a main run, ⇄ once another run is open', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/models': [], '/api/runs': [
    { id: 'r1', harness: 'hh', task: 'first task', workdir: '', started: 2, active: false, reason: 'final' },
    { id: 'm1', harness: 'oc', task: 't', workdir: '', started: 1, active: false, session: 'aaaa1111-0000', agent: 'main' },
    { id: 's1', harness: 'oc', task: 't', workdir: '', started: 0, active: false, session: 'aaaa1111-0000', agent: 'a1', parent: 'main', agentType: 'Explore' }] })
  const es = streamsOf()
  try {
    const acts = () => all(app.root).filter(n => n.tag === 'div' && hasClass(n, 'card')).map(n => n.props.style['--acts'])
    expect(acts()).toEqual([2, 2, 0])
    await openFirst(app)
    expect(acts()).toEqual([2, 3, 1])
  } finally { es.restore() }
})

test('a preset\'s receipt and Undo sit under the preset buttons, above the prompt; a family\'s stay under the family buttons', async () => {
  const app = await mount({ '/api/harnesses': [], '/api/runs': [], '/api/models': [] })
  const order = () => all(all(app.root).find(n => hasClass(n, 'cfg'))!)
  const receipt = () => order().find(n => n.tag === 'div' && n.props.class === 'hint' && all(n).some(c => c.tag === 'button' && textOf(c) === 'Undo'))!
  const familyRow = () => order().find(n => n.tag === 'div' && textOf(n).startsWith('Model family'))!
  await press(app.root, 'strict-json')
  expect(textOf(receipt())).toContain('strict-json: system prompt replaced')
  expect(order().indexOf(receipt())).toBeLessThan(order().indexOf(promptOf(app.root)))
  await press(app.root, 'qwen3')
  expect(textOf(receipt())).toContain('qwen3: ')
  expect(order().indexOf(receipt())).toBeGreaterThan(order().indexOf(familyRow()))
})
