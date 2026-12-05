import { test, expect, afterEach } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import App from '../web/src/App.vue'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import Bench from '../web/src/Bench.vue'
import { NEW_HARNESS } from '../web/src/advanced'
import { lang, initialLang, readLang, setLang, langName, t, tn, en, type Key } from '../web/src/i18n'
import { uk } from '../web/src/uk'
import { keyNote, type HarnessConfig } from '../src/core/config.js'
import { knobsOff } from '../src/core/knobs.js'
import { autoApproves } from '../src/core/bench.js'
import type { ServerInfo } from '../src/core/backends/types.js'
import { harness } from './helpers.js'

afterEach(() => { lang.value = 'en' })

test('tests render English: the page never reads the browser language by itself', () => expect(lang.value).toBe('en'))

test('initialLang: a stored en or uk wins; anything else falls back to the browser; uk-* is uk, the rest en', () => {
  expect(initialLang('en', 'uk-UA')).toBe('en')
  expect(initialLang('uk', 'en-US')).toBe('uk')
  for (const s of [null, undefined, '', 'de', 'UK', '"uk"']) expect(initialLang(s, 'uk-UA')).toBe('uk')
  expect(initialLang(null, 'UK')).toBe('uk')
  for (const n of ['en-US', 'ru-RU', undefined]) expect(initialLang(null, n)).toBe('en')
})

test('the choice survives a reload; a storage that throws switches anyway and reads as nothing', () => {
  const m = new Map<string, string>()
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
  setLang('uk', s)
  expect(lang.value).toBe('uk'); expect(m.get('lhb.lang')).toBe('uk')
  expect(initialLang(readLang(s), 'en-US')).toBe('uk')
  const bad = { getItem: (): string | null => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
  expect(() => setLang('en', bad)).not.toThrow()
  expect(lang.value).toBe('en'); expect(readLang(bad)).toBeNull()
})

test('Settings: a native dialog with one radio per language, each named in its own language, the current one checked', async () => {
  const html = await renderToString(createSSRApp(App))
  expect(html).toMatch(/<dialog[^>]*>/)
  expect(html).toMatch(/<input type="radio" name="lang" value="en"[^>]*checked/)
  expect(html).toContain(langName('en')); expect(html).toContain(langName('uk'))
  lang.value = 'uk'
  const uk = await renderToString(createSSRApp(App))
  expect(uk).toMatch(/value="uk"[^>]*checked/)
  for (const w of ['Settings', 'Language', 'Close']) expect(uk).toContain(w)
  expect(uk).toMatch(/<dialog[^>]*aria-labelledby="settings-title"/); expect(uk).toContain('id="settings-title"')
  expect(uk).toMatch(/value="uk"[^>]*autofocus/); expect(uk).not.toMatch(/value="en"[^>]*autofocus/)
})

test('uk.ts uses the ASCII apostrophe only', async () => {
  const { readFileSync } = await import('node:fs')
  expect(readFileSync(new URL('../web/src/uk.ts', import.meta.url), 'utf8')).not.toContain('\u02bc')
})

const plain = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '')

test('t fills {params}; a {name} with no param stays as written', () => {
  expect(t('bench.modelFrom', { model: 'qwen' })).toBe("the Workbench form's: qwen")
  expect(t('bench.modelFrom')).toBe("the Workbench form's: {model}")
})

test('Start here keeps its buttons inside the sentence, word for word as before', async () => {
  const html = plain(await renderToString(createSSRApp(App)))
  expect(html).toContain('Open an example run: <button class="link">PASS</button> and <button class="link">FAIL</button> — no model needed.')
  expect(html).toContain('Open the <button class="link">example bench</button>: the PASS table, intervals, ⇄ Diff.')
})

test('the empty Bench page keeps its <code> and its button inside the sentence', async () => {
  const html = plain(await renderToString(createSSRApp(Bench, { backend: NEW_HARNESS.backend, example: false })))
  expect(html).toContain('no benches yet: run <code>llm-harness-builder bench</code> or New bench, or open the <button class="link">Example bench</button>')
  expect(html).toContain('this page reads only <code>runs/*.json</code> — a bench written with <code>--out</code> elsewhere will not show up here')
})

