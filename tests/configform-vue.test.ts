import { test, expect } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
// @ts-expect-error -- vue SFC, no .d.ts; typechecked separately by vue-tsc
import ConfigForm from '../web/src/ConfigForm.vue'
import { t } from '../web/src/i18n'
import type { HarnessConfig } from '../src/core/config.js'
import { DEFAULT_PROMPTED_TEMPLATE, DEFAULT_PARSE_ERROR_HINT } from '../src/core/prompts.js'
import { harness } from './helpers.js'

// An ollama/prompted harness: the form renders more knobs for it than for the shared default.
const base = harness({
  backend: { kind: 'ollama', baseUrl: 'http://localhost:11434', model: 'qwen3:8b', numCtx: 8192, temperature: 0.2 },
  toolCalls: { mode: 'prompted', format: 'json', enforceSchema: true, promptedTemplate: '{{tools}}', parseErrorHint: 'h' },
})
const render = (c: HarnessConfig, models: string[] = []) =>
  renderToString(createSSRApp(ConfigForm, { modelValue: c, models, modelsError: '', harnessNames: [] }))

/** The textarea's rendered content, with SSR's entity escaping undone. */
function mcpBox(html: string): string {
  const m = /MCP servers[\s\S]*?<textarea[^>]*>([\s\S]*?)<\/textarea>/.exec(html)
  if (!m) throw new Error('no MCP servers textarea in the rendered form')
  return m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

test('a harness with mcpServers shows the count and round-trips through the textarea', async () => {
  const mcpServers = { fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'], tools: ['read_text_file'] } }
  const html = await render({ ...base, mcpServers })
  expect(html).toContain('MCP servers (1)')
  expect(JSON.parse(mcpBox(html))).toEqual(mcpServers)
})

test('a harness without mcpServers shows an empty box, not "{}" or "undefined"', async () => {
  const html = await render(base)
  expect(html).toContain('MCP servers (0)')
  expect(mcpBox(html)).toBe('')
})

test('the guard checkbox reflects the flag and the label is English', async () => {
  const box = (html: string) => {
    const m = /<input type="checkbox"([^>]*)>\s*refuse to edit a file that has not been read/.exec(html)
    if (!m) throw new Error('no read-before-edit checkbox in the rendered form')
    return m[1]
  }
  expect(box(await render(base))).not.toContain('checked')
  expect(box(await render({ ...base, tools: { ...base.tools, requireReadBeforeEdit: true } }))).toContain('checked')
})

/**
 * The UI, the CLI and the README are English. Two components were written in Ukrainian and shipped
 * that way for three iterations before anyone looked; catch the next one at the commit, not the demo.
 */
test('no non-English text ships in the source', async () => {
  const { readFile } = await import('node:fs/promises')
  const { execFileSync } = await import('node:child_process')
  const root = new URL('..', import.meta.url).pathname
  const files = execFileSync('git', ['ls-files', 'src', 'web/src', 'tests'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean)
    .filter(f => f !== 'web/src/uk.ts') // Ukrainian on purpose: the Ukrainian catalog
  const offenders: string[] = []
  for (const f of files) {
    const text = await readFile(new URL(`../${f}`, import.meta.url), 'utf8')
    text.split('\n').forEach((line, i) => {
      if ([...line].some(ch => ch.codePointAt(0)! >= 0x400 && ch.codePointAt(0)! <= 0x4ff)) offenders.push(`${f}:${i + 1}`)
    })
  }
  expect(offenders).toEqual([])
})

test('max_tokens shows the harness value, and an empty box when the harness has no cap', async () => {
  expect(await render({ ...base, backend: { ...base.backend, maxTokens: 1024 } })).toMatch(/max_tokens<\/label><input[^>]*?[^>]*value="1024"/)
  expect(await render(base)).toMatch(/max_tokens<\/label><input[^>]*?[^>]*value=""/)
})

test('the optional loop knobs show the harness values, 0 included, and empty boxes when the harness has none', async () => {
  const on = await render({ ...base, loop: { maxTurns: 20, maxRepeats: 0, repeatTemperature: 0.7, repeatThinkTokens: 2048, freshContext: 2, untilBash: 'node --test' } })
  for (const [label, value] of [['max repeats', '0'], ['repeat temperature', '0.7'], ['repeat think tokens', '2048'], ['fresh context', '2'], ['until bash', 'node --test']])
    expect(on).toMatch(new RegExp(`${label}</label><input[^>]*?[^>]*value="${value}"`))
  const off = await render(base)
  for (const label of ['max repeats', 'repeat temperature', 'repeat think tokens', 'fresh context', 'until bash'])
    expect(off).toMatch(new RegExp(`${label}</label><input[^>]*?[^>]*value=""`))
})

// SSR writes the bound value on the select itself; in a browser Vue sets it as the DOM property once the options exist.
const formatSelect = (html: string) => /<select[^>]*value="(\w+)"><option value="json">/.exec(html)?.[1]

test('a prompted harness without toolCalls.format shows json, and rendering it does not write the key', async () => {
  const { format: _, ...toolCalls } = base.toolCalls
  const c = { ...base, toolCalls } as HarnessConfig
  expect(formatSelect(await render(c))).toBe('json')
  expect('format' in c.toolCalls).toBe(false)
  expect(formatSelect(await render({ ...base, toolCalls: { ...base.toolCalls, format: 'hermes' } }))).toBe('hermes')
})

test('think shows the harness value: on, off, and — when the harness sends nothing; rendering does not write the key', async () => {
  const selected = (html: string) => /think<\/label><select[^>]*? value="(\w*)">/.exec(html)?.[1]
  expect(selected(await render(base))).toBe('')
  expect('think' in base.backend).toBe(false)
  expect(selected(await render({ ...base, backend: { ...base.backend, think: false } }))).toBe('off')
  expect(selected(await render({ ...base, backend: { ...base.backend, think: true } }))).toBe('on')
})

test('the edit-miss escalation box shows the value, and an empty box for a harness without it', async () => {
  const on = await render({ ...base, tools: { ...base.tools, editMissEscalation: 3 } })
  expect(on).toMatch(/edit misses before a re-read note<\/label><input[^>]*? type="number" min="1" value="3"/)
  const off = await render(base)
  expect(off).toMatch(/edit misses before a re-read note<\/label><input[^>]*? type="number" min="1" value=""/)
})

test('tools.bashEnv shows as a read-only line with the names, and not at all when absent', async () => {
  const html = await render({ ...base, tools: { ...base.tools, bashEnv: ['GITHUB_TOKEN', 'TZ'] } })
  expect(html).toContain('bash gets from your environment: GITHUB_TOKEN, TZ')
  expect(await render(base)).not.toContain('bash gets from your environment')
})

test('the key env box shows the name, and the line under the backend says where the key goes; nothing without a key or for a name validation refuses', async () => {
  const keyed = { ...base, backend: { kind: 'openai' as const, baseUrl: 'https://openrouter.ai/api/v1', model: 'm', temperature: 0, apiKeyEnv: 'OPENROUTER_API_KEY' } }
  const html = await render(keyed)
  expect(html).toContain('value="OPENROUTER_API_KEY"')
  expect(html).toContain('the key in OPENROUTER_API_KEY goes to openrouter.ai')
  expect(await render(base)).not.toContain('the key in')
  expect(await render({ ...keyed, backend: { ...keyed.backend, apiKeyEnv: 'sk-or-v1-pasted-by-mistake' } })).not.toContain('the key in')
  expect(await render({ ...keyed, backend: { ...keyed.backend, baseUrl: '' } })).not.toContain('the key in')
})

test('with a key and no models listed, the form says the list waits for the refresh button, because that request carries the key; without a key, or once there are models, it says nothing', async () => {
  const keyed = { ...base, backend: { kind: 'openai' as const, baseUrl: 'https://openrouter.ai/api/v1', model: 'm', temperature: 0, apiKeyEnv: 'OPENROUTER_API_KEY' } }
  const asks = 'to list the models: that request carries the key'
  const html = await render(keyed, [])
  expect(html).toContain('press '); expect(html).toContain(asks)
  expect(await render(keyed, ['m'])).not.toContain(asks)
  expect(await render(base, [])).not.toContain(asks)
})

const anthropic = { ...base, backend: { kind: 'anthropic' as const, baseUrl: 'https://api.anthropic.com/v1', model: 'claude-x', temperature: 0.2, maxTokens: 1024, apiKeyEnv: 'ANTHROPIC_API_KEY' } }
const withInfo = (c: HarnessConfig, modelInfo: unknown) =>
  renderToString(createSSRApp(ConfigForm, { modelValue: c, models: [], modelsError: '', harnessNames: [], modelInfo }))

test('the backend select offers anthropic, and rendering a harness of that kind neither writes nor removes a key', async () => {
  const c = structuredClone(anthropic)
  const html = await render(c)
  expect(html).toMatch(/<option value="anthropic"[^>]*>anthropic \(native\)<\/option>/)
  expect(c).toEqual(anthropic)
})

test('a knob the model does not take is a disabled box with a hint and where that was said; the value stays in the harness', async () => {
  const c = structuredClone({ ...anthropic, loop: { ...anthropic.loop, repeatTemperature: 0.7 } })
  const html = await withInfo(c, { takes: { temperature: false }, takesFrom: 'Anthropic API 2026-10-21' })
  expect(html).toMatch(/temp<\/label><input[^>]*?[^>]*disabled/)
  expect(html).toMatch(/repeat temperature<\/label><input[^>]*?[^>]*disabled/)
  expect(html).not.toMatch(/max_tokens<\/label><input[^>]*?[^>]*disabled/)
  expect(html).toContain('this knob is not available for this model')
  expect(html).toContain('Anthropic API 2026-10-21')
  expect(c.backend.temperature).toBe(0.2)
  const free = await withInfo(c, undefined)
  expect(free).not.toMatch(/temp<\/label><input[^>]*?[^>]*disabled/)
  expect(free).not.toContain('not available for this model')
})


test('context boxes: show the harness values, and empty boxes when the harness sets no limit', async () => {
  const none = { ...base } as any; delete none.context
  expect(await render(none)).toMatch(/max tool output chars<\/label><input[^>]*?[^>]*value=""/)
  expect(await render(none)).toMatch(/budget tokens<\/label><input[^>]*?[^>]*value=""/)
  const set = { ...base, context: { maxToolOutputChars: 50, budgetTokens: 60 } } as HarnessConfig
  expect(await render(set)).toMatch(/max tool output chars[^<]*<\/label><input[^>]*?[^>]*value="50"/)
  expect(await render(set)).toMatch(/budget tokens[^<]*<\/label><input[^>]*?[^>]*value="60"/)
})

test('the rarer knobs sit inside one <details> that counts the ones set; the common ones stay outside', async () => {
  const c = { ...base, tools: { ...base.tools, bashTimeoutS: 60 }, context: { maxToolOutputChars: 4000 }, toolCalls: { ...base.toolCalls, promptedTemplate: DEFAULT_PROMPTED_TEMPLATE, parseErrorHint: DEFAULT_PARSE_ERROR_HINT }, loop: { maxTurns: 20, maxRepeats: 3, untilBash: 'node --test' } }
  const html = await render(c)
  expect(html).toContain('Advanced · 3 set')
  const [outside, inside] = html.split(/<summary[^>]*>Advanced/)
  for (const t of ['bash timeout, s', 'MCP servers', 'prompted template', 'max tool output chars', 'budget tokens', 'max repeats', 'fresh context', 'repeat temperature', 'repeat think tokens', 'until bash', 'read_file max bytes', 'bash max bytes', 'edit misses', 'refuse to edit'])
    expect(inside).toContain(t)
  for (const t of ['temp</label>', 'num_ctx', 'max_tokens', 'think</label>', 'System prompt', 'Model family', 'ask before running bash', 'max turns', 'enforce schema'])
    expect(outside).toContain(t)
  expect(await render({ ...c, tools: base.tools, loop: { maxTurns: 15 } })).toMatch(/Advanced<\/summary>/)
})

test('a locked repeat knob inside Advanced shows the lock hint there too', async () => {
  const html = await render(base)
  expect(html.split(/<summary[^>]*>Advanced/)[1]).not.toContain('not available for this model')
  const locked = await renderToString(createSSRApp(ConfigForm, { modelValue: base, models: [], modelsError: '', harnessNames: [], modelInfo: { takes: { temperature: false } } }))
  expect(locked.split(/<summary[^>]*>Advanced/)[1]).toContain('not available for this model')
})

test('film mode hides the harness description, which often names the model', async () => {
  expect(await render({ ...base, description: 'qwen3 on Ollama' })).toContain('<div class="hint film-hide">qwen3 on Ollama</div>')
})

test('reasoning select: options, the set value, locked only by the model, and still open on a kind that cannot take it', async () => {
  const oa = { ...base, backend: { ...base.backend, kind: 'openai' as const, reasoningEffort: 'medium' as const } }
  const html = await render(oa)
  expect(html).toMatch(/reasoning<\/label><select[^>]*? value="medium"[^>]*><option value="">—<\/option><!--\[--><option>low<\/option><option>medium<\/option><option>high<\/option><!--\]--><\/select>/)
  expect(html).not.toMatch(/reasoning<\/label><select[^>]*?[^>]*disabled/)
  const off = await withInfo(oa, { takes: { reasoningEffort: false } })
  expect(off).toMatch(/reasoning<\/label><select[^>]*?[^>]*disabled/)
  expect(off.match(/class="hint">[^<]*/g)!.join()).toContain('reasoning')
  expect(await render(base)).toMatch(/reasoning<\/label><select[^>]*?[^>]*disabled/) // an ollama harness without the field cannot pick one
  const stale = await render({ ...base, backend: { ...base.backend, reasoningEffort: 'low' as const } })
  expect(stale).not.toMatch(/reasoning<\/label><select[^>]*?[^>]*disabled/)
})

test('Advanced has read_file ranges and notes checkboxes that reflect the config', async () => {
  const html = await render(base)
  const inside = html.split(/<summary[^>]*>Advanced/)[1]
  expect(inside).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*> read_file line ranges \(start\/end\)/)
  expect(inside).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*> notes from earlier runs/)
  const on = (await render({ ...base, tools: { ...base.tools, readRanges: true }, notes: { enabled: true, maxTokens: 500 } })).split(/<summary[^>]*>Advanced/)[1]
  expect(on).toMatch(/<input type="checkbox"[^>]*checked[^>]*> read_file line ranges/)
  expect(on).toMatch(/<input type="checkbox"[^>]*checked[^>]*> notes from earlier runs/)
})

test('every input, select and textarea of the form has a name', async () => {
  const html = await render(base, ['qwen3:8b'])
  const ids = new Set<string>(), forIds = new Set<string>(), controls: { attrs: string; inLabel: boolean }[] = []
  let depth = 0
  for (const m of html.matchAll(/<label\b([^>]*)>|<\/label>|<(?:input|select|textarea)\b([^>]*)>/g)) {
    if (m[0] === '</label>') depth--
    else if (m[0].startsWith('<label')) { depth++; const f = /\bfor="([^"]*)"/.exec(m[1]); if (f) forIds.add(f[1]) }
    else controls.push({ attrs: m[2], inLabel: depth > 0 })
  }
  controls.forEach(c => { const id = /\bid="([^"]*)"/.exec(c.attrs); if (id) ids.add(id[1]) })
  const nameless = controls.filter(c => {
    const id = /\bid="([^"]*)"/.exec(c.attrs)?.[1]
    return !(c.inLabel || /\baria-label="[^"]+"/.test(c.attrs) || (id && forIds.has(id)))
  })
  expect(controls.length).toBeGreaterThan(30)
  expect(nameless.map(c => c.attrs)).toEqual([])
  expect(ids.size).toBe(controls.filter(c => /\bid="/.test(c.attrs)).length) // ids are unique
})

