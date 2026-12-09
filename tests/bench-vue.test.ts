import { test, expect, afterEach, vi } from 'vitest'
import { createRenderer, createSSRApp, nextTick, reactive, h, ref, KeepAlive, type App as VueApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import Diff from '../web/src/Diff.vue'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import Bench from '../web/src/Bench.vue'
import { setFilm, film } from '../web/src/film'
import { harness } from './helpers.js'
import type { HarnessEvent } from '../src/core/events'
import { t, tn, lang, type Key } from '../web/src/i18n'
import { uk } from '../web/src/uk'
import { FIELD_LABEL } from '../src/core/evolve-labels'
import { taskLabel, autoApproves, wilson } from '../src/core/bench'
import { dur } from '../web/src/benchInfo'
import { KIND_LABEL } from '../web/src/runInfo'
import { readFileSync } from 'node:fs'

// Runs in the `dom` project (vitest.config.ts). The renderer is the DOM-less one of app-vue.test.ts.
type N = { tag: string; text: string; props: Record<string, any>; on: Record<string, ((e: object) => void)[]>; children: N[]; options: N[]; parent?: N; checked?: boolean; value?: unknown
  addEventListener(type: string, fn: (e: object) => void): void; removeEventListener(): void; getRootNode(): object; scrollHeight: number; scrollTop: number; clientHeight: number; calls: string[]; focus(): void; scrollIntoView(arg?: unknown): void
  readonly firstElementChild: N | null }
const node = (tag: string, text = ''): N => ({ tag, text, props: {}, on: {}, children: [], options: [],
  addEventListener(type, fn) { (this.on[type] ??= []).push(fn) }, removeEventListener() {}, getRootNode: () => ({}), scrollHeight: 0, scrollTop: 0, clientHeight: 0, calls: [],
  get firstElementChild() { return this.children.find(c => !c.tag.startsWith('#')) ?? null },
  focus() { this.calls.push('focus'); (g.document as { activeElement?: N }).activeElement = this }, scrollIntoView() { this.calls.push('scrollIntoView') } })
const all = (n: N): N[] => [n, ...n.children.flatMap(all)]
const textOf = (n: N): string => n.tag === '#comment' ? '' : n.text + n.children.map(textOf).join('')
const saved = globalThis.fetch, savedConfirm = globalThis.confirm, savedES = globalThis.EventSource, g = globalThis as { document?: unknown; location?: unknown; history?: unknown }
const { createApp } = createRenderer<N, N>({
  createElement: tag => node(tag), createText: t => node('#text', t), createComment: t => node('#comment', t),
  setText: (n, t) => { n.text = t }, setElementText: (n, t) => { n.children = [node('#text', t)] },
  insert: (c, p, anchor) => { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = p; const i = anchor ? p.children.indexOf(anchor) : -1; i < 0 ? p.children.push(c) : p.children.splice(i, 0, c) },
  remove: c => { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = undefined },
  parentNode: n => n.parent ?? null, nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  patchProp: (n, k, _, v) => { n.props[k] = v },
})

const apps: VueApp[] = []
afterEach(() => { apps.splice(0).forEach(a => a.unmount()); globalThis.fetch = saved; globalThis.confirm = savedConfirm; globalThis.EventSource = savedES; delete g.document; delete g.location; delete g.history; setFilm(false) })
const settle = async () => { for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, 0)); await nextTick() } }

const config = harness({ backend: { kind: 'openai', baseUrl: 'http://10.1.2.3:8080/v1', model: 'secret-model', temperature: 0 } })
const result = { version: 1, date: '2026-09-13T10:00:00.000Z', task: 't', n: 1, timeoutS: 60, complete: true, harnesses: [{ name: 'tuned', config, pass: 1, reasons: { final: 1 },
  median: { turns: 2, toolCalls: 1, ms: 100 }, runs: [{ round: 1, verdict: 'PASS', reason: 'final', turns: 2, toolCalls: 1, parseErrors: 0, ms: 100, workdir: '/tmp/wd', trace: 'aabbccdd' }] }] }
const files = [{ file: 'b1.json', date: result.date, model: ['secret-model'], complete: true, task: 't', rows: [{ name: 'tuned', pass: 1, runs: 1 }] }]
// What the server would say: the text the yes is given to. The page shows it as it is.
const TEXT = '"tuned":\n  model "secret-model", "openai" at "http://10.1.2.3:8080/v1"\n  no key\ntask "slug", 1 harnesses × 1 runs = 1 runs'

/** Mounts Bench against a fetch that answers by URL; a POST answer is a function of the body. */
type Opts = { result?: unknown; own?: unknown; active?: unknown; files?: typeof files; events?: Record<string, HarnessEvent[]>; example?: boolean; props?: Record<string, unknown>; search?: string; harnesses?: string[] }
/**
 * `opts` (5th, all optional) sets what /api/bench answers (`result`, `own`, `active`, `files`) and the events
 * an EventSource on /api/runs/<id>/events delivers. Events arrive in a microtask after the stream opens, so
 * a test may use fake timers. Returned `streams` lists the URLs opened; `document.activeElement` is set by node.focus().
 * `props` go to Bench as they are: `onToWorkbench` hears its emit. `search` is the page's query at load; `location` and a
 * `history.replaceState` that records its URLs (`replaced`) and moves `location.search` are put in place. `gets` lists the GET URLs.
 */
async function mount(posts: Record<string, (body: any) => Response | Promise<Response>>, example = false, listed = files, backend = config.backend, opts: Opts = {}) {
  const calls: { url: string; body?: any }[] = []
  const streams: string[] = [], gets: string[] = [], replaced: string[] = []
  const shown = opts.files ?? listed, res = 'result' in opts ? opts.result : result
  g.document = { addEventListener() {}, removeEventListener() {}, hidden: false, title: '', activeElement: null, documentElement: { toggleAttribute() {} } }
  const location = { search: opts.search ?? '' }
  g.location = location
  g.history = { replaceState: (_: unknown, __: string, url: string) => { replaced.push(url); location.search = new URL(url, 'http://localhost/').search } }
  globalThis.EventSource = class { static CLOSED = 2; readyState = 1; onmessage?: (m: { data: string }) => void; onerror?: () => void
    constructor(url: string) {
      streams.push(url)
      const id = /\/api\/runs\/([^/]+)\/events/.exec(url)?.[1] ?? ''
      Promise.resolve().then(() => (opts.events?.[id] ?? []).forEach((e, seq) => { if (this.readyState !== 2) this.onmessage?.({ data: JSON.stringify({ seq, turn: 1, ts: 0, ...e }) }) }))
    }
    addEventListener() {} close() { this.readyState = 2 } } as unknown as typeof EventSource
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (init?.method === 'POST') { calls.push({ url, body }); return posts[url](body) }
    gets.push(url)
    if (url === '/api/harnesses') return new Response(JSON.stringify((opts.harnesses ?? ['a', 'b']).map(name => ({ name }))))
    const extra = { ...('own' in opts ? { own: opts.own } : {}), ...('active' in opts ? { active: opts.active } : {}) }
    return new Response(JSON.stringify(url.includes('file=') || 'result' in opts ? { files: shown, result: res, analysis: {}, ...extra } : { files: shown, ...extra }))
  }) as typeof fetch
  const root = node('root')
  const app = createApp(Bench, { backend, example: opts.example ?? example, ...opts.props }); apps.push(app); app.mount(root)
  await settle()
  const find = (f: (n: N) => boolean) => all(root).find(f)
  const button = (label: string) => find(n => n.tag === 'button' && textOf(n).trim() === label)
  return { root, calls, streams, gets, replaced, location, find, button, click: async (label: string) => { button(label)!.props.onClick({ stopPropagation() {} }); await settle() },
    open: async () => { find(n => n.props.onClick && textOf(n).includes('b1.json'))!.props.onClick(); await settle() },
    consent: () => find(n => n.tag === 'pre' && n.props.class === 'consent'),
    /** Ticks a harness in the New bench form: v-model on a checkbox list reads the box itself. */
    pick: async (name: string) => { const box = find(n => n.tag === 'input' && n.props.value === name)!; box.checked = true; box.value = name; box.on.change.forEach(f => f({ target: box })); await settle() },
    tick: async () => { find(n => n.tag === 'input' && n.props.type === 'checkbox' && n.props.onChange && textOf(n.parent!).includes('I accept'))!.props.onChange({ target: { checked: true } }); await settle() } }
}
const ask = (hash: string) => (body: any) => body.accept === hash ? new Response(JSON.stringify({ file: 'b1.json' }), { status: 201 })
  : new Response(JSON.stringify({ consent: { text: TEXT, hash } }), { status: 409 })

test('Run bench again shows the server\'s text and starts only on a ticked yes, with its hash', async () => {
  const m = await mount({ '/api/bench/again': ask('h1') })
  await m.open()
  expect(m.consent()).toBeUndefined()
  await m.click('Run bench again')
  expect(m.calls).toEqual([{ url: '/api/bench/again', body: { file: 'b1.json' } }])
  expect(textOf(m.consent()!)).toBe(TEXT)
  expect(m.button('Start')!.props.disabled).toBe(true)
  await m.tick()
  expect(m.button('Start')!.props.disabled).toBe(false)
  await m.click('Start')
  expect(m.calls[1]).toEqual({ url: '/api/bench/again', body: { file: 'b1.json', accept: 'h1' } })
  expect(m.consent()).toBeUndefined()
})

test('film mode: the text a yes is given to is the server\'s, with its model and address', async () => {
  setFilm(true)
  const m = await mount({ '/api/bench/again': ask('h1') })
  await m.open()
  await m.click('Run bench again')
  expect(textOf(m.consent()!)).toBe(TEXT)
})

test('Cancel takes the question away and starts nothing', async () => {
  const m = await mount({ '/api/bench/again': ask('h1') })
  await m.open()
  await m.click('Run bench again')
  await m.click('Cancel')
  expect(m.consent()).toBeUndefined()
  expect(m.calls).toHaveLength(1)
})

test('the question goes when another file is opened or New bench is', async () => {
  const m = await mount({ '/api/bench/again': ask('h1') })
  await m.open()
  await m.click('Run bench again')
  await m.open()
  expect(m.consent()).toBeUndefined()
  await m.click('Run bench again')
  expect(m.consent()).toBeDefined()
  await m.click('New bench')
  expect(m.consent()).toBeUndefined()
})

test('an answer that arrives after another file was opened is not shown', async () => {
  let answer = (_: Response) => {}
  const m = await mount({ '/api/bench/again': () => new Promise<Response>(r => { answer = r }) })
  await m.open()
  await m.click('Run bench again')
  await m.open()
  answer(new Response(JSON.stringify({ consent: { text: TEXT, hash: 'h1' } }), { status: 409 }))
  await settle()
  expect(m.consent()).toBeUndefined()
})

test('New bench: the question shows under a 409 in place of the form, and Cancel or a change of model takes the question away', async () => {
  const backend = reactive({ ...config.backend })
  const m = await mount({ '/api/bench/new': ask('h2') }, false, files, backend)
  await m.click('New bench')
  await m.pick('a')
  const starts = () => all(m.root).filter(n => n.tag === 'button' && textOf(n).trim() === 'Start')
  starts()[0].props.onClick(); await settle()
  expect(m.calls[0].body).toMatchObject({ harnesses: ['a'], task: 'slug' })
  expect(m.calls[0].body.accept).toBeUndefined()
  expect(textOf(m.consent()!)).toBe(TEXT)
  // one Start on screen: the question's, which waits for the box; the form is hidden while it is asked
  expect(starts().map(b => b.props.disabled)).toEqual([true])
  await m.tick()
  starts()[0].props.onClick(); await settle()
  expect(m.calls[1].body).toMatchObject({ harnesses: ['a'], accept: 'h2' })
  expect(m.consent()).toBeUndefined()
  // started: the form is closed
  expect(starts()).toEqual([])
  await m.click('New bench')
  starts()[0].props.onClick(); await settle()
  expect(m.consent()).toBeDefined()
  // Cancel takes the question away and gives the form back, its pick kept
  await m.click('Cancel')
  expect(m.consent()).toBeUndefined()
  expect(m.find(n => n.tag === 'input' && n.props.value === 'a')!.checked).toBe(true)
  starts()[0].props.onClick(); await settle()
  expect(m.consent()).toBeDefined()
  // another model in the Workbench form is another job: the question goes
  backend.model = 'other-model'; await settle()
  expect(m.consent()).toBeUndefined()
})

test('while the question is asked the form is hidden: one Start on screen, and the consent text with its auto-approve sentence shows', async () => {
  const full = `${TEXT}\n${autoApproves('bench')}`
  const m = await mount({ '/api/bench/new': () => new Response(JSON.stringify({ consent: { text: full, hash: 'h3' } }), { status: 409 }) })
  await m.click('New bench')
  await m.pick('a')
  await m.click('Start')
  expect(textOf(m.consent()!)).toBe(full)
  expect(textOf(m.root)).toContain(t('bench.consent'))
  expect(all(m.root).filter(n => n.tag === 'button' && textOf(n).trim() === 'Start')).toHaveLength(1)
  expect(all(m.root).some(n => n.tag === 'input' && n.props.value === 'a')).toBe(false)
  expect(all(m.root).some(n => n.tag === 'h3' && textOf(n).startsWith('Harnesses'))).toBe(false)
  // said once: in the text the yes is given to
  expect(textOf(m.root).split(autoApproves('bench'))).toHaveLength(2)
})

test('New bench has a heading, Cancel, and a toggle that says it is open', async () => {
  const m = await mount({})
  const toggle = () => m.button('New bench')!
  const panel = () => all(m.root).find(n => classes(n).includes('new-bench'))
  expect(toggle().props['aria-expanded']).toBe(false)
  await m.click('New bench')
  expect(toggle().props['aria-expanded']).toBe(true)
  const head = all(panel()!).find(n => /^h\d$/.test(n.tag))!
  expect(`${head.tag} ${textOf(head).trim()}`).toBe('h2 New bench')
  await m.click('Cancel')
  expect(panel()).toBeUndefined()
  expect(toggle().props['aria-expanded']).toBe(false)
  expect(m.calls).toEqual([])
})

test('a harness row: the whole line ticks, the name at body size, its description inside the label', async () => {
  const m = await mount({})
  const inner = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => url === '/api/harnesses'
    ? new Response(JSON.stringify([{ name: 'a', description: 'reads before it edits' }, { name: 'b' }])) : inner(url, init)) as typeof fetch
  await m.click('New bench')
  const row = (name: string) => m.find(n => n.tag === 'label' && all(n).some(c => c.tag === 'input' && c.props.value === name))!
  expect(classes(row('a'))).toEqual(['check'])
  // the name is the label's own text, not a bold caption in the small label type
  expect(all(row('a')).some(n => n.tag === 'b')).toBe(false)
  const desc = all(row('a')).find(n => n.tag === 'span' && textOf(n) === 'reads before it edits')!
  expect(classes(desc)).toEqual(['muted', 'film-hide'])
  expect(textOf(row('b')).trim()).toBe('b')
  await m.pick('a')
  expect(textOf(m.root)).not.toContain(t('bench.needHarness'))
})

