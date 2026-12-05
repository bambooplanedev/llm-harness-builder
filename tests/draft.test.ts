import { test, expect } from 'vitest'
import { readDraft, writeDraft, clearDraft, DRAFT_KEY, type Draft } from '../web/src/draft'
import { NEW_HARNESS } from '../web/src/advanced'
import type { HarnessConfig } from '../src/core/config'
import { harness } from './helpers.js'

/** A sessionStorage over a Map, holding `raw` under the draft's key when given. */
const store = (raw?: string) => {
  const m = new Map<string, string>(raw === undefined ? [] : [[DRAFT_KEY, raw]])
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
}
const draft = (over: Partial<Draft> = {}): Draft => ({ v: 1, config: harness(), base: harness(), loaded: '', loadedFile: '', workdir: '/tmp/w', task: 'do it', ...over })
const backend = (b: object) => harness({ backend: { ...harness().backend, ...b } })
/** Every secret a form could be holding, each where the validator refuses it. */
const leaky = () => harness({
  backend: { ...harness().backend, baseUrl: 'https://someone:pw-secret@api.example.com/v1', apiKeyEnv: 'sk-or-v1-pasted' },
  mcpServers: { gh: { command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: 'ghp_secret' }, headers: { Authorization: 'Bearer abc' } } as never },
  hooks: { userPrompt: { command: '/bin/hook', args: ['a'], env: { T: 'hook-secret' } } as never },
})
const SECRETS = ['sk-or-v1-pasted', 'pw-secret', 'someone', 'ghp_secret', 'Bearer', 'hook-secret']

test('writeDraft drops a non-*_API_KEY apiKeyEnv, in config and base', () => {
  const s = store()
  writeDraft(draft({ config: backend({ apiKeyEnv: 'sk-or-v1-pasted' }), base: backend({ apiKeyEnv: 'GITHUB_TOKEN' }) }), s)
  const kept = JSON.parse(s.m.get(DRAFT_KEY)!)
  expect('apiKeyEnv' in kept.config.backend).toBe(false)
  expect('apiKeyEnv' in kept.base.backend).toBe(false)
  writeDraft(draft({ config: backend({ apiKeyEnv: 'OPENROUTER_API_KEY' }) }), s)
  expect(JSON.parse(s.m.get(DRAFT_KEY)!).config.backend.apiKeyEnv).toBe('OPENROUTER_API_KEY') // a name is no secret
})

test('writeDraft drops mcpServers env and headers and keeps command', () => {
  const s = store()
  writeDraft(draft({ config: leaky(), base: leaky() }), s)
  const raw = s.m.get(DRAFT_KEY)!
  expect(raw).not.toContain('ghp_secret')
  expect(raw).not.toContain('Bearer')
  expect(raw).toContain('"command":"npx"')
  expect(JSON.parse(raw).base.mcpServers).toEqual({ gh: { command: 'npx', args: ['-y', 'gh-mcp'] } })
})

test('writeDraft drops hooks.userPrompt keys outside command and args, and URL credentials', () => {
  const s = store()
  writeDraft(draft({ config: leaky(), base: leaky() }), s)
  const raw = s.m.get(DRAFT_KEY)!, kept = JSON.parse(raw)
  for (const c of [kept.config, kept.base]) {
    expect(c.hooks.userPrompt).toEqual({ command: '/bin/hook', args: ['a'] })
    expect(c.backend.baseUrl).toBe('https://api.example.com/v1')
  }
  for (const secret of SECRETS) expect(raw).not.toContain(secret)
})

test('readDraft strips each of these when another build stored them', () => {
  const d = readDraft(store(JSON.stringify(draft({ config: leaky(), base: leaky() }))))!
  const text = JSON.stringify(d)
  for (const secret of SECRETS) expect(text).not.toContain(secret)
  expect(d.config.mcpServers).toEqual({ gh: { command: 'npx', args: ['-y', 'gh-mcp'] } })
  expect(d.base.hooks).toEqual({ userPrompt: { command: '/bin/hook', args: ['a'] } })
})