test('the label + field grid is the harness form\'s alone: every such rule sits under .cfg, which only ConfigForm carries', async () => {
  const { readFileSync } = await import('node:fs')
  const rules = readFileSync('web/src/style.css', 'utf8').split('\n').filter(l => /label \+ (input|select)/.test(l))
  expect(rules.length).toBeGreaterThan(0)
  expect(rules.filter(l => !l.startsWith('.cfg '))).toEqual([])
  expect(await render(base)).toMatch(/^<div class="cfg">/)
  expect(readFileSync('web/src/Evolve.vue', 'utf8')).not.toContain('cfg')
})

test('an empty model list shows no select, and the Model label names the id box', async () => {
  const none = await render(base)
  expect(none).not.toContain('<select id="model-pick"')
  expect(none).toMatch(/<input type="text" id="model-pick"/)
  const some = await render(base, ['a'])
  expect(some).toContain('<select id="model-pick"')
  expect(some).not.toMatch(/<input[^>]*id="model-pick"/)
})

test('Advanced has Tools and Loop · repeats sub-heads', async () => {
  const html = await render(base)
  const adv = html.indexOf('class="adv"')
  expect(html.indexOf('>Tools</div>', adv)).toBeGreaterThan(adv)
  expect(html.indexOf('>Loop · repeats</div>', adv)).toBeGreaterThan(html.indexOf('>Tools</div>', adv))
})