/** Two harnesses on one model, with the numbers the wide columns need; `more` adds fields to every run. */
const duo = (more: Record<string, unknown> = {}) => {
  const run = (round: number, turns: number, tokens: number) => ({ round, verdict: 'PASS', reason: 'final', turns, toolCalls: 1, parseErrors: 0, ms: 100, modelMs: 90, tokens, workdir: '/tmp/wd', trace: `tr${round}${turns}`, ...more })
  const h = (name: string, turns: number, tokens: number) => ({ name, config, pass: 2, reasons: { final: 2 }, median: { turns, toolCalls: 1, ms: 100 }, runs: [run(1, turns, tokens), run(2, turns + 1, tokens + 10)] })
  return { ...result, n: 2, harnesses: [h('a', 2, 100), h('b', 4, 300)] }
}
const mounted = async (given: unknown, opts: Opts = {}) => { const m = await mount({}, false, files, config.backend, { result: given, ...opts }); await m.open(); return m }
const table = (m: Awaited<ReturnType<typeof mount>>) => m.find(n => n.tag === 'table')!
const heads = (m: Awaited<ReturnType<typeof mount>>) => all(table(m)).filter(n => n.tag === 'th')
const names = (m: Awaited<ReturnType<typeof mount>>) => heads(m).map(n => textOf(n))

test('the bench table shows the deciding columns first; the wide ones come with More columns', async () => {
  const m = await mounted(duo())
  expect(names(m)).not.toContain('turns per PASS')
  expect(names(m)[4]).toBe('how runs ended')
  await m.click('More columns')
  // the columns with a number in them are there, by name; $/ok has none in this bench
  for (const w of ['turns per PASS', 'tokens per PASS', 'model time per PASS', 'p · PASS', 'p · turns', 'p · tokens']) expect(names(m), w).toContain(w)
  for (const w of ['cost per PASS', 'tool calls', 'output lines', 'p · calls']) expect(names(m), w).not.toContain(w)
  const title = (w: string) => heads(m).find(n => textOf(n) === w)!.props.title
  expect(title('turns per PASS')).toBe(t('h.wide'))
  expect(title('p · turns')).toBe(t('h.p'))
  // the caption stays; the state is aria-pressed
  expect(m.button('More columns')!.props['aria-pressed']).toBe(true)
  expect(m.button('Fewer columns')).toBeUndefined()
  await m.click('More columns')
  expect(names(m)).not.toContain('turns per PASS')
})

/** Harnesses on one model, each with this many PASS of 5 runs. */
const fives = (...passes: number[]) => ({ ...result, n: 5, harnesses: passes.map((pass, hi) => ({ name: `h${hi}`, config, pass, reasons: { final: 5 }, median: { turns: 2, toolCalls: 1, ms: 100 },
  runs: [0, 1, 2, 3, 4].map(i => ({ round: i + 1, verdict: i < pass ? 'PASS' : 'FAIL', reason: 'final', turns: 2, toolCalls: 1, parseErrors: 0, ms: 100, workdir: '/tmp/wd', trace: `t${hi}${i}` })) })) })
const cells = (m: Awaited<ReturnType<typeof mount>>) => all(table(m)).filter(n => n.tag === 'tr').slice(1).map(tr => all(tr).filter(n => n.tag === 'td').map(textOf))

test('the default table has a vs column, its head naming the base', async () => {
  const m = await mounted(fives(5, 4, 0))
  const at = names(m).indexOf('vs h0')
  expect(at).toBe(names(m).indexOf('rate · 95% interval') + 1)
  expect(heads(m)[at].props.title).toBe(t('h.vsBase'))
  expect(cells(m).map(c => c[at])).toEqual(['base', 'not told apart needs ~33 runs each', 'lower · p 0.008'])
  // a harness alone on its model has no base: no column of dashes
  expect(names(await mounted(fives(5))).some(n => n.startsWith('vs '))).toBe(false)
})

test('any row can be made the base: the head, vs, brackets, p and the plain table follow it, the rows stay put, another file starts over', async () => {
  const m = await mounted(fives(5, 4, 0))
  const radios = () => all(table(m)).filter(n => n.tag === 'input' && n.props.type === 'radio')
  expect(radios().map(r => [r.props.checked, r.props['aria-label'], r.props.title])).toEqual([[true, 'h0 as base', t('bench.makeBase')], [false, 'h1 as base', t('bench.makeBase')], [false, 'h2 as base', t('bench.makeBase')]])
  radios()[2].props.onChange(); await settle()
  const at = names(m).indexOf('vs h2')
  expect(at).toBe(names(m).indexOf('rate · 95% interval') + 1)
  expect(cells(m).map(c => c[0])).toEqual(['h0', 'h1', 'h2'])
  expect(cells(m).map(c => c[at])).toEqual(['higher · p 0.008', expect.stringMatching(/^not told apart/), 'base'])
  expect(radios().map(r => r.props.checked)).toEqual([false, false, true])
  // the base's brackets move to the other rows; its own row has none
  const brackets = () => all(table(m)).filter(n => n.props.class === 'base-lo').length
  expect(brackets()).toBe(2)
  expect(all(all(table(m)).filter(n => n.tag === 'tr')[3]).some(n => n.props.class === 'base-lo')).toBe(false)
  await m.click('More columns')
  expect(cells(m).map(c => c[names(m).indexOf('p · PASS')])).toEqual([expect.stringMatching(/^0\.008/), expect.any(String), '-'])
  // the CLI's table is the one it prints with the base first
  expect(textOf(m.find(n => n.tag === 'pre')!).split('\n')[1]).toMatch(/^h2\b/)
  // a second pick on the same model takes over; picking the first row again gives the file's own base back
  radios()[1].props.onChange(); await settle()
  expect(names(m)).toContain('vs h1')
  radios()[0].props.onChange(); await settle()
  expect(names(m)).toContain('vs h0')
})

test('only the "not told apart" vs cell carries the hover', async () => {
  const m = await mounted(fives(5, 4, 0))
  const at = names(m).indexOf('vs h0')
  const title = (row: number) => all(all(table(m)).filter(n => n.tag === 'tr').slice(1)[row]).filter(n => n.tag === 'td')[at]
  const spans = (row: number) => all(title(row)).filter(n => n.tag === 'span' && n.props.class !== 'vs-row').map(n => n.props.title)
  expect([spans(0), spans(2)]).toEqual([[undefined], [undefined]])
  expect(spans(1)[0]).toContain('5 runs per harness')
})

test('the rate cell prints its interval', async () => {
  const m = await mounted(fives(5, 0))
  const at = names(m).indexOf('rate · 95% interval')
  expect(cells(m).map(c => c[at])).toEqual(['0.57–1.00', '0.00–0.43'])
})

test('More columns leaves out an all-"-" column and adds the plain table\'s columns', async () => {
  const m = await mounted(duo({ editMiss: 2 }))
  await m.click('More columns')
  expect(names(m)).toContain('edit misses')
  expect(names(m)).not.toContain('cost per PASS')
  expect(names(m)).not.toContain('guard blocks')
  const cell = (hi: number) => all(all(table(m)).filter(n => n.tag === 'tr')[1 + hi]).filter(n => n.tag === 'td').map(textOf)
  expect(cell(0)[names(m).indexOf('edit misses')]).toBe('4')
  // costs: $/ok has a number again; med $ stays out, the default table has med cost
  const c = await mounted(duo({ costUsd: 0.01 }))
  await c.click('More columns')
  expect(names(c)).toContain('cost per PASS')
  expect(names(c)).not.toContain('med $')
  expect(names(c).filter(n => n === 'med cost')).toHaveLength(1)
})

test('More columns is a pressed toggle: the same caption, aria-pressed follows', async () => {
  const m = await mounted(duo())
  expect(m.button('More columns')!.props['aria-pressed']).toBe(false)
  await m.click('More columns')
  expect(m.button('More columns')!.props['aria-pressed']).toBe(true)
  await m.click('More columns')
  expect(m.button('More columns')!.props['aria-pressed']).toBe(false)
  expect(m.button('More columns')!.parent!.props.class).toBe('table-tools')
})

test('opening another bench turns More columns off', async () => {
  const two = [...files, { ...files[0], file: 'b2.json' }]
  const m = await mount({}, false, two, config.backend, { result: duo() })
  await m.open()
  await m.click('More columns')
  expect(m.button('More columns')!.props['aria-pressed']).toBe(true)
  m.find(n => n.props.onClick && textOf(n).includes('b2.json'))!.props.onClick(); await settle()
  expect(m.button('More columns')!.props['aria-pressed']).toBe(false)
})

test('What the columns mean lists every visible header with its hint, keyboard-reachable, and holds the Wilson note', async () => {
  const m = await mounted(duo({ editMiss: 2 }))
  const meaning = () => m.find(n => n.tag === 'details' && all(n).some(c => c.tag === 'summary' && textOf(c) === 'What the columns mean'))!
  for (const more of [false, true]) {
    if (more) await m.click('More columns')
    const dts = all(meaning()).filter(n => n.tag === 'dt').map(textOf)
    // one entry per hint: the wide heads together, the p heads together
    const wide = ['turns per PASS', 'tokens per PASS', 'model time per PASS'], p = ['p · PASS', 'p · turns', 'p · time', 'p · tokens']
    const shown = names(m).filter(n => !(more && (wide.includes(n) || p.includes(n))))
    expect(dts.filter(d => !shown.includes(d))).toEqual(more ? [wide.join(', '), p.join(', ')] : [])
    expect(dts.filter(d => shown.includes(d))).toEqual(shown)
    expect(all(meaning()).filter(n => n.tag === 'dd').every(d => textOf(d).length > 0)).toBe(true)
  }
  expect(textOf(meaning())).toContain(t('bench.wilsonNote'))
  expect(textOf(meaning())).toContain(t('h.editMiss'))
  expect(all(meaning()).some(n => n.tag === 'summary')).toBe(true)  // a native summary: Tab, Enter and Space open it
})

test('the read-runs hint goes once a run or a Diff is open', async () => {
  const m = await mounted(duo())
  expect(textOf(m.root)).toContain(`${t('bench.readRuns')} ${t('bench.readRunsCompare')}`)
  m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!.props.onClick(); await settle()
  expect(textOf(m.root)).not.toContain(t('bench.readRuns'))
})

test('the plain table keeps its grid in a pre and its notes in wrapping text', async () => {
  const m = await mounted(duo())
  const pre = m.find(n => n.tag === 'pre' && n.parent?.tag === 'details')!
  expect(textOf(pre).split('\n')).toHaveLength(1 + 2)
  const notes = m.find(n => n.props.class === 'plain-notes')!
  expect(textOf(notes)).toContain('95% CI = Wilson interval')
  expect(textOf(notes)).toContain('p = two-sided permutation test')
  expect(textOf(pre)).not.toContain('95% CI =')
  expect(m.find(n => n.tag === 'summary' && textOf(n) === 'CLI output (copy as text)')).toBeTruthy()
})

test('More columns heads are words, none with a slash or camelCase, not uppercase', async () => {
  const m = await mounted(duo({ costUsd: 0.01, editMiss: 1, guardBlocks: 1, toolChars: 5, toolErrors: 1, outputLines: 3, reasoningTokens: 4 }))
  const before = names(m).length
  await m.click('More columns')
  const added = heads(m).slice(before)
  expect(added.length).toBeGreaterThan(8)
  for (const h of added) {
    expect(textOf(h), textOf(h)).not.toMatch(/[/]|[a-z][A-Z]/)
    expect(h.props.class).toContain('more')
  }
  expect(readFileSync('web/src/style.css', 'utf8')).toMatch(/th\.more \{ text-transform: none/)
})

test('a 1-run bench gives no ⇄ clause', async () => {
  const one = duo(); one.harnesses[0].runs.pop(); one.harnesses[1].runs = []
  const m = await mounted(one)
  expect(textOf(m.root)).toContain(t('bench.readRuns'))
  expect(textOf(m.root)).not.toContain(t('bench.readRunsCompare'))
  // exactly one traced run of several: still no clause
  const some = duo(); for (const h of some.harnesses) for (const r of h.runs) delete (r as { trace?: string }).trace
  ;(some.harnesses[0].runs[0] as { trace?: string }).trace = 'only'
  expect(textOf((await mounted(some)).root)).not.toContain(t('bench.readRunsCompare'))
})

test('each non-base row has base brackets at the base\'s interval, as left %, drawn over the band and the ticks', async () => {
  const m = await mounted(fives(5, 4, 0))
  const rows = all(table(m)).filter(n => n.tag === 'tr').slice(1)
  const ticks = (tr: typeof rows[0]) => all(tr).filter(n => n.tag === 'i' && ['base-lo', 'base-hi'].includes(String(n.props.class))).map(n => [n.props.class, n.props.style])
  expect(ticks(rows[0])).toEqual([])
  const [lo, hi] = wilson(5, 5)!
  // painted after the band, or its opaque fill hides a bound inside it; after the ticks, or the end tick greys a 5/5 base's `]`
  const kids = all(rows[1]).find(n => n.props.class === 'ci')!.children.map(n => String(n.props.class))
  expect(Math.min(kids.indexOf('base-lo'), kids.indexOf('base-hi'))).toBeGreaterThan(Math.max(kids.indexOf('range'), kids.findLastIndex(k => k.startsWith('tick'))))
  const width = `min(4px, ${((hi - lo) / 2 * 100).toFixed(1)}%)`
  for (const r of [rows[1], rows[2]]) expect(ticks(r)).toEqual([['base-lo', { left: `${(lo * 100).toFixed(1)}%`, width }], ['base-hi', { left: `${(hi * 100).toFixed(1)}%`, width }]])
})

test('a base that never finished has no rate: no brackets on the other rows', async () => {
  const b = fives(0, 4)
  for (const r of b.harnesses[0].runs) r.reason = 'aborted'
  const m = await mounted(b)
  const rows = all(table(m)).filter(n => n.tag === 'tr').slice(1)
  expect(all(rows[1]).filter(n => ['base-lo', 'base-hi'].includes(String(n.props.class)))).toEqual([])
})

test('no bench open: one sentence on what Bench answers, the newest bench as the primary button, the example as a second', async () => {
  const asked: unknown[][] = []
  // newest first, as the server sorts them
  const listed = [{ ...files[0], file: 'newest.json' }, files[0]]
  const m = await mount({}, false, listed, config.backend, { props: { onExample: (...a: unknown[]) => asked.push(a) } })
  const pane = () => all(m.root).find(n => classes(n).includes('col') && !classes(n).includes('left'))!
  expect(textOf(pane())).toContain(t('bench.what'))
  const opens = () => all(pane()).filter(n => n.tag === 'button' && ['Open latest bench', 'Example bench'].includes(textOf(n))).map(n => [textOf(n), n.props.class])
  expect(opens()).toEqual([['Open latest bench', 'primary'], ['Example bench', undefined]])
  await m.click('Example bench')
  expect(asked).toEqual([[true]])
  await m.click('Open latest bench')
  expect(pickerSummary(m)).toBe('Change bench · newest.json')
  expect(textOf(pane())).not.toContain(t('bench.what'))
  expect(opens()).toEqual([])
  // no bench yet: the example only
  const none = await mount({}, false, [])
  expect(all(all(none.root).find(n => classes(n).includes('col') && !classes(n).includes('left'))!).filter(n => n.tag === 'button' && ['Open latest bench', 'Example bench'].includes(textOf(n))).map(n => [textOf(n), n.props.class])).toEqual([['Example bench', 'primary']])
})

test('under uk, the empty page\'s sentence is Ukrainian and its buttons English', async () => {
  lang.value = 'uk'
  try {
    const m = await mount({})
    expect(textOf(m.root)).toContain(uk['bench.what'])
    expect(textOf(m.root)).not.toContain('Bench runs harnesses')
    for (const b of ['Open latest bench', 'Example bench', 'New bench', 'Your benches']) expect(m.button(b), b).toBeTruthy()
  } finally { lang.value = 'en' }
})

test('the Bench heading is just "Bench"; the Your benches / Example bench group sits beside it', async () => {
  const m = await mount({})
  const head = all(m.root).find(n => n.tag === 'h2' && textOf(n).trim() === 'Bench')!
  expect(head.children.some(n => n.tag === 'button')).toBe(false)
  expect(m.button('Example bench')!.parent!.parent).toBe(head.parent)
})

test('a bench card says its task and each harness\'s result', async () => {
  const listed = [{ ...files[0], task: 'slug', rows: [{ name: 'tuned', pass: 5, runs: 5 }, { name: 'guard-only', pass: 0, runs: 5 }] },
    { ...files[0], file: 'nine.json', task: 'pool', rows: [{ name: 'a', pass: 1, runs: 2 }], more: 8 },
    { ...files[0], file: 'old.json', task: 'judge', rows: undefined }]
  const m = await mount({}, false, listed)
  const card = (f: string) => textOf(m.find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes(f))!)
  expect(card('b1.json')).toContain('slug · tuned 5/5, guard-only 0/5')
  expect(card('nine.json')).toContain('pool · a 1/2, +8')
  // a list without rows still says its task
  expect(card('old.json')).toContain('judge')
  expect(card('old.json')).not.toContain('judge ·')
})