test('no v-html and no innerHTML in the page source: translated text never becomes markup', async () => {
  const { readFile } = await import('node:fs/promises')
  const { execFileSync } = await import('node:child_process')
  const root = new URL('..', import.meta.url).pathname
  const files = execFileSync('git', ['ls-files', 'web/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  for (const f of files) expect(await readFile(new URL(`../${f}`, import.meta.url), 'utf8'), f).not.toMatch(/v-html|innerHTML/)
})

const hintKeys = (Object.keys(en) as Key[]).filter(k => k.startsWith('h.'))

test('all 58 hover hints have both sides, with the same line breaks', () => {
  expect(hintKeys).toHaveLength(58)
  for (const k of hintKeys) {
    expect(uk[k], k).toBeTruthy()
    expect(en[k].split('\n').length, k).toBe(uk[k]!.split('\n').length)
  }
})

test('a hint keeps its key names, commands and product names: every Latin word of the uk side is in the en side', () => {
  for (const k of hintKeys) for (const w of (uk[k]!.match(/[A-Za-z_][\w./<>{}]*/g) ?? []).map(w => w.replace(/\.+$/, ''))) expect(en[k], `${k}: ${w}`).toContain(w)
})

test('uk and en have exactly the same keys', () => expect(Object.keys(uk).sort()).toEqual(Object.keys(en).sort()))

test('every {placeholder} of a key is in both languages', () => {
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
  for (const k of Object.keys(en) as Key[]) expect(ph(uk[k]), k).toEqual(ph(en[k]))
})

test('under uk, Start here and a hint read in Ukrainian; buttons and labels stay English', async () => {
  lang.value = 'uk'
  const html = plain(await renderToString(createSSRApp(App)))
  expect(html).toContain('Start here'); expect(html).toContain(uk['start.lede'])
  expect(html).toContain(`title="${uk['h.task']}">Task</label>`)
  expect(html).toContain('<button class="link">PASS</button>')
  expect(html).toContain('>Run</button>')
})

test('t falls back to English for a key the current language lacks, and still fills its {params}', () => {
  const u = uk as Partial<Record<Key, string>>, saved = u['bench.modelFrom']
  delete u['bench.modelFrom']
  try {
    lang.value = 'uk'
    expect(t('bench.modelFrom', { model: 'qwen' })).toBe("the Workbench form's: qwen")
  } finally { u['bench.modelFrom'] = saved }
})

test('tn: English one/other; Ukrainian one/few/many on 1, 2, 5, 11, 21', () => {
  expect([0, 1, 2].map(n => tn('diff.knobs', n))).toEqual(['config: 0 knobs differ', 'config: 1 knob differs', 'config: 2 knobs differ'])
  lang.value = 'uk'
  const f = (form: 'one' | 'few' | 'many', n: number) => uk[`diff.knobs.${form}`].replace('{n}', String(n))
  expect([1, 2, 5, 11, 21].map(n => tn('diff.knobs', n))).toEqual([f('one', 1), f('few', 2), f('many', 5), f('many', 11), f('one', 21)])
  expect([22, 25, 0].map(n => tn('diff.knobs', n))).toEqual([f('few', 22), f('many', 25), f('many', 0)])
})

test('tn fills params beside {n}', () => expect(tn('bench.runsWarn', 3, { task: 'pool' })).toContain('3 runs of pool'))

/** Plural groups added by the UI-critique tasks; each later task appends its own. */
const NEW_GROUPS = ['bench.runsWarn', 'bench.nSays.none', 'bench.nSays.only', 'bench.nSays.all', 'bench.nSays.ends', 'bench.vs.needs', 'ctx.dropped', 'bench.endedAt', 'an.loop', 'count.tools', 'count.messages', 'count.subagents', 'count.lines'] as const
test('NEW_GROUPS under uk: all four keys exist, tn at 1, 2, 5, 21 renders .one, .few, .many, .one filled, and .one !== .many', () => {
  lang.value = 'uk'
  for (const g of NEW_GROUPS) {
    for (const f of ['one', 'few', 'many', 'other']) expect(uk[`${g}.${f}` as Key], `${g}.${f}`).toBeTruthy()
    const fill = (f: 'one' | 'few' | 'many', n: number) => uk[`${g}.${f}` as Key].replaceAll('{n}', String(n)).replace('{task}', 'pool')
    expect([1, 2, 5, 21].map(n => tn(g, n, { task: 'pool' }))).toEqual([fill('one', 1), fill('few', 2), fill('many', 5), fill('one', 21)])
    expect(uk[`${g}.one` as Key]).not.toBe(uk[`${g}.many` as Key])
  }
})

test("the page's own copies of CLI lines read, in English, exactly as the CLI prints them", () => {
  expect(t('bench.autoApproves')).toBe(autoApproves('bench'))
  expect(t('form.keyNote', { env: 'X_API_KEY', host: '127.0.0.1:8080' })).toBe(keyNote({ apiKeyEnv: 'X_API_KEY', baseUrl: 'http://127.0.0.1:8080/v1' }))
  const h = harness() // native, tools on, model 'fake-model'
  const cases: [HarnessConfig, ServerInfo | undefined][] = [
    [h, { takes: { tools: false }, takesFrom: 'src' }],
    [h, { takes: { tools: false } }],
    [{ ...h, toolCalls: { ...h.toolCalls, mode: 'prompted', enforceSchema: true } }, { takes: { responseSchema: false }, takesFrom: 'src' }],
    [{ ...h, backend: { ...h.backend, kind: 'anthropic' } }, undefined],
  ]
  for (const [c, info] of cases) {
    const r = knobsOff(c, info)
    expect(t(`refuse.${r.refuseKind!}`, { model: 'fake-model', from: info?.takesFrom ? ` (${info.takesFrom})` : '' })).toBe(r.refuse)
  }
})

test('each doc twin has the same headings level by level, and its first line links to the other', async () => {
  const { readFileSync } = await import('node:fs')
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  const levels = (f: string) => read(f).split('\n').filter(l => /^#+ /.test(l)).map(l => l.match(/^#+/)![0])
  for (const [a, b] of [['README.md', 'README.uk.md'], ['docs/honest-notes.md', 'docs/honest-notes.uk.md'], ['docs/curator.md', 'docs/curator.uk.md'],
    ['docs/cli.md', 'docs/cli.uk.md'], ['docs/configuration.md', 'docs/configuration.uk.md'], ['docs/mcp-and-hooks.md', 'docs/mcp-and-hooks.uk.md'], ['docs/recording.md', 'docs/recording.uk.md'], ['docs/web-ui.md', 'docs/web-ui.uk.md'], ['docs/install.md', 'docs/install.uk.md'], ['docs/development.md', 'docs/development.uk.md']]) {
    expect(levels(b), b).toEqual(levels(a))
    expect(read(a).split('\n')[0]).toContain(`(${b.split('/').at(-1)})`)
    expect(read(b).split('\n')[0]).toContain(`(${a.split('/').at(-1)})`)
  }
  expect(read('README.uk.md')).not.toContain('(docs/honest-notes.md')
})

// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import Groups from '../web/src/Groups.vue'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import ReqDiffView from '../web/src/ReqDiff.vue'
import { MAX_DIFF_LINES } from '../web/src/reqDiffs'

const rdiff = (added: string[], appended = 0) => ({ system: { added, removed: [] }, tools: { added: [], removed: [], changed: [] }, messages: { appended }, params: [] })

test('under uk, Groups reads in Ukrainian', async () => {
  lang.value = 'uk'
  const html = plain(await renderToString(createSSRApp(Groups, { names: { models: [], urls: [] }, a: [{ id: 'a1', events: [] }], b: [{ id: 'b1', events: [] }] })))
  expect(html).toContain(uk['groups.hint']); expect(html).toContain(uk['groups.waiting'])
  const e = { seq: 0, turn: 1, ts: 0, type: 'llm_request', payload: { model: 'm', messages: [{ role: 'user', content: 'x' }] } }
  const same = plain(await renderToString(createSSRApp(Groups, { names: { models: [], urls: [] }, a: [{ id: 'a1', events: [e] }], b: [{ id: 'b1', events: [e] }] })))
  expect(same).toContain(uk['groups.none']); expect(same).toContain(uk['groups.empty'])
})

test('under uk, ReqDiff reads in Ukrainian', async () => {
  lang.value = 'uk'
  const draw = async (d: ReturnType<typeof rdiff>) => plain(await renderToString(createSSRApp(ReqDiffView, { diff: d, title: 't' })))
  expect(await draw(rdiff([]))).toContain(uk['reqdiff.noChange'])
  expect(await draw(rdiff([], 3))).toContain(uk['reqdiff.appended'].replace('{n}', '3'))
  const forms = new Set<string>()
  for (const [n, k] of [[1, 'one'], [2, 'few'], [5, 'many'], [21, 'one']] as const) {
    const html = await draw(rdiff(Array.from({ length: MAX_DIFF_LINES + n }, (_, i) => `l${i}`)))
    const want = uk[`diff.more.${k}`].replace('{n}', String(n))
    expect(html).toContain(want); forms.add(uk[`diff.more.${k}`])
  }
  expect(forms.size).toBe(3)
  expect(new Set(['one', 'few', 'many', 'other'].map(k => uk[`diff.more.${k}` as keyof typeof uk]))).toHaveProperty('size', 4)
})