test('section headings carry .section; Advanced is a .adv group with its own Loop · repeats heading before max repeats, after budget tokens', async () => {
  const html = await render(base)
  for (const name of ['Harness', 'Backend', 'Model', 'System prompt', 'Model family', 'Tools', 'Tool calls', 'Loop'])
    expect(html, name).toMatch(new RegExp(`<(label|div)[^>]*class="[^"]*\\bsection\\b[^"]*"[^>]*>(<span[^>]*>)?${name}<`)) // `<`, not a space: "Model" must not pass on "Model family"
  const adv = html.indexOf('class="adv"')
  const loop = html.indexOf('>Loop · repeats</div>', adv)
  const budget = html.indexOf('budget tokens')
  expect(adv).toBeGreaterThan(-1)
  expect(budget).toBeGreaterThan(adv)
  expect(loop).toBeGreaterThan(budget)
  expect(html.indexOf('max repeats')).toBeGreaterThan(loop)
  expect(html.indexOf('</details>', html.indexOf('until bash'))).toBeGreaterThan(html.indexOf('until bash'))
})

test('the refresh button is named', async () => {
  const html = await render(base)
  expect(html).toMatch(/<button[^>]*aria-label="Refresh model list"[^>]*title="Refresh model list"[^>]*>↻<\/button>/)
})

test('the Model label carries film-hide', async () => {
  expect(await render(base)).toMatch(/<label class="section film-hide" for="model-pick"[^>]*>Model<\/label>/)
})