test('film mode: a bench card masks a model its task or a row name carries', async () => {
  setFilm(true)
  const f = await mount({}, false, [{ ...files[0], task: 'ask secret-model', rows: [{ name: 'tuned', model: 'secret-model', pass: 1, runs: 1 }] }])
  const line = textOf(f.find(n => n.tag === 'button' && n.props.class === 'open')!)
  expect(line).toContain('ask model · tuned · model 1/1')
  expect(line).not.toContain('secret-model')
})

test('in film mode a ⇄ name masks a model', async () => {
  setFilm(true)
  const d = duo(), m = await mounted({ ...d, harnesses: d.harnesses.map(h => ({ ...h, name: `${h.name} · secret-model` })) }, { events: { tr12: [], tr14: [] } })
  m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!.props.onClick(); await settle()
  const swap = all(m.find(n => n.props.class === 'open' && textOf(n).includes('tr14'))!.parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!
  expect(swap.props['aria-label']).toBe('Compare b · model #1 with the open run')
})

test('the head and the files count are plural only when they should be', async () => {
  const m = await mount({})
  expect(textOf(m.root)).toContain('Benches (1)')
  await m.open()
  expect(textOf(m.root)).toContain(`${tn('count.harnesses', 1)} × ${tn('count.runs', 1)}`)
  expect(textOf(m.root)).not.toContain('1 harnesses')
  expect(textOf(m.root)).toContain(t('bench.readRuns'))
})

test('in example mode a run card has no empty actions strip; the workdir is the run button\'s title', async () => {
  const m = await mount({}, true)
  const card = m.find(n => n.tag === 'button' && textOf(n).includes('aabbccdd'))!.parent!  // the strip is the run button's sibling
  expect(String(card.props.class).split(' ')).toContain('card')
  expect(all(card).some(n => n.props.class === 'actions')).toBe(false)
  const where = all(card).find(n => n.tag === 'small')!
  expect(textOf(where)).not.toContain('wd')
  expect(m.find(n => n.tag === 'button' && textOf(n).includes('aabbccdd'))!.props.title).toBe('/tmp/wd')
})

test('New bench: a hand-ticked box and Clear set the harness list, the Start row says why it waits, runsWarn needs a pick', async () => {
  const m = await mount({}, false, files, { ...config.backend, model: '' })
  await m.click('New bench')
  expect(m.button('Pick a model in Workbench')).toBeDefined()
  expect(textOf(m.root)).not.toContain('runs of')
  await m.pick('a')
  expect(m.find(n => n.tag === 'input' && n.props.value === 'a')!.checked).toBe(true)
  setTask(m, 'pool')
  await settle()
  expect(textOf(m.root)).toContain('runs of pool')
  await m.click('Clear')
  expect(textOf(m.root)).not.toContain('runs of')
})

test('New bench says every reason Start waits at once, the runs box among them, and (none picked) is a warning', async () => {
  const m = await mount({}, false, files, { ...config.backend, model: '' })
  await m.click('New bench')
  const box = m.find(n => n.tag === 'input' && n.props.type === 'number' && n.props.max === '50' && n.props.id !== 'again-n')!
  box.value = '0'; box.on.input.forEach(f => f({ target: box })); await settle()
  expect(m.button('Start')!.props.disabled).toBe(true)
  expect(m.button('Start')!.parent!.children.map(textOf)).toEqual(expect.arrayContaining(['Pick a model in Workbench', t('bench.needHarness'), t('bench.nRange')]))
  expect(m.find(n => n.tag === 'span' && n.props.class === 'warn' && textOf(n) === '(none picked)')).toBeDefined()
  expect([box.props['aria-invalid'], box.props['aria-describedby']]).toEqual([true, 'new-n-wrong'])
  expect(m.find(n => n.props.id === 'new-n-wrong')!.props.class).toBe('err')
  await m.pick('a')
  expect(textOf(m.root)).not.toContain('runs of') // no count from a number that is not one
  box.value = '5'; box.on.input.forEach(f => f({ target: box })); await settle()
  expect(textOf(m.root)).not.toContain(t('bench.nRange'))
  expect(box.props['aria-invalid']).toBeUndefined()
  expect(textOf(m.root)).toContain('runs of')
})

/** The Task select's v-model reads the option the page marks selected. */
const setTask = (m: Awaited<ReturnType<typeof mount>>, name: string) => {
  const sel = m.find(n => n.tag === 'select')!
  sel.options = [{ selected: true, value: name } as unknown as N]
  sel.on.change.forEach(f => f({ target: sel }))
}

test('the task line and the size hint follow the select: polyglot says Exercism exercises, 1–47', async () => {
  const m = await mount({}, false, files)
  await m.click('New bench')
  expect(textOf(m.root)).toContain(t('bench.task.slug'))
  setTask(m, 'polyglot'); await settle()
  expect(textOf(m.root)).toContain('Exercism JavaScript exercises')
  expect(textOf(m.root)).toContain('number of Exercism exercises, 1–47')
  setTask(m, 'pool3'); await settle()
  expect(textOf(m.root)).toContain('number of buggy units, 1–10')
  expect(textOf(m.root)).not.toContain('Exercism')
})

test('New bench starts at 5 and says what 5 can tell; 3 and 10 change the line', async () => {
  const m = await mount({}, false, files)
  await m.click('New bench')
  const line = () => textOf(all(m.root).find(n => n.tag === 'div' && n.props['aria-live'] === 'polite' && n.props.class === 'hint')!)
  expect(line()).toBe('5 runs per harness: only 5/5 against 0/5 tells two harnesses apart.')
  const input = () => all(m.root).find(n => n.tag === 'input' && n.props.max === '50')!
  for (const [v, want] of [[3, '3 runs per harness: no two harnesses can be told apart, whatever they score; it takes at least 4.'],
    [10, '10 runs per harness: a PASS gap of 6 can tell two harnesses apart at the ends (6/10 against 0/10); a gap of 7 or more always does.']] as const) {
    const i = input(); i.value = String(v); i.on.input.forEach(f => f({ target: i })); await settle()
    expect(line()).toBe(want)
  }
})

test('a 400 with errors lists them beside Start, as an alert, masked in film mode', async () => {
  setFilm(true)
  const bad = () => new Response(JSON.stringify({ errors: ['secret-model: not served', 'n must be an integer from 1 to 50'] }), { status: 400 })
  const m = await mount({ '/api/bench/new': bad }, false, files)
  await m.click('New bench')
  await m.pick('a')
  await m.click('Start')
  const ul = m.find(n => n.tag === 'ul' && n.props.role === 'alert')!
  expect(ul.props.class).toBe('err')
  expect(ul.children.filter(n => n.tag === 'li').map(textOf)).toEqual(['model: not served', 'n must be an integer from 1 to 50'])
  expect(all(m.root).filter(n => n.props.role === 'alert' && n.props.class === 'err' && n.tag === 'div')).toEqual([])
  await m.pick('b')
  expect(m.find(n => n.tag === 'ul' && n.props.role === 'alert')).toBeUndefined()
})

test('a refused Run bench again is said right under the head its box is in, not in the page\'s banner nor under New bench\'s Start; a changed box takes it away', async () => {
  const bad = () => new Response(JSON.stringify({ errors: ['b1.json changed on disk'] }), { status: 400 })
  const m = await mount({ '/api/bench/again': bad }, false, files)
  await m.open()
  await m.click('Run bench again')
  const said = () => all(m.root).filter(n => n.props.role === 'alert' && textOf(n))
  expect(said().map(textOf)).toEqual(['b1.json changed on disk'])
  const kids = said()[0].parent!.children.filter(n => n.props?.class) // elements only: a template comment is a node too
  expect(classes(kids[kids.indexOf(said()[0]) - 1])).toContain('bench-head')
  await typeAgain(m, '4')
  expect(said()).toEqual([])
  await m.click('Run bench again')
  await m.click('New bench')
  expect(m.find(n => n.tag === 'ul' && n.props.role === 'alert')).toBeUndefined()
})

test('Pick a model in Workbench asks the page to move there', async () => {
  const heard: string[] = []
  const m = await mount({}, false, files, { ...config.backend, model: '' }, { props: { onToModel: () => heard.push('toModel') } })
  await m.click('New bench')
  await m.click('Pick a model in Workbench')
  expect(heard).toEqual(['toModel'])
})

const many = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9']
const boxes = (m: Awaited<ReturnType<typeof mount>>) => all(m.root).filter(n => n.tag === 'input' && n.props.type === 'checkbox' && typeof n.props.value === 'string')

test('New bench stops at 8: the ninth box is disabled and the heading says 8 of 8', async () => {
  const m = await mount({}, false, files, config.backend, { harnesses: many })
  await m.click('New bench')
  expect(textOf(m.root)).toContain(t('bench.pickedOf', { n: 0, max: 8 }))
  for (const h of many.slice(0, 8)) await m.pick(h)
  expect(textOf(m.root)).toContain(t('bench.pickedOf', { n: 8, max: 8 }))
  expect(boxes(m).filter(b => b.props.disabled).map(b => b.props.value)).toEqual(['h9'])
  expect(boxes(m).filter(b => b.checked).every(b => !b.props.disabled)).toBe(true)
})

test('the harness filter narrows the list but keeps picked boxes', async () => {
  const m = await mount({}, false, files, config.backend, { harnesses: ['alpha', 'beta', 'gamma'] })
  await m.click('New bench')
  await m.pick('gamma')
  const q = m.find(n => n.tag === 'input' && n.props.type === 'search' && n.props['aria-label'] === 'Filter harnesses')!
  q.value = 'ALP'; q.on.input.forEach(f => f({ target: q })); await settle()
  expect(boxes(m).map(b => b.props.value)).toEqual(['alpha', 'gamma'])
})

test('demo harnesses come first: bare, tuned-nothink, tuned-hermes; on a keyed openai backend tuned replaces tuned-nothink', async () => {
  const names = ['a', 'bare', 'tuned', 'tuned-hermes', 'tuned-nothink', 'z']
  let m = await mount({}, false, files, config.backend, { harnesses: names })
  await m.click('New bench')
  expect(boxes(m).map(b => b.props.value)).toEqual(['bare', 'tuned-nothink', 'tuned-hermes', 'a', 'tuned', 'z'])
  m = await mount({}, false, files, { ...config.backend, apiKeyEnv: 'OPENAI_API_KEY' }, { harnesses: names })
  await m.click('New bench')
  expect(boxes(m).map(b => b.props.value)).toEqual(['bare', 'tuned', 'tuned-hermes', 'a', 'tuned-nothink', 'z'])
})

test('the files filter leaves the files whose name or model matches', async () => {
  const two = [...files, { file: 'other.json', date: result.date, model: ['plain'], complete: true, task: 't', rows: [{ name: 'tuned', pass: 1, runs: 1 }] }]
  const m = await mount({}, false, two)
  const q = m.find(n => n.tag === 'input' && n.props.type === 'search')!
  expect(q.props['aria-label']).toBe('Filter benches')
  const type = async (v: string) => { q.value = v; q.on.input.forEach(f => f({ target: q })); await settle() }
  const shownFiles = () => all(m.root).filter(n => n.tag === 'b' && /\.json$/.test(textOf(n))).map(textOf)
  expect(shownFiles()).toEqual(['b1.json', 'other.json'])
  await type('OTHER')
  expect(shownFiles()).toEqual(['other.json'])
  await type('secret')
  expect(shownFiles()).toEqual(['b1.json'])
})

test('the filter finds a bench by a harness name and clears on open', async () => {
  const two = [...files, { file: 'other.json', date: result.date, model: ['plain'], complete: true, task: 't', rows: [{ name: 'bare-hermes', pass: 1, runs: 1 }] }]
  const m = await mount({}, false, two)
  const q = m.find(n => n.tag === 'input' && n.props.type === 'search')!
  const type = async (v: string) => { q.value = v; q.on.input.forEach(f => f({ target: q })); await settle() }
  const shownFiles = () => all(m.root).filter(n => n.tag === 'b' && /\.json$/.test(textOf(n))).map(textOf)
  await type('HERMES')
  expect(shownFiles()).toEqual(['other.json'])
  m.find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes('other.json'))!.props.onClick(); await settle()
  expect(shownFiles()).toEqual(['b1.json', 'other.json'])
})