test('writeDraft drops an MCP entry or hook that is not an object', () => {
  const s = store()
  const c = harness({ mcpServers: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_pasted', gh: ['--token', 'ghp_arr'], ok: { command: 'npx' } } as never, hooks: { userPrompt: 'hook-pasted' } as never })
  writeDraft(draft({ config: c, base: c }), s)
  const raw = s.m.get(DRAFT_KEY)!
  for (const secret of ['ghp_pasted', 'ghp_arr', 'hook-pasted']) expect(raw).not.toContain(secret)
  expect(JSON.parse(raw).config.mcpServers).toEqual({ ok: { command: 'npx' } })
  expect(readDraft(store(JSON.stringify(draft({ config: c, base: c }))))!.config.mcpServers).toEqual({ ok: { command: 'npx' } })
})

test('writeDraft drops credentials from a baseUrl that is not an http(s) URL', () => {
  for (const baseUrl of ['someone:pw-secret@api.example.com/v1', 'https://someone:pw-secret@', 'http://someone:pw-secret@api.example.com:80x/v1']) {
    const s = store(), c = backend({ baseUrl })
    writeDraft(draft({ config: c, base: c }), s)
    expect(s.m.get(DRAFT_KEY), baseUrl).not.toContain('pw-secret')
  }
})

test('readDraft returns null and removes the item for: bad JSON, v 2, string config, tools.enabled not an array, bashEnv "HOME", name 5, systemPrompt 5, loaded "../x", loaded "a\\u202eb"', () => {
  const ok = draft({ loaded: 'tuned.v1' })
  expect(readDraft(store(JSON.stringify(ok)))).not.toBeNull() // each case below differs from this one in one place
  const cases: [string, unknown][] = [
    ['v 2', { ...ok, v: 2 }],
    ['string config', { ...ok, config: 'x' }],
    ['tools.enabled not an array', { ...ok, base: { ...ok.base, tools: { enabled: 'bash', approveBash: false } } }],
    ['bashEnv "HOME"', { ...ok, config: { ...ok.config, tools: { ...ok.config.tools, bashEnv: 'HOME' } } }],
    ['name 5', { ...ok, config: { ...ok.config, name: 5 } }],
    ['systemPrompt 5', { ...ok, base: { ...ok.base, systemPrompt: 5 } }],
    ['loaded "../x"', { ...ok, loaded: '../x' }],
    ['loaded "a\\u202eb"', { ...ok, loaded: 'a\u202eb' }],
  ]
  for (const [why, raw] of [['bad JSON', '{'], ...cases.map(([w, d]) => [w, JSON.stringify(d)])] as [string, string][]) {
    const s = store(raw)
    expect(readDraft(s), why).toBeNull()
    expect(s.m.has(DRAFT_KEY), why).toBe(false)
  }
})

test('readDraft returns null for a field, section or leaf of the wrong type', () => {
  const ok = draft()
  const cases: [string, unknown][] = [
    ['workdir 5', { ...ok, workdir: 5 }], ['task null', { ...ok, task: null }], ['loadedFile 5', { ...ok, loadedFile: 5 }],
    ['loaded 5', { ...ok, loaded: 5 }], ['loaded of 65', { ...ok, loaded: 'a'.repeat(65) }], ['config an array', { ...ok, config: [] }],
    ['loop an array', { ...ok, config: { ...ok.config, loop: [] } }],
    ['temperature "hot"', { ...ok, config: { ...ok.config, backend: { ...ok.config.backend, temperature: 'hot' } } }],
    ['approveBash "yes"', { ...ok, base: { ...ok.base, tools: { ...ok.base.tools, approveBash: 'yes' } } }],
    ['context.maxToolOutputChars "x"', { ...ok, config: { ...ok.config, context: { maxToolOutputChars: 'x' } } }],
    ['bashEnv [5]', { ...ok, config: { ...ok.config, tools: { ...ok.config.tools, bashEnv: [5] } } }],
    ['mcpServers an array', { ...ok, config: { ...ok.config, mcpServers: [] } }], ['hooks "x"', { ...ok, base: { ...ok.base, hooks: 'x' } }],
  ]
  for (const [why, d] of cases) {
    const s = store(JSON.stringify(d))
    expect(readDraft(s), why).toBeNull()
    expect(s.m.has(DRAFT_KEY), why).toBe(false)
  }
})

test('a cleared number box holds \'\', and the draft keeps it', () => {
  const c = harness({ backend: { ...harness().backend, numCtx: '' as never }, loop: { maxTurns: '' as never } })
  const d = readDraft(store(JSON.stringify(draft({ config: c }))))!
  expect(d.config.backend.numCtx).toBe('')
  expect(d.config.loop.maxTurns).toBe('')
})

test('a backend with an own __proto__ holding apiKeyEnv restores with no apiKeyEnv', () => {
  const raw = JSON.stringify(draft()).replaceAll('"backend":{', '"backend":{"__proto__":{"apiKeyEnv":"sk-or-v1-pasted"},')
  const d = readDraft(store(raw))!
  expect(d.config.backend.apiKeyEnv).toBeUndefined()
  expect(d.base.backend.apiKeyEnv).toBeUndefined()
  expect(JSON.stringify(d)).not.toContain('sk-or') // the key is not kept under the own __proto__ either
  const s = store()
  writeDraft(JSON.parse(raw), s) // a form holding such a key, written
  expect(s.m.get(DRAFT_KEY)).not.toContain('sk-or')
})

test('readDraft fills a missing section from NEW_HARNESS', () => {
  const { loop: _, ...noLoop } = harness()
  const d = readDraft(store(JSON.stringify(draft({ config: noLoop as HarnessConfig }))))!
  expect(d.config.loop).toEqual(NEW_HARNESS.loop)
  d.config.loop.maxTurns = 99
  expect(NEW_HARNESS.loop.maxTurns).not.toBe(99) // a copy
})

test('readDraft keeps a present section as stored: a bare draft comes back with no context, no format and no numCtx', () => {
  const { context: _, ...bare } = harness() // an openai backend has no numCtx; the form never adds a format
  const d = readDraft(store(JSON.stringify(draft({ config: bare as HarnessConfig, base: bare as HarnessConfig }))))!
  for (const c of [d.config, d.base]) {
    expect('context' in c).toBe(false)
    expect('format' in c.toolCalls).toBe(false)
    expect('numCtx' in c.backend).toBe(false)
    expect(c).toEqual(bare)
  }
})

test('writeDraft does not change the object it is given', () => {
  const d = draft({ config: leaky(), base: leaky() }), before = structuredClone(d)
  writeDraft(d, store())
  expect(d).toEqual(before)
})

test('a setItem that throws leaves no draft', () => {
  const s = store(), set = s.setItem
  let n = 0
  s.setItem = (k, v) => { if (++n === 2) throw new Error('QuotaExceededError'); set(k, v) }
  writeDraft(draft({ task: 'first' }), s)
  expect(readDraft(s)?.task).toBe('first')
  writeDraft(draft({ task: 'second' }), s)
  expect(readDraft(s)).toBeNull() // not the first one back
})

test('a storage that throws on every call is silent', () => {
  const boom = () => { throw new Error('SecurityError') }
  const s = { getItem: boom, setItem: boom, removeItem: boom }
  expect(() => writeDraft(draft(), s)).not.toThrow()
  expect(readDraft(s)).toBeNull()
  expect(() => clearDraft(s)).not.toThrow()
})

test('the default sessionStorage is looked up inside the try: a page that may not touch it is silent', () => {
  expect(readDraft()).toBeNull() // node has none
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => { throw new Error('SecurityError') } })
  try {
    expect(() => writeDraft(draft())).not.toThrow()
    expect(readDraft()).toBeNull()
    expect(() => clearDraft()).not.toThrow()
  } finally { delete (globalThis as { sessionStorage?: unknown }).sessionStorage }
})