test('a pressed button keeps its fill on hover', () => {
  expect(readFileSync('web/src/style.css', 'utf8')).toMatch(/button\[aria-pressed=true\]:hover:not\(:disabled\) \{ background: var\(--accent-bg\)/)
})

test('Your benches / Example bench is one group with aria-pressed', async () => {
  const asked: unknown[][] = []
  const m = await mount({}, false, files, config.backend, { props: { onExample: (...a: unknown[]) => asked.push(a) } })
  const group = m.find(n => n.props.role === 'group' && textOf(n) === 'Your benchesExample bench')!
  expect(group.parent).toBe(all(m.root).find(n => n.tag === 'h2' && textOf(n).trim() === 'Bench')!.parent)
  const [mine, ex] = group.children.filter(n => n.tag === 'button')
  expect([mine, ex].map(b => [textOf(b), b.props['aria-pressed']])).toEqual([['Your benches', true], ['Example bench', false]])
  ex.props.onClick(); await settle()
  expect(asked).toEqual([[true]])
})

test('every list row is a button: bench files and run cards, with the actions beside the run button, never inside', async () => {
  const two = { ...result, harnesses: [{ ...result.harnesses[0], runs: [...result.harnesses[0].runs, { ...result.harnesses[0].runs[0], round: 2, trace: 'eeff0011' }] }] }
  const m = await mount({}, false, files, config.backend, { result: two }); await m.open()
  const row = (text: string) => m.find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes(text))!
  expect(row('b1.json')).toBeTruthy()
  const run = row('aabbccdd')
  expect(run).toBeTruthy()
  expect(all(run).filter(n => n.tag === 'button')).toHaveLength(1) // no button inside the button
  const card = run.parent!
  expect(card.tag).toBe('div')
  // To Workbench is in the open run's heading: a card that cannot compare has no actions strip
  expect(card.children.some(n => n.props.class === 'actions')).toBe(false)
  run.props.onClick(); await settle()
  const actions = row('eeff0011').parent!.children.find(n => n.props.class === 'actions')!
  expect(actions.children.map(textOf)).toContain('⇄')
  expect(actions.children.map(textOf)).not.toContain('To Workbench')
  expect(all(row('eeff0011')).includes(actions)).toBe(false)
})

test('run cards carry no To Workbench; the open run\'s heading has one, which sends its harness and the file', async () => {
  const sent: unknown[][] = []
  const m = await mount({}, false, files, config.backend, { props: { onToWorkbench: (...a: unknown[]) => sent.push(a) } })
  await m.open()
  expect(m.button('To Workbench')).toBeUndefined()
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  // no events came: a run whose trace is gone still has its heading, so its harness can still be loaded
  const head = all(m.root).find(n => n.tag === 'h3' && textOf(n).startsWith('tuned #1'))!
  expect(all(m.root).filter(n => n.tag === 'button' && textOf(n) === 'To Workbench')).toHaveLength(1)
  all(head).find(n => n.tag === 'button' && textOf(n) === 'To Workbench')!.props.onClick(); await settle()
  expect(sent).toEqual([[config, 'b1.json']])
})

test('To Workbench: none in example mode', async () => {
  const m = await mount({}, true)
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  expect(all(m.root).some(n => n.tag === 'h3' && textOf(n).startsWith('tuned #1'))).toBe(true)
  expect(m.button('To Workbench')).toBeUndefined()
})

test('the live run row is a button a keyboard reaches; group and trace headings are h3 under the h2, no h5', async () => {
  const m = await mount({})
  const inner = globalThis.fetch
  // A live row is a run of an unfinished bench whose .part is younger than the timeout.
  const live = { id: 'live1', harness: 'tuned', round: 2, started: Date.now(), events: [{ seq: 0, turn: 1, ts: 0, type: 'llm_request', payload: { messages: [] } }] }
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const r = await inner(url, init)
    if (!url.includes('file=')) return r
    const b = await r.json()
    return new Response(JSON.stringify({ ...b, result: { ...b.result, complete: false }, active: live }))
  }) as typeof fetch
  await m.open()
  const row = m.find(n => String(n.props.class).split(' ').includes('live'))!
  expect([row.tag, row.props.type]).toEqual(['button', 'button'])
  expect(textOf(row)).toContain('tuned #2')
  expect(all(m.root).some(n => n.tag === 'h5')).toBe(false)
  const heads = all(m.root).filter(n => /^h\d$/.test(n.tag)).map(n => `${n.tag} ${textOf(n).trim()}`)
  expect(heads).toEqual(['h2 Bench', 'h3 tuned · runs', 'h2 b1.json', `h3 tuned #2 · ${t('bench.liveTrace')}`, 'h4 request'])
  await m.click('New bench')
  expect(m.find(n => textOf(n).startsWith('Harnesses') && /^h\d$/.test(n.tag))!.tag).toBe('h3')
})

test('a run without a trace is not a button', async () => {
  const noTrace = { ...result, harnesses: [{ ...result.harnesses[0], runs: [{ ...result.harnesses[0].runs[0], trace: undefined }] }] }
  const saved2 = result.harnesses; (result as any).harnesses = noTrace.harnesses
  try {
    const m = await mount({}); await m.open()
    const row = m.find(n => n.props.class === 'open' && textOf(n).includes('PASS'))!
    expect(row.tag).toBe('div')
  } finally { (result as any).harnesses = saved2 }
})

test('Diff: a changed knob shows its Evolve label, with the path under it in a small', async () => {
  const run = { round: 1, verdict: 'PASS', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: 'w' }
  const events = [{ seq: 0, turn: 1, ts: 0, type: 'tool_call', call: { callId: 'c', name: 'bash', args: { command: 'ls' } } }]
  const a = { name: 'h', run, events, config }
  const b = { name: 'h', run, events, config: { ...config, systemPrompt: 'be brief' } }
  const html = await renderToString(createSSRApp(Diff, { a, b }))
  expect(html).toContain('system prompt')
  expect(html).toContain('<small class="muted"><code>systemPrompt</code></small>')
})

const dRun = { round: 1, verdict: 'PASS', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: 'w' }
const dEvents = [{ seq: 0, turn: 1, ts: 0, type: 'tool_call', call: { callId: 'c', name: 'bash', args: { command: 'ls' } } }]
/** A Diff of `config` (A) against `b`, server-rendered, comments out. */
const diffHtml = async (b: object, events: object[] = dEvents) =>
  (await renderToString(createSSRApp(Diff, { a: { name: 'h', run: dRun, events, config }, b: { name: 'h', run: dRun, events, config: b } }))).replace(/<!--[\s\S]*?-->/g, '')

test('Diff: the path comes before the config; past 3 knobs the config is folded', async () => {
  const four = await diffHtml({ ...config, systemPrompt: 'x', loop: { maxTurns: 9, maxRepeats: 2 }, backend: { ...config.backend, temperature: 0.5 } })
  expect(four.indexOf('class="path')).toBeGreaterThan(-1)
  expect(four.indexOf('class="path')).toBeLessThan(four.indexOf('<details class="cfg-fold"'))
  expect(four).toMatch(new RegExp(`<details class="cfg-fold"><summary[^>]*>${tn('diff.knobs', 4)}</summary>`))
  const two = await diffHtml({ ...config, systemPrompt: 'x', loop: { maxTurns: 9 } })
  expect(two).toMatch(new RegExp(`<details class="cfg-fold" open(="")?><summary[^>]*>${tn('diff.knobs', 2)}</summary>`))
  const none = await diffHtml(config)
  expect(none).not.toContain('<details class="cfg-fold"')
  expect(none).toContain(t('diff.same'))
})

test('Diff: scalar cells carry A and B tags', async () => {
  const html = await diffHtml({ ...config, loop: { maxTurns: 9 } })
  expect(html).toContain('<td class="onlyA"><span class="chip">A</span> 5</td>')
  expect(html).toContain('<td class="onlyB"><span class="chip">B</span> 9</td>')
  // A and B are two sides, not wrong and right
  const rules = readFileSync('web/src/style.css', 'utf8').split('\n').filter(l => /\.diff \.only[AB]/.test(l))
  expect(rules.length).toBeGreaterThan(0)
  expect(rules.join('\n')).not.toMatch(/--err|--ok/)
})

test('Diff: a knob set on one side only reads "not set (default)"', async () => {
  const html = await diffHtml({ ...config, loop: { maxTurns: 5, maxRepeats: 2 } })
  expect(t('diff.unset')).toBe('not set (default)')
  expect(html).toContain(`<td class="onlyA"><span class="chip">A</span> ${t('diff.unset')}</td>`)
  expect(html).not.toContain('undefined')
})

test('Diff: the system prompt is labelled "system prompt"', async () => {
  const html = await diffHtml({ ...config, systemPrompt: 'be brief' })
  expect(html).toContain('<td>system prompt<br><small class="muted"><code>systemPrompt</code></small>')
  expect(html).not.toContain(FIELD_LABEL.systemPrompt)
})

test('Diff: after one side ends, the rest folds into one row that opens', async () => {
  const turns = (n: number) => Array.from({ length: n }, (_, i) => ({ turn: i + 1, type: 'tool_call', call: { callId: `c${i}`, name: 'bash', args: { command: 'ls' } } })) as unknown as HarnessEvent[]
  const m = await mounted(duo(), { events: { tr12: turns(3), tr14: turns(8) } })
  m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!.props.onClick(); await settle()
  all(m.find(n => n.props.class === 'open' && textOf(n).includes('tr14'))!.parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!.props.onClick(); await settle()
  const tns = () => all(m.root).filter(n => n.props.class === 'tn').map(textOf)
  const tail = m.find(n => n.tag === 'button' && String(n.props.class).split(' ').includes('tail'))!
  expect(textOf(tail)).toBe(t('diff.tail', { side: 'A', n: 3, other: 'B', total: 8 }))
  expect(tail.props['aria-expanded']).toBe(false)
  expect(tns()).toEqual(['t1', 't2', 't3'])
  // the paths split where A ended: the label still comes, above the tail
  const flat = all(m.root), split = flat.findIndex(n => n.props.class === 'split-label')
  expect(split).toBeGreaterThan(-1)
  expect(split).toBeLessThan(flat.indexOf(tail))
  tail.props.onClick({}); await settle()
  expect(tail.props['aria-expanded']).toBe(true)
  expect(tns()).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
  expect(textOf(m.root)).toContain(t('diff.ended'))
})

test('Diff: a truncated chip says so on hover', async () => {
  const html = await diffHtml(config, [...dEvents, { seq: 1, turn: 1, ts: 0, type: 'tool_result', callId: 'c', name: 'bash', output: 'x', truncated: true }])
  expect(t('diff.truncated')).toBe('output cut: the tool result was truncated')
  expect(html).toMatch(new RegExp(`<span class="chip"[^>]* title="${t('diff.truncated')}"`))
})

test('Diff: the same-path band is neutral (class same) when both sides ran the same path', async () => {
  const run = { round: 1, verdict: 'PASS', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: 'w' }
  const events = [{ seq: 0, turn: 1, ts: 0, type: 'tool_call', call: { callId: 'c', name: 'bash', args: { command: 'ls' } } }]
  const side = { name: 'h', run, events, config: config }
  const html = await renderToString(createSSRApp(Diff, { a: side, b: side }))
  expect(html).toMatch(/<div class="split-label same">/)
})

test('Diff: each turn row is a button that says whether it is open', async () => {
  const run = { round: 1, verdict: 'PASS', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: 'w' }
  const events = [{ seq: 0, turn: 1, ts: 0, type: 'tool_call', call: { callId: 'c', name: 'bash', args: { command: 'ls' } } }]
  const side = { name: 'h', run, events, config: config }
  const html = await renderToString(createSSRApp(Diff, { a: side, b: side }))
  expect(html).toMatch(/<button class="turnrow[^"]*" aria-expanded="false">/)
  expect(html).not.toContain('<div class="turnrow')
  expect(html).toContain('<span class="cell"')
})

test('mount() serves a given result and a run\'s events over the stream stub', async () => {
  const given = { ...result, harnesses: [{ ...result.harnesses[0], name: 'given-name' }] }
  const evs = [{ type: 'llm_request', payload: { model: 'zed-7b' } }, { type: 'done', reason: 'final' }] as unknown as HarnessEvent[]
  const m = await mount({}, false, files, config.backend, { result: given, events: { aabbccdd: evs } })
  await m.open()
  expect(textOf(m.root)).toContain('given-name')
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  expect(m.streams).toContain('/api/runs/aabbccdd/events')
  expect(textOf(m.root)).toContain('zed-7b')
  const b = m.button('New bench')!
  b.focus(); b.scrollIntoView()
  expect(b.calls).toEqual(['focus', 'scrollIntoView'])
  expect((g.document as { activeElement: unknown }).activeElement).toBe(b)
})

test('the open run\'s heading carries why it ended', async () => {
  const evs = [{ type: 'llm_request', turn: 3, payload: { model: 'zed-7b' } }, { type: 'done', reason: 'aborted' }] as unknown as HarnessEvent[]
  const m = await mount({}, false, files, config.backend, { result, events: { aabbccdd: evs } })
  await m.open()
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  expect(textOf(m.root)).toContain(`PASS ${t('end.waitModel', { turn: 3 })}`)
})

// An incomplete bench with no run finished: whether it is alive is the only thing the page can say about it.
const noRuns = { ...result, complete: false, harnesses: [{ ...result.harnesses[0], pass: 0, reasons: {}, runs: [] }] }
const counts = (m: { find: (f: (n: N) => boolean) => N | undefined }) => textOf(m.find(n => n.props.class === 'muted' && /^\d+\/\d+ /.test(textOf(n)))!)
const classes = (n: N) => String(n.props.class).split(' ')

test('no runs and nothing alive: the page says none is in progress', async () => {
  const m = await mount({}, false, files, config.backend, { result: noRuns })
  await m.open()
  expect(textOf(m.root)).toContain(t('bench.noRunIdle'))
  expect(textOf(m.root)).not.toContain(t('bench.round1'))
  expect(counts(m)).toContain(`0/${tn('count.runs', 1)} · ${t('bench.state.idle')} · `)
})

test('a bench this server runs says round 1 is running', async () => {
  const m = await mount({}, false, files, config.backend, { result: noRuns, own: 'b1.json' })
  await m.open()
  expect(textOf(m.root)).toContain(t('bench.round1'))
  expect(textOf(m.root)).not.toContain(t('bench.noRunIdle'))
  expect(counts(m)).toContain(`0/${tn('count.runs', 1)} · ${t('bench.state.running')} · `)
})

test('another bench running here does not make this one alive', async () => {
  const m = await mount({}, false, files, config.backend, { result: noRuns, own: 'other.json' })
  await m.open()
  expect(textOf(m.root)).toContain(t('bench.noRunIdle'))
  expect(textOf(m.root)).not.toContain(t('bench.round1'))
  expect(counts(m)).toContain(t('bench.state.idle'))
})

test('a .part older than the timeout is not live', async () => {
  const started = Date.now() - (60 + 61) * 1000
  const stale = { id: 'dead1', harness: 'tuned', round: 1, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] }
  const m = await mount({}, false, files, config.backend, { result: noRuns, active: stale })
  await m.open()
  expect(all(m.root).some(n => classes(n).includes('live'))).toBe(false)
  expect(counts(m)).toContain(t('bench.state.idle'))
  const head = all(m.root).find(n => n.tag === 'h3' && textOf(n).startsWith('tuned #1'))!
  expect(textOf(head)).toContain(t('bench.staleTrace'))
  expect(textOf(head)).not.toContain('live trace')
})

test('the files list shows a state chip outside the cut model name', async () => {
  const listed = [{ ...files[0], file: 'run.json', complete: false }, { ...files[0], complete: false }, { ...files[0], file: 'halt.json', complete: false, stopped: true }, { ...files[0], file: 'done.json' }]
  const m = await mount({}, false, files, config.backend, { files: listed, own: 'run.json' })
  const card = (f: string) => m.find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes(f))!
  const chip = (f: string) => all(card(f)).find(n => classes(n).includes('chip'))
  expect(textOf(chip('run.json')!)).toBe(t('bench.state.running'))
  expect(textOf(chip('b1.json')!)).toBe(t('bench.state.idle'))
  expect(textOf(chip('halt.json')!)).toBe(t('bench.state.stopped'))
  expect(chip('done.json')).toBeUndefined()
  // The model name is cut with an ellipsis: a chip inside it would be cut away with it.
  for (const f of ['run.json', 'b1.json', 'halt.json']) {
    const cut = all(card(f)).find(n => n.props.title === 'secret-model')!
    expect(all(cut).some(n => classes(n).includes('chip'))).toBe(false)
    expect(textOf(cut)).not.toContain(t('bench.state.idle'))
  }
})

test('Stop bench asks first; no keeps it running', async () => {
  const m = await mount({ '/api/bench/stop': () => new Response(JSON.stringify({ ok: true })) }, false, files, config.backend, { own: 'b1.json' })
  const asked: string[] = []
  globalThis.confirm = (q?: string) => { asked.push(String(q)); return false }
  await m.click('Stop bench')
  expect(asked).toEqual([t('bench.stopConfirm')])
  expect(m.calls).toEqual([])
  expect(m.button('Stop bench')!.props.disabled).toBe(false)
  globalThis.confirm = () => true
  await m.click('Stop bench')
  expect(m.calls).toEqual([{ url: '/api/bench/stop', body: undefined }])
})

test('Start says it needs a harness', async () => {
  const m = await mount({})
  await m.click('New bench')
  expect(textOf(m.root)).toContain(t('bench.needHarness'))
  await m.pick('a')
  expect(textOf(m.root)).not.toContain(t('bench.needHarness'))
})

test('the live row is a live line, not a question', async () => {
  const started = Date.now()
  const live = { id: 'live1', harness: 'tuned', round: 2, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] }
  const m = await mount({}, false, files, config.backend, { result: noRuns, active: live })
  await m.open()
  const row = m.find(n => classes(n).includes('live'))!
  expect(classes(row)).toEqual(['ev', 'live'])
  expect(textOf(row)).toContain(t('bench.silent', { t: '0 s' }))
  expect(counts(m)).toContain(t('bench.state.running'))
})

test('Run bench again waits only while the bench is running: a stale .part does not block it', async () => {
  const at = (started: number) => ({ id: 'r1', harness: 'tuned', round: 1, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] })
  const again = async (started: number) => {
    const m = await mount({}, false, files, config.backend, { result: noRuns, active: at(started) })
    await m.open()
    return m.button('Run bench again')!.props
  }
  const killed = await again(Date.now() - (60 + 61) * 1000)
  expect([killed.disabled, killed.title]).toEqual([false, t('h.again')])
  const fresh = await again(Date.now())
  expect([fresh.disabled, fresh.title]).toEqual([true, t('h.againBusy')])
})

test('a finished run not yet in the JSON is headed as a trace, with no claim about liveness', async () => {
  // Between a run's end and the JSON save (task.check, dispose) the panel is pinned to that run: no `active`, no row for it.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const started = Date.now()
    const live = { id: 'gone1', harness: 'tuned', round: 1, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] }
    let act: unknown = live
    const m = await mount({}, false, files, config.backend, { result: noRuns, events: { gone1: [{ type: 'llm_request', payload: { messages: [] } }] as unknown as HarnessEvent[] } })
    const inner = globalThis.fetch
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const r = await inner(url, init)
      return url.includes('file=') && act ? new Response(JSON.stringify({ ...await r.json(), active: act })) : r
    }) as typeof fetch
    const heading = () => textOf(all(m.root).filter(n => n.tag === 'h3').at(-1)!)
    await m.open()
    expect(heading()).toBe('tuned #1 · live trace')
    act = undefined
    await vi.advanceTimersByTimeAsync(2000); await settle()
    expect(m.streams).toContain('/api/runs/gone1/events')
    expect(heading()).not.toContain(t('bench.staleTrace'))
    expect(heading()).not.toContain('#')
    expect(heading()).toContain('trace')
  } finally { apps.splice(0).forEach(a => a.unmount()); vi.useRealTimers() }
})

test('an error shows at the top of the right pane, before any panel', async () => {
  const m = await mount({}, false, files, config.backend, { result })
  await m.open()
  const fetched = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => url === '/api/harnesses' ? Promise.reject(new Error('boom')) : fetched(url, init)) as typeof fetch
  await m.click('New bench')
  const left = all(m.root).find(n => classes(n).includes('left'))!
  const pane = all(m.root).find(n => classes(n).includes('col') && !classes(n).includes('left'))!
  const first = pane.children[0]
  expect(classes(first)).toContain('err')
  expect(first.props.role).toBe('alert')
  expect(textOf(first)).toBe('boom')
  expect(all(left).filter(n => classes(n).includes('err'))).toHaveLength(0)
})