test('readDraft writes back what it stripped: the stored string no longer holds the key, or the item is gone', () => {
  const raw = JSON.stringify(draft({ config: leaky(), base: leaky() }))
  const s = store(raw)
  expect(readDraft(s)!.workdir).toBe('/tmp/w')
  for (const secret of SECRETS) expect(s.m.get(DRAFT_KEY)).not.toContain(secret)
  expect(readDraft(s)!.config.mcpServers).toEqual({ gh: { command: 'npx', args: ['-y', 'gh-mcp'] } }) // the rewrite reads back
  const full = store(raw)
  full.setItem = () => { throw new Error('QuotaExceededError') }
  readDraft(full)
  expect(full.m.has(DRAFT_KEY)).toBe(false)
})

test('a form that loses a secret on its way into the draft is stored stripped, with no loadedFile; a clean one keeps its loadedFile', () => {
  const s = store(), file = 'ab'.repeat(32), kept = () => JSON.parse(s.m.get(DRAFT_KEY)!)
  const env = harness({ mcpServers: { gh: { command: 'npx', env: { GITHUB_TOKEN: 'ghp_secret' } } } as never })
  writeDraft(draft({ config: env, loadedFile: file }), s)
  expect(kept()).toMatchObject({ stripped: true, loadedFile: '' })
  writeDraft(draft({ loadedFile: file }), s)
  expect(kept()).toMatchObject({ stripped: false, loadedFile: file })
  writeDraft(draft({ loadedFile: file, stripped: true }), s) // a form restored from a stripped draft stays so
  expect(kept()).toMatchObject({ stripped: true, loadedFile: '' })
  // read: absent is false; one that still holds a secret is read stripped; any other value is not this page's
  expect(readDraft(store(JSON.stringify(draft({ loadedFile: file }))))).toMatchObject({ stripped: false, loadedFile: file })
  expect(readDraft(store(JSON.stringify(draft({ config: env, loadedFile: file }))))).toMatchObject({ stripped: true, loadedFile: '' })
  expect(readDraft(store(JSON.stringify({ ...draft(), stripped: 'yes' })))).toBeNull()
})