test('⇄ is named, opens the Diff in view and focuses it, and the table marks side B\'s row', async () => {
  const m = await mounted(duo(), { events: { tr12: [], tr14: [] } })
  m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!.props.onClick(); await settle()
  const swap = all(m.find(n => n.props.class === 'open' && textOf(n).includes('tr14'))!.parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!
  expect(swap.props['aria-label']).toBe('Compare b #1 with the open run')
  const rows = () => all(m.root).filter(n => n.tag === 'tr' && n.parent?.tag === 'tbody')
  expect(rows().some(r => String(r.props.class).split(' ').includes('b'))).toBe(false)
  swap.props.onClick(); await settle()
  const diffRoot = all(m.root).find(n => n.props.class === 'diff')!
  expect(diffRoot.props.tabindex).toBe('-1'); expect(diffRoot.props['aria-label']).toBe('Comparison')
  expect(diffRoot.calls.filter(c => c === 'scrollIntoView')).toHaveLength(1)
  expect((g.document as { activeElement: unknown }).activeElement).toBe(diffRoot)
  expect(rows().filter(r => String(r.props.class).split(' ').includes('b'))).toHaveLength(1)
})

const picker = (m: { find: (f: (n: N) => boolean) => N | undefined }) => m.find(n => n.tag === 'details' && classes(n).includes('bench-picker'))!
const pickerSummary = (m: { find: (f: (n: N) => boolean) => N | undefined }) => textOf(picker(m).children.find(n => n.tag === 'summary')!)
/** An open run card: a card marked `on` outside the bench picker (where the open file's card is `on` too). */
const isOn = (n: N) => classes(n).includes('card') && classes(n).includes('on') && !classes(n.parent!.parent!).includes('bench-picker')
const runHead = (m: { root: N }) => all(m.root).find(n => classes(n).includes('run-head'))
/** Opens tr12 of duo() and compares it with tr14. */
const withDiff = async () => {
  const m = await mounted(duo(), { events: { tr12: [], tr14: [] } })
  m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!.props.onClick(); await settle()
  all(m.find(n => n.props.class === 'open' && textOf(n).includes('tr14'))!.parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!.props.onClick(); await settle()
  return m
}
const diffOpen = (m: { root: N }) => all(m.root).some(n => n.props.class === 'diff')

test('picking a bench closes the picker; its summary reads like a control', async () => {
  const m = await mount({})
  expect(picker(m).props.open).toBe(true)
  expect(pickerSummary(m)).toBe('Benches (1)')
  await m.open()
  expect(picker(m).props.open).toBe(false)
  expect(pickerSummary(m).startsWith('Change bench')).toBe(true)
  expect(pickerSummary(m)).toContain('b1.json')
  // opened by hand: the native toggle tells the page, so the next pick closes it again
  picker(m).props.open = true; picker(m).props.onToggle({ target: { open: true } }); await settle()
  await m.open()
  expect(picker(m).props.open).toBe(false)
})

test('the picker summary is English under uk', async () => {
  lang.value = 'uk'
  try {
    const m = await mount({}, false, Array.from({ length: 5 }, (_, i) => ({ ...files[0], file: `f${i}.json` })))
    expect(pickerSummary(m)).toBe('Benches (5)')
  } finally { lang.value = 'en' }
})

test('Esc on the page closes the Diff first, then the open run', async () => {
  const m = await withDiff()
  const page = m.find(n => classes(n).includes('layout') && classes(n).includes('bench'))!
  const esc = async (target: object = page) => { page.props.onKeydown({ key: 'Escape', target }); await settle() }
  // Esc in a field is the field's (a search box clears itself): the Diff stays
  await esc({ tagName: 'INPUT' })
  expect(diffOpen(m)).toBe(true)
  await esc()
  expect([diffOpen(m), !!runHead(m)]).toEqual([false, true])
  await esc()
  expect([diffOpen(m), !!runHead(m)]).toEqual([false, false])
  expect(all(m.root).some(isOn)).toBe(false)
})

test('after the Diff closes, focus goes to the run heading', async () => {
  const m = await withDiff()
  const doc = g.document as { activeElement: unknown }
  m.find(n => classes(n).includes('layout') && classes(n).includes('bench'))!.props.onKeydown({ key: 'Escape' }); await settle()
  expect(runHead(m)!.props.tabindex).toBe('-1')
  expect(doc.activeElement).toBe(runHead(m))
  // the Diff's own × does the same
  all(m.find(n => n.props.class === 'open' && textOf(n).includes('tr14'))!.parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!.props.onClick(); await settle()
  expect(doc.activeElement).not.toBe(runHead(m))
  all(m.find(n => n.props.class === 'diff')!).find(n => n.tag === 'button' && n.props.title === t('diff.closeTitle'))!.props.onClick(); await settle()
  expect(diffOpen(m)).toBe(false)
  expect(doc.activeElement).toBe(runHead(m))
})

test('a second click on the open card closes it', async () => {
  const m = await mounted(duo(), { events: { tr12: [] } })
  const card = () => m.find(n => n.props.class === 'open' && textOf(n).includes('tr12'))!
  card().props.onClick(); await settle()
  expect(isOn(card().parent!)).toBe(true)
  card().props.onClick(); await settle()
  expect(all(m.root).some(isOn)).toBe(false)
  expect(runHead(m)).toBeUndefined()
  expect(textOf(m.root)).toContain(t('bench.readRuns')) // sel is 'live' again
  card().props.onClick(); await settle()
  expect(isOn(card().parent!)).toBe(true)
})

test('a harness name in the table opens its closed run group and scrolls to it', async () => {
  const m = await mounted(duo())
  const group = m.find(n => n.tag === 'details' && all(n).some(c => c.tag === 'h3' && textOf(c) === 'b · runs'))! as N & { open?: boolean }
  const summary = group.children.find(n => n.tag === 'summary')!
  expect(summary.children.map(n => `${n.tag}.${n.props.class}`)).toEqual(['h3.group'])
  group.open = false // closed by hand
  const name = all(table(m)).find(n => n.tag === 'button' && textOf(n) === 'b')!
  expect(name.props.class).toBe('link')
  name.props.onClick(); await settle()
  expect(group.open).toBe(true)
  expect(group.calls).toContain('scrollIntoView')
  expect(m.find(n => n.tag === 'details' && all(n).some(c => c.tag === 'h3' && textOf(c) === 'a · runs'))!.calls).toEqual([])
})

test('the open run\'s heading is an h3 with its verdict, why it ended, To Workbench and ×', async () => {
  const evs = [{ type: 'llm_request', turn: 3, payload: { model: 'zed-7b' } }, { type: 'done', reason: 'aborted' }] as unknown as HarnessEvent[]
  const sent: unknown[][] = []
  const m = await mount({}, false, files, config.backend, { result, events: { aabbccdd: evs }, props: { onToWorkbench: (...a: unknown[]) => sent.push(a) } })
  await m.open()
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  const head = runHead(m)!
  expect([head.tag, head.props.tabindex]).toEqual(['h3', '-1'])
  const chip = all(head).find(n => classes(n).includes('chip'))!
  expect([classes(chip), textOf(chip)]).toEqual([['chip', 'solid', 'ok'], 'PASS'])
  expect(textOf(head)).toContain(t('end.waitModel', { turn: 3 }))
  const inHead = (f: (n: N) => boolean) => all(head).find(n => n.tag === 'button' && f(n))!
  inHead(n => textOf(n) === 'To Workbench').props.onClick(); await settle()
  expect(sent).toEqual([[config, 'b1.json']])
  inHead(n => n.props['aria-label'] === 'Close run').props.onClick(); await settle()
  expect(runHead(m)).toBeUndefined()
  expect(all(m.root).some(isOn)).toBe(false)
})

test('an open bench run shows its outcome under its head', async () => {
  const evs = [{ type: 'final_check', command: 'npm test', passed: false }, { type: 'done', reason: 'final', text: 'Fixed it\nbye' }] as unknown as HarnessEvent[]
  const m = await mount({}, false, files, config.backend, { result, events: { aabbccdd: evs } })
  await m.open()
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  const o = m.find(n => classes(n).includes('outcome'))!
  expect(textOf(o)).toBe(`${t('run.answer', { text: 'Fixed it' })}${t('run.checkFailed', { cmd: 'npm test' })}`)
})

test('an open bench run that did not end final shows its last reply, not an answer, cut with an ellipsis', async () => {
  const evs = [{ type: 'llm_response', content: 'x'.repeat(200) }, { type: 'done', reason: 'max_turns', turns: 15 }] as unknown as HarnessEvent[]
  const m = await mount({}, false, files, config.backend, { result, events: { aabbccdd: evs } })
  await m.open()
  m.find(n => n.props.class === 'open' && textOf(n).includes('aabbccdd'))!.props.onClick(); await settle()
  expect(textOf(m.find(n => classes(n).includes('outcome'))!)).toBe(t('run.lastReply', { text: `${'x'.repeat(160)}…` }))
})

/** `result` with its one run changed by `run`. */
const oneRun = (run: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ ...result, ...more, harnesses: [{ ...result.harnesses[0], runs: [{ ...result.harnesses[0].runs[0], ...run }] }] })
const runCard = (m: { find: (f: (n: N) => boolean) => N | undefined }, trace: string) => m.find(n => n.props.class === 'open' && textOf(n).includes(trace))!
const benchHead = (m: { find: (f: (n: N) => boolean) => N | undefined }) => m.find(n => n.props.class === 'bench-head')!
const headTitle = (m: { find: (f: (n: N) => boolean) => N | undefined }) => textOf(all(benchHead(m)).find(n => classes(n).includes('task'))!)

test('1 turn · 1 tool call on a card and in the Diff sides', async () => {
  const m = await mounted(oneRun({ turns: 1, toolCalls: 1 }))
  const card = textOf(runCard(m, 'aabbccdd'))
  expect(card).toContain(`${tn('count.turns', 1)} · ${tn('count.calls', 1)} · `)
  expect(card).toContain('1 turn · 1 tool call · ')
  expect(card).not.toMatch(/1 turns|1 tool calls/)
  // more than one stays plural
  expect(textOf(runCard(await mounted(oneRun({ turns: 2, toolCalls: 0 })), 'aabbccdd'))).toContain('2 turns · 0 tool calls · ')
  // dRun has 1 turn and 1 tool call
  expect(await diffHtml(config)).toContain(`final · ${tn('count.turns', 1)} · ${tn('count.calls', 1)} · 0 s`)
  expect(await diffHtml(config)).toContain('final · 1 turn · 1 tool call · 0 s')
})

test('the head title counts harnesses and runs with plurals and names the task', async () => {
  expect(headTitle(await mounted(duo()))).toBe(`t · ${tn('count.harnesses', 2)} × ${tn('count.runs', 2)}`)
  expect(headTitle(await mounted(duo()))).toBe('t · 2 harnesses × 2 runs')
  expect(headTitle(await mounted({ ...result, taskName: 'slug', size: 3 }))).toBe('slug · size 3 · 1 harness × 1 run')
  // an older JSON with no taskName: the task's first line, cut
  const long = { ...result, task: 'Write a function that turns any title into a URL slug\nthen test it' }
  expect(headTitle(await mounted(long))).toBe(`${taskLabel(long)} · 1 harness × 1 run`)
  expect(taskLabel(long)).toBe('Write a function that turns any title i…')
})

test('film mode: the head title hides a model the task names', async () => {
  setFilm(true)
  expect(headTitle(await mounted({ ...result, task: 'ask secret-model to fix it' }))).toBe('ask model to fix it · 1 harness × 1 run')
})

test('the head says "took 18 min"', async () => {
  const m = await mounted(oneRun({ ms: 18 * 60_000 }))
  expect(counts(m)).toBe(`1/${tn('count.runs', 1)} · ${t('bench.took', { t: '18 min' })}`)
  expect(counts(m)).toBe('1/1 run · took 18 min')
  expect(counts(m)).not.toContain(' in')
})

test('the head\'s date is short with the full stamp in its title', async () => {
  const m = await mounted(result)
  const d = new Date(result.date)
  const full = d.toLocaleString(lang.value), short = d.toLocaleString(lang.value, { dateStyle: 'short', timeStyle: 'short' })
  expect(full).not.toBe(short)
  const date = all(benchHead(m)).find(n => n.props.title === full)!
  expect([date.tag, textOf(date)]).toEqual(['span', short])
  expect(textOf(benchHead(m))).not.toContain(full)
  // every · segment of the line is a span of its own, so a segment never wraps inside itself
  const meta = date.parent!
  expect(meta.children.filter(n => n.tag !== '#comment' && n.tag !== '#text').every(n => n.tag === 'span')).toBe(true)
  expect(meta.children.filter(n => n.tag === '#text').every(n => textOf(n).trim() === '·' || textOf(n).trim() === '')).toBe(true)
  expect(readFileSync('web/src/style.css', 'utf8')).toMatch(/\.bench-head \.meta > span \{[^}]*white-space: nowrap/)
})

test('bench-head meta segments are spans with no " · " text', async () => {
  const meta = all(benchHead(await mounted(result))).find(n => classes(n).includes('meta'))!
  expect(meta.children.filter(n => n.tag !== '#comment').every(n => n.tag === 'span')).toBe(true)
  expect(textOf(meta)).not.toContain('·')
})

test('⇄ sits in the card\'s second grid column, beside the run button, never inside it', async () => {
  const two = { ...result, harnesses: [{ ...result.harnesses[0], runs: [...result.harnesses[0].runs, { ...result.harnesses[0].runs[0], round: 2, trace: 'eeff0011' }] }] }
  const m = await mount({}, false, files, config.backend, { result: two }); await m.open()
  const row = (text: string) => m.find(n => n.tag === 'button' && n.props.class === 'open' && textOf(n).includes(text))!
  row('aabbccdd').props.onClick(); await settle()
  const css = readFileSync('web/src/style.css', 'utf8')
  expect(css).toMatch(/\.bench \.runs details > \.card \{[^}]*grid-template-columns: 1fr 28px/)
  expect(css).not.toMatch(/\.bench \.runs \.card \{/) // the picker's file cards keep one column
  expect(css).toMatch(/\.bench \.runs \.actions \{[^}]*grid-column: 2/)
  const card = row('eeff0011').parent!
  const kids = card.children.filter(n => n.tag !== '#comment')
  const actions = kids.find(n => n.props.class === 'actions')!
  expect(kids.indexOf(actions)).toBe(1)
  expect(all(kids[0]).includes(actions)).toBe(false)
})

test('More columns, What the columns mean and CLI output share one table-tools row, under the table', async () => {
  const m = await mounted(result)
  const row = m.find(n => n.props.class === 'table-tools')!
  expect(row.children.map(n => n.tag === 'details' ? textOf(n.children[0]) : textOf(n))).toEqual(['More columns', 'What the columns mean', 'CLI output (copy as text)'])
  const wrap = m.find(n => n.props.class === 'table-wrap')!
  expect(wrap.parent!.children.indexOf(row)).toBeGreaterThan(wrap.parent!.children.indexOf(wrap))
  expect(readFileSync('web/src/style.css', 'utf8')).toMatch(/\.table-tools details\[open\] \{ flex-basis: 100%/)
})

test('the backend kind reads as in the form', async () => {
  const m = await mounted(result)
  const meta = textOf(all(benchHead(m)).find(n => classes(n).includes('meta'))!)
  expect(meta).toContain(`${KIND_LABEL.openai} http://10.1.2.3:8080/v1`)
  expect(meta).not.toMatch(/openai(?!-compatible)/)
  await m.click('New bench')
  const model = textOf(m.find(n => n.tag === 'div' && classes(n).includes('row') && textOf(n).startsWith('Model'))!)
  expect(model).toContain(`${KIND_LABEL.openai} http://10.1.2.3:8080/v1`)
  expect(model).not.toMatch(/openai(?!-compatible)/)
})

test('a failed final run says the check failed', async () => {
  const m = await mounted(oneRun({ verdict: 'FAIL', reason: 'final' }, { complete: true }))
  expect(t('bench.redTests')).toBe('answered, but the check failed')
  expect(textOf(runCard(m, 'aabbccdd'))).toContain(t('bench.redTests'))
  expect(textOf(m.root)).not.toContain('tests are red')
  // not on a run that ended any other way
  expect(textOf(runCard(await mounted(oneRun({ verdict: 'FAIL', reason: 'max_turns' })), 'aabbccdd'))).not.toContain(t('bench.redTests'))
})

test('a run card is named short and described by its details', async () => {
  const m = await mounted(duo())
  const card = runCard(m, 'tr12')
  expect(card.props['aria-label']).toBe(`a #1, PASS, ${tn('count.turns', 2)}, ${dur(100)}`)
  expect(card.props['aria-label']).toBe('a #1, PASS, 2 turns, 0 s')
  const id = card.props['aria-describedby']
  expect(id).toMatch(/^[\w-]+$/)
  const details = all(card).filter(n => n.props.id === id)
  expect(details).toHaveLength(1)
  expect(details[0].tag).toBe('span')
  for (const s of ['2 turns · 1 tool call', 'tr12']) expect(textOf(details[0]), s).toContain(s)
  // one id per card
  const ids = all(m.root).filter(n => n.tag !== 'th' && n.tag !== 'input' && n.props['aria-describedby']).map(n => n.props['aria-describedby'])
  expect(ids).toHaveLength(4)
  expect(new Set(ids).size).toBe(4)
  // the analysis line, spelled out, is part of the details; a card with nothing to say has none
  const cells = { stub: '—', ate: '—', edit: 't4', loop: '—', reread: '—' }
  const inner = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const r = await inner(url, init)
    return url.includes('file=') ? new Response(JSON.stringify({ ...await r.json(), analysis: { tr12: cells, tr14: { ...cells, edit: '—' } } })) : r
  }) as typeof fetch
  await m.open()
  const analysis = (trace: string) => all(runCard(m, trace)).find(n => classes(n).includes('analysis'))
  expect(textOf(analysis('tr12')!)).toBe('turn 4: first edit')
  expect(analysis('tr12')!.props.title).toBe(t('h.analysis'))
  expect(analysis('tr14')).toBeUndefined()
})

test('under uk, a card\'s counts and the head\'s state read in Ukrainian', async () => {
  lang.value = 'uk'
  try {
    const form = (base: string, f: string, n: number) => uk[`${base}.${f}` as Key].replace('{n}', String(n))
    for (const [c, f] of [[1, 'one'], [2, 'few'], [5, 'many'], [21, 'one']] as const) {
      const hs = Array.from({ length: c }, (_, i) => ({ ...result.harnesses[0], name: `h${i}`, runs: [{ ...result.harnesses[0].runs[0], turns: c, toolCalls: c, trace: `tr${i}` }] }))
      const m = await mounted({ ...result, n: c, complete: false, harnesses: hs })
      expect(textOf(runCard(m, 'tr0')), `${c}`).toContain(`${form('count.turns', f, c)} · ${form('count.calls', f, c)} · `)
      expect(headTitle(m), `${c}`).toBe(`t · ${form('count.harnesses', f, c)} × ${form('count.runs', f, c)}`)
      expect(counts(m), `${c}`).toBe(`${c}/${tn('count.runs', c * c)} · ${uk['bench.state.idle']} · ${uk['bench.took'].replace('{t}', dur(c * 100))}`)
    }
    for (const base of ['count.turns', 'count.calls', 'count.harnesses', 'count.runs'])
      expect(new Set(['one', 'few', 'many', 'other'].map(f => uk[`${base}.${f}` as Key])).size, base).toBe(4)
  } finally { lang.value = 'en' }
})

test('under uk, the live row says how far into the timeout in Ukrainian', async () => {
  lang.value = 'uk'
  try {
    const started = Date.now()
    const live = { id: 'live1', harness: 'tuned', round: 2, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] }
    const m = await mount({}, false, files, config.backend, { result: noRuns, active: live })
    await m.open()
    const row = textOf(m.find(n => classes(n).includes('live'))!)
    expect(row).toContain(uk['bench.ofTimeout'].replace('{t}', '').replace('{total}', uk['dur.s'].replace('{s}', '60')))
    expect(row).not.toContain(' of ')
  } finally { lang.value = 'en' }
})

// Final fix wave. A trace id from the bench JSON is never an Object key; focus never drops to the page when its control goes.
const active = () => (g.document as { activeElement: unknown }).activeElement
const focusAt = (n: unknown) => { (g.document as { activeElement: unknown }).activeElement = n }

test('a run whose trace id is an Object key still has its card, with no analysis line; the picker still opens a bench', async () => {
  for (const trace of ['constructor', 'toString', '__proto__']) {
    const two = [...files, { ...files[0], file: 'other.json' }]
    const m = await mount({}, false, two, config.backend, { result: oneRun({ trace }) })
    await m.open()
    expect(textOf(runCard(m, trace)), trace).toContain('PASS')
    expect(all(runCard(m, trace)).some(n => classes(n).includes('analysis')), trace).toBe(false)
    m.find(n => n.props.class === 'open' && textOf(n).includes('other.json'))!.props.onClick(); await settle()
    expect(pickerSummary(m), trace).toBe('Change bench · other.json')
  }
})

test('Diff: a config path that is an Object key (constructor) shows as its path, not as a function', async () => {
  const html = await diffHtml({ ...config, constructor: 1 })
  expect(html).toContain('<code>constructor</code>')
  expect(html).not.toContain('native code')
})

test('a pick moves focus to the picker summary: the card it sat on folds away', async () => {
  const m = await mount({})
  focusAt(null)
  await m.open()
  expect(active()).toBe(picker(m).children.find(n => n.tag === 'summary'))
})

test('closing the open run by ×, by Esc or by its card again moves focus to that run\'s card', async () => {
  const m = await mounted(duo(), { events: { tr12: [] } })
  const card = () => runCard(m, 'tr12')
  const page = m.find(n => classes(n).includes('layout') && classes(n).includes('bench'))!
  const close = {
    '×': () => all(runHead(m)!).find(n => n.props['aria-label'] === 'Close run')!.props.onClick(),
    Esc: () => page.props.onKeydown({ key: 'Escape', target: runHead(m) }),
    card: () => card().props.onClick(),
  }
  for (const [how, f] of Object.entries(close)) {
    card().props.onClick(); await settle()
    expect(runHead(m), how).toBeDefined()
    focusAt(runHead(m))
    f(); await settle()
    expect(runHead(m), how).toBeUndefined()
    expect(active(), how).toBe(card())
  }
})

test('the question takes focus as it comes, named by what it asks; its Cancel gives focus back to the button that asked', async () => {
  const m = await mount({ '/api/bench/again': ask('h1'), '/api/bench/new': ask('h2') })
  const panel = () => m.consent()!.parent!
  await m.open()
  focusAt(m.button('Run bench again'))
  await m.click('Run bench again')
  expect(active()).toBe(panel())
  expect([panel().props.tabindex, panel().props.role, panel().props['aria-labelledby']]).toEqual(['-1', 'region', 'ask-changed ask-what'])
  expect(textOf(m.find(n => n.props.id === 'ask-what')!)).toBe(t('bench.consent'))
  await m.click('Cancel')
  expect(active()).toBe(m.button('Run bench again'))
  // New bench's Start: the question hides the form, and its Cancel brings the form back with focus on that Start
  await m.click('New bench')
  await m.pick('a')
  await m.click('Start')
  expect(active()).toBe(panel())
  await m.click('Cancel')
  expect(m.button('Start')!.props.class).toBe('primary')
  expect(active()).toBe(m.button('Start'))
  // the form's own Cancel takes the form away: focus goes to New bench
  await m.click('Cancel')
  expect(active()).toBe(m.button('New bench'))
})

test('a start in flight keeps its button focusable (aria-disabled, not disabled), and a second press sends nothing', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const m = await mount({ '/api/bench/again': async () => { await gate; return new Response(JSON.stringify({ consent: { text: TEXT, hash: 'h1' } }), { status: 409 }) } })
  await m.open()
  await m.click('Run bench again')
  const b = m.button('Starting…')!
  expect([b.props.disabled, b.props['aria-disabled']]).toEqual([false, true])
  b.props.onClick(); await settle()
  expect(m.calls).toHaveLength(1)
  release(); await settle()
  expect(m.button('Run bench again')!.props['aria-disabled']).toBeUndefined()
  expect(m.consent()).toBeDefined()
})

test('a harness name in the table moves focus to its group\'s summary', async () => {
  const m = await mounted(duo())
  const group = m.find(n => n.tag === 'details' && all(n).some(c => c.tag === 'h3' && textOf(c) === 'b · runs'))!
  all(table(m)).find(n => n.tag === 'button' && textOf(n) === 'b')!.props.onClick(); await settle()
  expect(active()).toBe(group.children.find(n => n.tag === 'summary'))
})

// Final fix wave, minors.
test('a harness with no runs has no run group: no heading over no cards', async () => {
  const m = await mounted(noRuns)
  expect(all(m.root).some(n => n.tag === 'h3' && textOf(n) === 'tuned · runs')).toBe(false)
  const d = duo(), one = await mounted({ ...d, complete: false, harnesses: [d.harnesses[0], { ...d.harnesses[1], pass: 0, reasons: {}, runs: [] }] })
  expect(all(one.root).filter(n => n.tag === 'h3' && classes(n).includes('group')).map(textOf)).toEqual(['a · runs'])
  // its name in the table has no group to go to: plain text, not a link
  const nameCell = (name: string) => all(table(one)).find(n => n.tag === 'td' && textOf(n).trim() === name)!
  expect(all(nameCell('a')).some(n => n.tag === 'button')).toBe(true)
  expect(all(nameCell('b')).some(n => n.tag === 'button')).toBe(false)
})

test('under uk, the trace heading reads live trace and trace in Ukrainian', async () => {
  lang.value = 'uk'
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const started = Date.now()
    let act: unknown = { id: 'gone1', harness: 'tuned', round: 1, started, events: [{ seq: 0, turn: 1, ts: started, type: 'llm_request', payload: { messages: [] } }] }
    const m = await mount({}, false, files, config.backend, { result: noRuns, events: { gone1: [{ type: 'llm_request', payload: { messages: [] } }] as unknown as HarnessEvent[] } })
    const inner = globalThis.fetch
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const r = await inner(url, init)
      return url.includes('file=') && act ? new Response(JSON.stringify({ ...await r.json(), active: act })) : r
    }) as typeof fetch
    const heading = () => textOf(all(m.root).filter(n => n.tag === 'h3').at(-1)!)
    await m.open()
    expect(heading()).toBe(`tuned #1 · ${uk['bench.liveTrace']}`)
    act = undefined
    await vi.advanceTimersByTimeAsync(2000); await settle()
    expect(heading()).toBe(uk['bench.trace'])
  } finally { apps.splice(0).forEach(a => a.unmount()); vi.useRealTimers(); lang.value = 'en' }
})

test('New bench names the key by its env name only when it is one: a pasted key is never printed back', async () => {
  const line = async (apiKeyEnv: string) => {
    const m = await mount({}, false, files, { ...config.backend, apiKeyEnv })
    await m.click('New bench')
    return textOf(m.find(n => n.tag === 'div' && classes(n).includes('row') && textOf(n).startsWith('Model'))!)
  }
  expect(await line('OPENROUTER_API_KEY')).toContain('· key OPENROUTER_API_KEY')
  const pasted = await line('sk-or-v1-0123456789abcdef')
  expect(pasted).not.toContain('sk-or')
  expect(pasted).not.toContain('key ')
})

test('a card\'s analysis line shows a path the model chose with its control characters escaped', async () => {
  const m = await mounted(duo())
  const inner = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const r = await inner(url, init)
    return url.includes('file=') ? new Response(JSON.stringify({ ...await r.json(), analysis: { tr12: { stub: '—', ate: '—', edit: '—', loop: 'src/\u202ea.js ×3 (zero 3)', reread: '—' } } })) : r
  }) as typeof fetch
  await m.open()
  const line = textOf(all(runCard(m, 'tr12')).find(n => classes(n).includes('analysis'))!)
  expect(line).toBe('loop on src/\\u202ea.js: 3 edits (old text not found ×3)')
})

test('under uk a card line reads Ukrainian', async () => {
  lang.value = 'uk'
  try {
    const m = await mounted(duo())
    const inner = globalThis.fetch
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const r = await inner(url, init)
      return url.includes('file=') ? new Response(JSON.stringify({ ...await r.json(), analysis: { tr12: { stub: '—', ate: '—', edit: 't4', loop: 'a.js ×3 (zero 3)', reread: '—' } } })) : r
    }) as typeof fetch
    await m.open()
    expect(textOf(all(runCard(m, 'tr12')).find(n => classes(n).includes('analysis'))!))
      .toBe(`${uk['an.edit'].replace('{turn}', '4')} · ${tn('an.loop', 3, { path: 'a.js', kinds: `${uk['an.kind.zero']} ×3` })}`)
  } finally { lang.value = 'en' }
})

test('film mode: the run button has no workdir title, and the file name after Open latest bench is masked', async () => {
  setFilm(true)
  const m = await mount({}, false, [{ ...files[0], file: 'secret-model-b1.json' }])
  const open = all(m.root).find(n => n.tag === 'button' && textOf(n) === 'Open latest bench')!
  expect(textOf(open.parent!)).toContain('model-b1.json')
  expect(textOf(open.parent!)).not.toContain('secret-model')
  await m.open()
  expect(m.find(n => n.tag === 'button' && textOf(n).includes('aabbccdd'))!.props.title).toBeUndefined()
})

test('film mode: the Diff sides mask a model a row name carries; the Diff root is a named region', async () => {
  setFilm(true)
  const side = { name: 'tuned · secret-model', run: dRun, events: dEvents, config }
  const html = await renderToString(createSSRApp(Diff, { a: side, b: { ...side, name: 'bare · secret-model' } }))
  expect(html).toContain('A · tuned · model #1')
  expect(html).toContain('B · bare · model #1')
  expect(html).not.toContain('secret-model')
  expect(html).toMatch(/<div class="diff"[^>]* role="region"[^>]* aria-label="Comparison"/)
})

/** Under --models: one harness on a model longer than the 64 code points a row name is cut to, and on another. */
const longModel = 'org/' + 'm'.repeat(70)
const onModels = [{ ...files[0], model: [longModel, 'other-model'], rows: [{ name: 'tuned', model: longModel, pass: 1, runs: 1 }, { name: 'tuned', model: 'other-model', pass: 0, runs: 1 }] }]
const fileLine = async () => textOf((await mount({}, false, onModels)).find(n => n.tag === 'button' && n.props.class === 'open')!)

test('a card row under --models joins the harness name and its model', async () => {
  expect(await fileLine()).toContain(`t · tuned · ${longModel} 1/1, tuned · other-model 0/1`)
})

test('film mode: a card row masks a long model whole', async () => {
  setFilm(true)
  const line = await fileLine()
  expect(line).toContain('t · tuned · model 1/1, tuned · model 0/1')
  expect(line).not.toContain('mmm')
})

// The URL: the open bench and run are kept in the query, and an id from it is used only once the server lists it.
test('?bench=b1.json&trace=aabbccdd opens the bench and its run', async () => {
  const m = await mount({}, false, files, config.backend, { search: '?bench=b1.json&trace=aabbccdd&film=0' })
  await settle()
  expect(m.gets).toEqual(['/api/bench?', '/api/bench?file=b1.json'])
  expect(m.streams).toEqual(['/api/runs/aabbccdd/events'])
  expect(textOf(runHead(m)!)).toContain('tuned #1')
  expect(m.location.search).toBe('?bench=b1.json&trace=aabbccdd&film=0')
  // a pin and an unpin by hand: the trace follows
  await m.click('×')
  expect(m.location.search).toBe('?bench=b1.json&film=0')
  runCard(m, 'aabbccdd').props.onClick(); await settle()
  expect(m.location.search).toBe('?bench=b1.json&film=0&trace=aabbccdd')
})

test('?base=2 opens the bench with row 2 as its base; a pick replaces the one on its model; in film mode the URL gets none', async () => {
  const m = await mount({}, false, files, config.backend, { result: fives(5, 4, 0), search: '?bench=b1.json&base=2' })
  await settle()
  expect(names(m)).toContain('vs h2')
  expect(m.location.search).toBe('?bench=b1.json&base=2')
  const radio = (i: number) => all(table(m)).filter(n => n.tag === 'input' && n.props.type === 'radio')[i]
  radio(1).props.onChange(); await settle()
  expect([names(m).includes('vs h1'), m.location.search]).toEqual([true, '?bench=b1.json&base=1'])
  setFilm(true); await settle()
  radio(0).props.onChange(); await settle()
  expect(m.location.search).toBe('?bench=b1.json&base=1')
  // film off again: the bench and the base it has now come back to the address bar
  setFilm(false); await settle()
  expect(m.location.search).toBe('?bench=b1.json&base=0')
})

test('an unlisted bench sends no GET with its file= and an unlisted trace opens no stream', async () => {
  const m = await mount({}, false, files, config.backend, { search: '?bench=zz.json&trace=aabbccdd' })
  await settle()
  expect(m.gets.filter(u => u.includes('file='))).toEqual([])
  expect(m.streams).toEqual([])
  expect(m.location.search).toBe('')
  const n = await mount({}, false, files, config.backend, { search: '?bench=b1.json&trace=deadbeef' })
  await settle()
  expect(n.gets).toEqual(['/api/bench?', '/api/bench?file=b1.json'])
  expect(n.streams).toEqual([])
  expect(n.location.search).toBe('?bench=b1.json')
  // a malformed id is never asked for either
  const o = await mount({}, false, [{ ...files[0], file: '../b1.json' }], config.backend, { search: '?bench=../b1.json' })
  await settle()
  expect(o.gets).toEqual(['/api/bench?'])
})

test('opening Examples leaves bench and trace in the URL', async () => {
  const m = await mount({}, true, files, config.backend, { search: '?bench=b1.json&trace=aabbccdd' })
  await settle()
  expect(m.gets).toEqual(['/api/bench?file=bench-example.json&example=1'])
  expect(m.streams).toEqual([])
  runCard(m, 'aabbccdd').props.onClick(); await settle()
  expect(m.streams).toEqual(['/api/runs/aabbccdd/events?example=1'])
  await m.click('×')
  expect(m.replaced).toEqual([])
  expect(m.location.search).toBe('?bench=b1.json&trace=aabbccdd')
})

test('in film mode the URL gets no bench, and the picker masks a model in a file name', async () => {
  setFilm(true)
  const m = await mount({}, false, [{ ...files[0], file: 'secret-model-b1.json' }], config.backend, { search: '?film=1' })
  expect(textOf(picker(m))).not.toContain('secret-model')
  m.find(n => n.props.class === 'open' && textOf(n).includes('model-b1.json'))!.props.onClick(); await settle()
  expect(m.gets).toContain('/api/bench?file=secret-model-b1.json')
  expect(pickerSummary(m)).toBe('Change bench · model-b1.json')
  expect(textOf(picker(m))).not.toContain('secret-model')
  runCard(m, 'aabbccdd').props.onClick(); await settle()
  expect(m.location.search).toBe('?film=1&trace=aabbccdd')
  expect(m.replaced.join(' ')).not.toContain('bench=')
})

const n3 = { ...result, n: 3 }
const againBox = (m: { root: N }) => all(m.root).find(n => n.tag === 'input' && n.props.id === 'again-n')!
const typeAgain = async (m: { root: N }, v: string) => { const i = againBox(m); i.value = v; i.on.input.forEach(f => f({ target: i })); await settle() }
const openAgain = async (res: unknown = n3, more: Opts = {}) => { const m = await mount({ '/api/bench/again': ask('h1') }, false, files, config.backend, { result: res, ...more }); await m.open(); return m }

test('the line under the head is about the bench\'s own n; what another n could tell sits by the box, only when it differs', async () => {
  const m = await openAgain()
  const own = () => all(m.root).filter(n => n.tag === 'div' && n.props.class === 'hint').map(textOf)
  const says = () => all(m.root).find(n => n.props.id === 'again-says')!
  expect(own()).toContain(tn('bench.nSays.none', 3, { min: 4 }))
  expect(againBox(m).props['aria-describedby']).toBe('again-says')
  expect([textOf(says()), says().props['aria-live']]).toEqual(['', 'polite'])
  await typeAgain(m, '10')
  expect(textOf(says())).toBe(tn('bench.nSays.ends', 10, { gap: 6, all: 7 }))
  expect(own()).toContain(tn('bench.nSays.none', 3, { min: 4 }))
  // the example bench has no box, but its own n is still said
  const ex = await mount({}, true, files, config.backend, { result: n3 }); await ex.open()
  expect(all(ex.root).filter(n => n.tag === 'div' && n.props.class === 'hint').map(textOf)).toContain(tn('bench.nSays.none', 3, { min: 4 }))
})

test('the box starts at the bench\'s n; Run bench again sends n only when it differs', async () => {
  const m = await openAgain()
  expect([againBox(m).props.min, againBox(m).props.max, Number(againBox(m).value)]).toEqual(['1', '50', 3])
  await m.click('Run bench again')
  expect(m.calls[0].body).toEqual({ file: 'b1.json' })
  await typeAgain(m, '7')
  await m.click('Run bench again')
  expect(m.calls[1].body).toEqual({ file: 'b1.json', n: 7 })
})

test('a Run bench again refusal that comes back after New bench opened goes to the page\'s banner, not under the hidden head', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const m = await mount({ '/api/bench/again': async () => { await gate; return new Response(JSON.stringify({ error: 'preflight: no answer' }), { status: 502 }) } }, false, files)
  await m.open()
  await m.click('Run bench again')
  await m.click('New bench')
  release(); await settle()
  const said = all(m.root).filter(n => n.props.role === 'alert' && textOf(n))
  expect(said.map(textOf)).toEqual(['preflight: no answer'])
  expect(classes(said[0])).not.toContain('again-err')
})

test('opening another bench takes the refusal of the one before away, even at the same n', async () => {
  const bad = () => new Response(JSON.stringify({ errors: ['b1.json changed on disk'] }), { status: 400 })
  const m = await mount({ '/api/bench/again': bad }, false, [files[0], { ...files[0], file: 'b2.json' }])
  await m.open()
  await m.click('Run bench again')
  expect(all(m.root).filter(n => n.props.role === 'alert' && textOf(n)).map(textOf)).toEqual(['b1.json changed on disk'])
  m.find(n => n.props.onClick && textOf(n).includes('b2.json') && !textOf(n).includes('b1.json'))!.props.onClick(); await settle()
  expect(all(m.root).filter(n => n.props.role === 'alert' && textOf(n))).toEqual([])
})

test('a box outside 1-50 is said wrong beside it and Run bench again waits, with no trip to the server', async () => {
  const m = await openAgain()
  const says = () => all(m.root).find(n => n.props.id === 'again-says')!
  for (const v of ['0', '51', '', '2.5']) {
    await typeAgain(m, v)
    expect([textOf(says()), says().props.class, againBox(m).props['aria-invalid']], v).toEqual([t('bench.nRange'), 'err', true])
    expect(m.button('Run bench again')!.props.disabled, v).toBe(true)
  }
  await typeAgain(m, '7')
  expect([says().props.class, againBox(m).props['aria-invalid'], m.button('Run bench again')!.props.disabled]).toEqual(['hint', undefined, false])
  expect(m.calls).toEqual([])
})

test('changing n drops the question', async () => {
  const m = await openAgain()
  await m.click('Run bench again')
  expect(m.consent()).toBeDefined()
  await typeAgain(m, '4')
  expect(m.consent()).toBeUndefined()
})

test('an n-100 bench runs again without n', async () => {
  const m = await openAgain({ ...result, n: 100 })
  await m.click('Run bench again')
  expect(m.calls[0].body).toEqual({ file: 'b1.json' })
})

test('opening another bench resets the box', async () => {
  const m = await openAgain()
  await typeAgain(m, '9')
  await m.open()
  expect(Number(againBox(m).value)).toBe(3)
})

test('a poll that brings a new result object with the same n keeps an edited box and its pending question', async () => {
  const live = { id: 'l1', harness: 'tuned', round: 1, started: Date.now(), events: [] }
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const m = await openAgain({ ...n3, complete: false }, { active: live })
    await m.click('Run bench again')
    await typeAgain(m, '8')
    await m.click('Run bench again')
    expect(m.consent()).toBeDefined()
    const polled = m.gets.length
    await vi.advanceTimersByTimeAsync(2500)
    expect(m.gets.length).toBeGreaterThan(polled)
    expect(Number(againBox(m).value)).toBe(8)
    expect(m.consent()).toBeDefined()
  } finally { vi.useRealTimers() }
})

const warnOf = (m: { find: (f: (n: N) => boolean) => N | undefined }) => m.find(n => classes(n).includes('warn') && classes(n).includes('block'))
const mvCode = (m: { root: N }) => all(m.root).find(n => n.tag === 'code' && textOf(n).startsWith('mv -n'))
/** Pins `trace` over a stream that never opens: the page reads a closed stream as a killed run. */
async function pinFailing(m: { find: (f: (n: N) => boolean) => N | undefined }, trace: string) {
  globalThis.EventSource = class { static CLOSED = 2; readyState = 2; onmessage?: unknown; onerror?: () => void; constructor() { Promise.resolve().then(() => this.onerror?.()) }
    addEventListener() {} close() {} } as unknown as typeof EventSource
  runCard(m, trace).props.onClick(); await settle()
}
const ended = (more: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => oneRun(run, { n: 2, complete: false, ...more })

test('an ended bench shows "Ended at 1 of 2 runs" and that again starts a new file; a stopped one too', async () => {
  const idle = await mounted(ended())
  expect(textOf(warnOf(idle)!)).toBe(tn('bench.endedAt', 2, { done: 1 }))
  expect(textOf(warnOf(idle)!)).toBe('Ended at 1 of 2 runs; nothing is running it now. Run bench again starts a new file.')
  expect(textOf(warnOf(await mounted(ended({ stopped: true })))!)).toBe(tn('bench.endedAt', 2, { done: 1 }))
  // running, and done, say nothing of the kind
  expect(warnOf(await mounted(ended(), { own: 'b1.json' }))).toBeUndefined()
  expect(warnOf(await mounted(ended({ complete: true })))).toBeUndefined()
})

test('the picker chip and the head use the same word', async () => {
  const listed = [{ ...files[0], complete: false }]
  const m = await mount({}, false, files, config.backend, { files: listed, result: ended() })
  await m.open()
  const chip = all(m.find(n => n.tag === 'button' && n.props.class === 'open')!).find(n => classes(n).includes('chip'))!
  expect(textOf(chip)).toBe(t('bench.state.idle'))
  expect(t('bench.state.idle')).toBe('not finished')
  expect(counts(m)).toContain(t('bench.state.idle'))
  expect(Object.keys(uk)).not.toContain('bench.state.incomplete')
})

test('the head\'s h2 is the file name; the task line holds the counts', async () => {
  const m = await mounted({ ...result, task: 'Write a slug function\nthen test it' })
  const h2 = all(benchHead(m)).find(n => n.tag === 'h2')!
  expect(textOf(h2)).toBe('b1.json')
  const line = all(benchHead(m)).find(n => classes(n).includes('task'))!
  expect(textOf(line)).toBe('Write a slug function · 1 harness × 1 run')
  expect(line.props.title).toBe('Write a slug function\\u000athen test it')
})

test('film mode: the head\'s task line title hides a model the task names', async () => {
  setFilm(true)
  const m = await mounted({ ...result, task: 'ask secret-model to fix it' })
  expect(all(benchHead(m)).find(n => classes(n).includes('task'))!.props.title).toBe('ask model to fix it')
})

test('PASS cards print no final; a FAIL one does', async () => {
  const pass = textOf(runCard(await mounted(oneRun({})), 'aabbccdd'))
  expect(pass).not.toContain('final')
  expect(pass).toContain('PASS')
  expect(textOf(runCard(await mounted(oneRun({ verdict: 'FAIL' })), 'aabbccdd'))).toContain('final')
})

test('a run at the timeout reads aborted (timeout); an earlier one reads aborted', async () => {
  const at = textOf(runCard(await mounted(oneRun({ verdict: 'FAIL', reason: 'aborted', ms: 60_000 })), 'aabbccdd'))
  expect(at).toContain('aborted (timeout)')
  const early = textOf(runCard(await mounted(oneRun({ verdict: 'FAIL', reason: 'aborted', ms: 59_999 })), 'aabbccdd'))
  expect(early).toContain('aborted')
  expect(early).not.toContain('(timeout)')
})

test('an idle bench with a safe id shows mv -n …, and Copy puts it on the clipboard', async () => {
  const written: string[] = []
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: (s: string) => { written.push(s); return Promise.resolve() } } }, configurable: true })
  try {
    const m = await mounted(ended())
    await pinFailing(m, 'aabbccdd')
    expect(textOf(m.root)).toContain('runs/aabbccdd.jsonl.part')
    expect(textOf(mvCode(m)!)).toBe('mv -n runs/aabbccdd.jsonl.part runs/aabbccdd.jsonl')
    expect(t('bench.killed', { msg: '', id: 'x' })).toContain('serve')
    m.button('Copy')!.props.onClick(); await settle()
    expect(written).toEqual(['mv -n runs/aabbccdd.jsonl.part runs/aabbccdd.jsonl'])
    // a stopped bench too
    const s = await mounted(ended({ stopped: true }))
    await pinFailing(s, 'aabbccdd')
    expect(mvCode(s)).toBeDefined()
  } finally { delete (globalThis as { navigator?: unknown }).navigator }
})

test('while the bench runs, a failed stream shows no command', async () => {
  const m = await mounted(ended(), { own: 'b1.json' })
  await pinFailing(m, 'aabbccdd')
  expect(all(m.root).some(n => n.props.role === 'alert')).toBe(true)
  expect(mvCode(m)).toBeUndefined()
  expect(m.button('Copy')).toBeUndefined()
})

test('ids "a;b", "a/b", "../x", "-rf" show no command', async () => {
  for (const id of ['a;b', 'a/b', '../x', '-rf', 'a..b', 'x'.repeat(65)]) {
    const m = await mounted(ended({}, { trace: id }))
    await pinFailing(m, id)
    expect(all(m.root).some(n => n.props.role === 'alert'), id).toBe(true)
    expect(mvCode(m), id).toBeUndefined()
  }
})

test('pinning another run clears the command', async () => {
  const two = { ...result, n: 2, complete: false, harnesses: [{ ...result.harnesses[0], runs: [result.harnesses[0].runs[0], { ...result.harnesses[0].runs[0], round: 2, trace: 'eeff0011' }] }] }
  const m = await mounted(two)
  await pinFailing(m, 'aabbccdd')
  expect(mvCode(m)).toBeDefined()
  globalThis.EventSource = class { static CLOSED = 2; readyState = 1; addEventListener() {} close() {} } as unknown as typeof EventSource
  runCard(m, 'eeff0011').props.onClick(); await settle()
  expect(mvCode(m)).toBeUndefined()
})

test('Hide runs folds the Bench list and says so; in film mode opening a bench folds it', async () => {
  const m = await mount({})
  const fold = () => m.find(n => n.tag === 'button' && n.props.class === 'fold')!
  const layout = () => m.find(n => String(n.props.class ?? '').startsWith('layout'))!
  expect(textOf(fold())).toBe('Hide runs'); expect(fold().props['aria-expanded']).toBe(true)
  await m.open()
  expect(String(layout().props.class)).not.toContain('folded')
  fold().props.onClick(); await settle()
  expect(textOf(fold())).toBe('Show runs'); expect(fold().props['aria-expanded']).toBe(false); expect(String(layout().props.class)).toContain('folded')
  fold().props.onClick(); await settle()
  expect(String(layout().props.class)).not.toContain('folded')
  film.value = true
  try {
    const f = await mount({}, false, files, config.backend, { search: '?film=1' })
    await f.open()
    expect(String(f.find(n => String(n.props.class ?? '').startsWith('layout'))!.props.class)).toContain('folded')
    expect(textOf(f.find(n => n.tag === 'button' && n.props.class === 'fold')!)).toBe('Show runs')
  } finally { film.value = false }
})

const filmOff = async (m: { replaced: string[] }) => { film.value = true; await settle(); m.replaced.length = 0; film.value = false; await settle() }
test('film off with a bench open writes bench= back; with none open or on an example, nothing', async () => {
  const m = await mount({}); await m.open(); await filmOff(m)
  expect(m.replaced).toEqual(['?bench=b1.json'])
  apps.pop()!.unmount() // an earlier Bench would answer the same film switch
  const none = await mount({}); await filmOff(none); expect(none.replaced).toEqual([]); apps.pop()!.unmount()
  const ex = await mount({}, true); await ex.open(); await filmOff(ex); expect(ex.replaced).toEqual([])
})

test('a deactivated Bench writes nothing when film goes off; coming back catches the address up', async () => {
  const m = await mount({}) // only for the page globals and its recording history
  apps.pop()!.unmount()
  const show = ref(true), root = node('root2')
  const app = createApp({ setup: () => () => h(KeepAlive, null, [show.value ? h(Bench, { backend: config.backend, example: false }) : h('div')]) })
  apps.push(app); app.mount(root); await settle()
  all(root).find(n => n.props.onClick && textOf(n).includes('b1.json'))!.props.onClick(); await settle()
  show.value = false; await settle()
  await filmOff(m)
  expect(m.replaced).toEqual([])
  film.value = true; await settle()
  show.value = true; await settle(); m.replaced.length = 0
  film.value = false; await settle()
  expect(m.replaced).toEqual(['?bench=b1.json'])
})

test('every bench th is described by a dd that exists; Skip to results lands on the table wrap, folded or not', async () => {
  const m = await mounted(duo())
  const ids = all(m.root).filter(n => n.tag === 'dd').map(n => n.props.id)
  expect(ids.length).toBeGreaterThan(0)
  for (const th of heads(m)) expect(ids, textOf(th)).toContain(th.props['aria-describedby'])
  const skip = m.find(n => n.tag === 'a' && n.props.class === 'skip')!
  expect(textOf(skip)).toBe('Skip to results'); expect(skip.props.href).toBe('#results')
  expect(m.find(n => n.props.id === 'results')!.props.class).toContain('table-wrap')
  m.find(n => n.props.class === 'fold')!.props.onClick(); await settle()
  expect(m.find(n => n.props.id === 'results')).toBeDefined()
  expect(m.find(n => n.tag === 'aside')!.props['aria-label']).toBe('Benches and runs'); expect(m.find(n => n.tag === 'main')).toBeDefined()
})

test('only a harness name in New bench keeps to one line; its description and other check labels wrap', () => {
  const css = readFileSync('web/src/style.css', 'utf8')
  expect(css).not.toMatch(/label\.check \{[^}]*white-space: nowrap/)
  expect(css).toMatch(/\.new-bench label\.check > span:not\(\.muted\) \{[^}]*white-space: nowrap/)
})

test('New bench is a view of its own: the open bench waits hidden under it; Cancel, Esc or a pick in the list leaves it', async () => {
  const m = await mounted(fives(5, 0))
  const page = m.find(n => classes(n).includes('layout') && classes(n).includes('bench'))!
  const benchShown = () => !!m.button('Run bench again') && !!m.find(n => n.props.id === 'results')
  expect(benchShown()).toBe(true)
  await m.click('New bench')
  expect(benchShown()).toBe(false)
  expect(m.find(n => n.tag === 'h2' && textOf(n) === 'New bench')).toBeDefined()
  await m.click('Cancel')
  expect(benchShown()).toBe(true)
  await m.click('New bench')
  page.props.onKeydown({ key: 'Escape', target: { tagName: 'BUTTON' } }); await settle()
  expect(benchShown()).toBe(true); expect(m.button('New bench')!.props['aria-expanded']).toBe(false)
  await m.click('New bench')
  runCard(m, 't00').props.onClick(); await settle()
  expect(benchShown()).toBe(true)
  expect(m.find(n => n.tag === 'h3' && classes(n).includes('run-head'))).toBeDefined()
})

test('the answer is a sentence under the header; the again box has a visible label; App\'s id lands on the main pane', async () => {
  const m = await mount({}, false, files, config.backend, { result: fives(5, 4, 0), props: { id: 'content', tabindex: '-1' } })
  await m.open()
  const p = m.find(n => n.tag === 'p' && n.props.class === 'verdict')!
  expect(textOf(p)).toBe('h2 (p 0.008) passes less often than h0. h1 is not told apart from h0.') // the vs cells: lower · p 0.008, not told apart
  const label = m.find(n => n.tag === 'label' && n.props.for === 'again-n')!
  expect(textOf(label)).toBe('runs per harness')
  expect(all(m.root).filter(n => n.props.id === 'content').map(n => n.tag)).toEqual(['main'])
  expect(classes(m.find(n => n.props.id === 'content')!)).toContain('col')
})

test('with New bench open, ⇄ on a card leaves it for the Diff, the open run\'s own card brings that run back, Esc on a box closes it', async () => {
  const m = await mounted(duo(), { events: { tr12: [], tr14: [] } })
  const card = (tr: string) => m.find(n => n.props.class === 'open' && textOf(n).includes(tr))!
  const page = m.find(n => classes(n).includes('layout') && classes(n).includes('bench'))!
  expect(page.props.tabindex).toBe('-1') // a click on blank space keeps focus in the page, so Esc reaches it
  card('tr12').props.onClick(); await settle()
  await m.click('New bench')
  expect(m.find(n => n.tag === 'a' && n.props.href === '#results')).toBeUndefined() // its target is hidden
  card('tr12').props.onClick(); await settle()
  expect(m.button('New bench')!.props['aria-expanded']).toBe(false)
  expect(runHead(m)).toBeDefined() // back, not closed
  await m.click('New bench')
  all(card('tr14').parent!).find(n => n.tag === 'button' && textOf(n) === '⇄')!.props.onClick(); await settle()
  expect(m.button('New bench')!.props['aria-expanded']).toBe(false)
  expect(all(m.root).find(n => n.props.class === 'diff')).toBeDefined()
  await m.click('New bench')
  page.props.onKeydown({ key: 'Escape', target: { tagName: 'INPUT', type: 'checkbox' } }); await settle()
  expect(m.button('New bench')!.props['aria-expanded']).toBe(false)
  await m.click('New bench')
  page.props.onKeydown({ key: 'Escape', target: { tagName: 'INPUT', type: 'search' } }); await settle() // a search box's Esc is its own
  expect(m.button('New bench')!.props['aria-expanded']).toBe(true)
})
