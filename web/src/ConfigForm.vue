<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import type { HarnessConfig, ServerInfo } from './api'
import { PRESETS, FAMILIES, applyFamily, DEFAULT_PROMPTED_TEMPLATE, DEFAULT_PARSE_ERROR_HINT } from '../../src/core/prompts'
import { TOOL_NAMES, REASONING_EFFORTS, keyNote, type ReasoningEffort } from '../../src/core/config'
import { t, T, type Key } from './i18n'
import { advancedSet } from './advanced'
import { KIND_LABEL } from './runInfo'

const config = defineModel<HarnessConfig>({ required: true })
const modelPick = ref<HTMLElement | null>(null), modelBox = ref<HTMLElement | null>(null)
/** `saved`: the name the last Save as wrote, '' since a load; `saving`: a Save as is on its way; `error`: why the last Save as or load failed. */
const props = withDefaults(defineProps<{ models: string[]; modelsError: '' | { k: Key; message: string }; harnessNames: string[]; modelInfo?: ServerInfo; loaded?: string; dirty?: boolean; saved?: string; saving?: boolean; error?: string }>(), { loaded: '', dirty: false, saved: '', saving: false, error: '' })
const emit = defineEmits<{ refreshModels: []; load: [name: string]; saveAs: [name: string] }>()
/** Focus goes to the model: the list when the server gave one, else the box to type an id in. */
defineExpose({ focusModel: () => (props.models.length ? modelPick : modelBox).value?.focus() })
/** The select is a menu, not a state: its value snaps back to '' (the first option names what is loaded), so the same pick fires again. */
const loadPicked = (el: HTMLSelectElement) => { const name = el.value; el.value = ''; emit('load', name) }

/** The focused control's own title, kept in view under the fold of a long form. */
const hint = ref('')
/** The foot sticks over the bottom of the column: once it shows the hint, a control it would cover moves up above it.
 *  Measured after the render, since the hint's length sets the foot's height. Keyboard focus only (and text boxes): a
 *  click focuses on mousedown, and a control moved before mouseup would lose the click. */
const foot = ref<HTMLElement | null>(null)
async function showHint(el: HTMLElement) {
  hint.value = el.title ?? ''
  await nextTick()
  const f = foot.value, col = f?.closest?.('.col') // ?.(): the tests' renderer has no closest
  if (!f || !col || !hint.value || !el.matches(':focus-visible')) return
  const over = el.getBoundingClientRect().bottom + 8 - f.getBoundingClientRect().top
  if (over > 0) col.scrollTop += over
}
const saveName = ref(config.value.name)
watch(() => config.value.name, n => (saveName.value = n))
/** Text a knob cannot take: the value stays, the box goes back to it, and the form says so (a silent drop looks like it worked).
 *  One message at a time, said where the box is: under the top knobs, or at the end of Advanced. */
const invalid = ref(''); const invalidAdv = ref(false)
function reject(el: HTMLInputElement, knob: string, kept: unknown) {
  const text = el.value
  el.value = kept === undefined ? '' : String(kept)
  invalid.value = t('form.invalid', { knob, text, kept: kept === undefined ? 'empty' : String(kept) })
  invalidAdv.value = !!el.closest?.('.adv')
}
/** Empty is "default/absent" and always accepted; a number box holding unparseable text reports '' with badInput, which is text, not empty. */
function take<V>(el: HTMLInputElement, knob: string, kept: unknown, parse: (text: string) => V | undefined, set: (v: V | undefined) => void) {
  if (el.value.trim() === '' && !el.validity?.badInput) { invalid.value = ''; set(undefined); return }
  const v = parse(el.value)
  if (v === undefined) return reject(el, knob, kept)
  invalid.value = ''; set(v)
}
/** A decimal comma is a decimal point; temperature always has a value, so an empty box just goes back to it. */
function setTemp(el: HTMLInputElement) {
  const kept = config.value.backend.temperature
  if (el.value.trim() === '' && !el.validity?.badInput) { el.value = String(kept); invalid.value = ''; return }
  take(el, 'temp', kept, v => { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : undefined }, n => (config.value.backend.temperature = n!))
}
/** A knob the model does not take cannot be turned; its value stays in the harness, so another model gets it back.
 *  Same pairs as knobsOff: the repeat knobs go with what they change. */
const off = (k: 'temperature' | 'maxTokens' | 'think' | 'reasoningEffort') => props.modelInfo?.takes?.[k] === false
const lockedThinkTokens = () => off('think') || off('maxTokens')
const locked = () => [off('temperature') && 'temp', off('maxTokens') && 'max_tokens', off('think') && 'think', off('reasoningEffort') && 'reasoning'].filter(Boolean).join(', ')
const lockedRepeat = () => off('temperature') || lockedThinkTokens()
const advN = computed(() => advancedSet(config.value))
/** Open or closed is the reader's, kept across reloads; storage may be absent or throw (private window). */
const advOpen = (() => { try { return localStorage.getItem('lhb.advanced') === '1' } catch { return false } })()
const saveAdv = (open: boolean) => { try { localStorage.setItem('lhb.advanced', open ? '1' : '0') } catch { /* not kept */ } }
const ollamaViaV1 = () => config.value.backend.kind === 'openai' && /:11434/.test(config.value.backend.baseUrl)
/** The last preset or family button: what it was and the config either side of it, so Undo can put the old one back. */
const swap = ref<{ what: string; preset?: true; before: HarnessConfig; after: HarnessConfig; changes?: { k: Key; p?: Record<string, string> }[] }>()
/** What that button did, said under its own row of buttons, where the click was. */
const receipt = computed(() => { const s = swap.value; return !s ? '' : s.changes ? `${s.what}: ${s.changes.length ? s.changes.map(c => t(c.k, c.p)).join('; ') : t('form.familyNone')}` : t('form.presetReplaced', { k: s.what }) })
const lastLine = (p: string) => p.trimEnd().split('\n').at(-1)!.trim()
const copy = (c: HarnessConfig): HarnessConfig => JSON.parse(JSON.stringify(c))
function applyPreset(k: keyof typeof PRESETS) {
  const before = copy(config.value), after = copy(config.value)
  after.systemPrompt = PRESETS[k]
  if (!after.toolCalls.promptedTemplate) after.toolCalls.promptedTemplate = DEFAULT_PROMPTED_TEMPLATE
  if (!after.toolCalls.parseErrorHint) after.toolCalls.parseErrorHint = DEFAULT_PARSE_ERROR_HINT
  config.value = after
  // A family's own last line (/no_think…) goes with the prompt it was on: say so, as the family button does.
  const old = lastLine(before.systemPrompt)
  const lost = Object.values(FAMILIES).some(f => f.systemSuffix && f.systemSuffix === old) && lastLine(after.systemPrompt) !== old
  swap.value = { what: k, preset: true, before, after, ...(lost && { changes: [{ k: 'form.promptReplaced' as Key }, { k: 'family.removed' as Key, p: { line: old } }] }) }
}
function undo() { if (swap.value) config.value = swap.value.before }
function family(k: keyof typeof FAMILIES) {
  const before = copy(config.value), a = before, b = applyFamily(a, k), suffix = FAMILIES[k].systemSuffix
  type Change = { k: Key; p?: Record<string, string> }
  const ch = (k: Key, p?: Change['p']): Change => ({ k, p })
  const changes = [
    a.toolCalls.mode !== b.toolCalls.mode && ch('family.mode', { a: a.toolCalls.mode, b: b.toolCalls.mode }),
    b.toolCalls.mode === 'prompted' && (a.toolCalls.format ?? 'json') !== b.toolCalls.format && ch('family.format', { a: a.toolCalls.format ?? 'json', b: b.toolCalls.format! }),
    a.toolCalls.promptedTemplate !== b.toolCalls.promptedTemplate && ch('family.template'),
    a.toolCalls.parseErrorHint !== b.toolCalls.parseErrorHint && ch('family.hint'),
    lastLine(a.systemPrompt) !== lastLine(b.systemPrompt) && (suffix && lastLine(b.systemPrompt) === suffix ? ch('family.added', { line: suffix }) : ch('family.removed', { line: lastLine(a.systemPrompt) })),
  ].filter((c): c is Change => !!c)
  config.value = b
  swap.value = { what: k, before, after: b, changes }
}
const hermes = () => config.value.toolCalls.format === 'hermes'
function toggleTool(n: HarnessConfig['tools']['enabled'][number]) {
  const set = new Set(config.value.tools.enabled)
  set.has(n) ? set.delete(n) : set.add(n)
  config.value.tools.enabled = TOOL_NAMES.filter(t => set.has(t))
}
/** Absent, not false or '', when off or empty: v-model would stamp `false` into every harness saved from the UI and make
 *  configDiff show `undefined vs false` against older runs, and an empty or useless box would save a value the validator
 *  refuses. Same reason mcpServers is deleted. */
function put<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined) {
  if (v === undefined) Reflect.deleteProperty(o, k)
  else o[k] = v
}
const posInt = (text: string) => { const n = Number(text); return Number.isInteger(n) && n > 0 ? n : undefined }
const toggleGuard = (on: boolean) => put(config.value.tools, 'requireReadBeforeEdit', on || undefined)
const setMaxTokens = (el: HTMLInputElement) => take(el, 'max_tokens', config.value.backend.maxTokens, posInt, v => put(config.value.backend, 'maxTokens', v))
/** Empty keeps the built-in limit. */
const setToolLimit = (k: 'readMaxBytes' | 'bashMaxBytes' | 'bashTimeoutS', el: HTMLInputElement) => take(el, k, config.value.tools[k], posInt, v => put(config.value.tools, k, v))
/** Same rule for the context limits; an emptied section goes too. */
function setContext(k: 'maxToolOutputChars' | 'budgetTokens', el: HTMLInputElement) {
  const min = k === 'budgetTokens' ? 0 : 1
  take(el, k, config.value.context?.[k], text => { const n = Number(text); return Number.isInteger(n) && n >= min ? n : undefined }, v => {
    const cx = config.value.context ??= {}
    put(cx, k, v)
    if (!Object.keys(cx).length) delete config.value.context
  })
}
/** Three states, and the first is no key at all: absent, nothing about thinking is sent. */
const setThink = (text: string) => put(config.value.backend, 'think', text === '' ? undefined : text === 'on')
/** Empty removes the key, so nothing is sent; any other text is one of the three efforts the select offers. */
const setReasoning = (text: string) => put(config.value.backend, 'reasoningEffort', (text || undefined) as ReasoningEffort | undefined)
/** Checked turns the section on keeping its budget; unchecked turns it off and keeps the budget for the next check. */
const toggleNotes = (on: boolean) => { config.value.notes = { enabled: on, maxTokens: config.value.notes?.maxTokens ?? 1000 } }
/** An empty box removes the key: the backend is keyless again, as before. */
const setKeyEnv = (text: string) => put(config.value.backend, 'apiKeyEnv', text.trim() || undefined)
/** Where the key goes; nothing for a name or a URL validation would refuse, so a key pasted as a name is never shown. */
const keyLine = () => keyNote(config.value.backend) && t('form.keyNote', { env: config.value.backend.apiKeyEnv!, host: new URL(config.value.backend.baseUrl).host })

/** The optional loop knobs: what a value may be is validateConfig's to say, its message names the knob and what it needs. */
const finite = (text: string) => text.trim() && Number.isFinite(Number(text)) ? Number(text) : undefined
const setLoop = (k: 'maxRepeats' | 'repeatTemperature' | 'repeatThinkTokens' | 'freshContext', el: HTMLInputElement) => take(el, k, config.value.loop[k], finite, v => put(config.value.loop, k, v))
const setEscalation = (el: HTMLInputElement) => take(el, 'editMissEscalation', config.value.tools.editMissEscalation, finite, v => put(config.value.tools, 'editMissEscalation', v))
const setUntilBash = (text: string) => put(config.value.loop, 'untilBash', text.trim() ? text : undefined)

const fmtMcp = (m: HarnessConfig['mcpServers']) => (m && Object.keys(m).length ? JSON.stringify(m, null, 2) : '')
const mcpText = ref(fmtMcp(config.value.mcpServers))
/** Lifted to App: it disables Run as well as Save as, so the two never disagree. */
const mcpErr = defineModel<string>('mcpError', { default: '' })
const mcpCount = () => Object.keys(config.value.mcpServers ?? {}).length
// Not deep: fires when App replaces the whole config (load, a family button), never while typing here. A rejection was about the old one.
watch(config, c => { mcpText.value = fmtMcp(c.mcpServers); mcpErr.value = ''; invalid.value = ''; if (c !== swap.value?.after) swap.value = undefined })
// Deep: Undo only reverts the button's own change, so it leaves on the first edit after it (same object = an in-place edit).
watch(config, (c, old) => { if (c === old || c !== swap.value?.after) swap.value = undefined }, { deep: true })
/** Empty box means no servers at all, so a harness without MCP saves byte-for-byte as before. */
function editMcp(text: string) {
  mcpText.value = text
  const t = text.trim()
  if (!t || t === '{}') { delete config.value.mcpServers; mcpErr.value = ''; return }
  try {
    const v = JSON.parse(t)
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('expected an object of server name -> { command, args?, tools? }')
    config.value.mcpServers = v
    mcpErr.value = ''
  } catch (e) { mcpErr.value = (e as Error).message } // last valid value stays in the config; Run and Save as are disabled meanwhile
}
/** ⌘S / Ctrl+S is Save as while the form is on screen; the browser's Save Page never opens for it. `code`: the S key on any layout. */
function onKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !(e.code === 'KeyS' || e.key.toLowerCase() === 's')) return
  e.preventDefault()
  if (e.repeat || props.saving || mcpErr.value) return
  // The box being typed in commits first, as the blur of a click on Save as would; focus stays. A text box only: a checkbox
  // or a select has had its change already, and another would flip a tool.
  const el = globalThis.document?.activeElement as HTMLInputElement | null | undefined
  if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio'].includes(el.type)))) el.dispatchEvent(new Event('change', { bubbles: true }))
  emit('saveAs', saveName.value)
}
onMounted(() => globalThis.addEventListener?.('keydown', onKey))
onUnmounted(() => globalThis.removeEventListener?.('keydown', onKey))
</script>

<template>
  <div class="cfg" @focusin="showHint($event.target as HTMLElement)" @focusout="hint = ''">
    <label class="section" for="f-harness-load" :title="t('h.harness')">Harness</label>
    <div class="row">
      <select id="f-harness-load" :title="t('h.harness')" @change="loadPicked($event.target as HTMLSelectElement)">
        <option value="">{{ loaded || '— load —' }}</option><option v-for="n in harnessNames" :key="n" :value="n">{{ n }}</option>
      </select>
      <input type="text" aria-label="Harness name" v-model="saveName" placeholder="name" style="width:120px">
      <button title="Save as (⌘S)" @click="emit('saveAs', saveName)" :disabled="!!mcpErr">Save as</button>
    </div>
    <div v-if="error" class="err" role="alert">{{ error }}</div>
    <div class="form-state" aria-live="polite"><template v-if="dirty">{{ t('form.unsaved') }}</template><template v-else-if="saved">{{ t('form.saved', { name: saved }) }}</template></div>
    <div v-if="config.description" class="hint film-hide">{{ config.description }}</div>

    <label class="section film-hide" for="f-backend-kind" :title="t('h.backend')">Backend</label>
    <div class="row film-hide">
      <select id="f-backend-kind" :title="t('h.backend')" v-model="config.backend.kind"><option v-for="(label, k) in KIND_LABEL" :key="k" :value="k">{{ label }}</option></select>
      <input type="text" aria-label="Server address" v-model.lazy="config.backend.baseUrl">
    </div>
    <div v-if="ollamaViaV1()" class="warn">{{ t('form.ollamaV1') }}</div>
    <div class="row film-hide">
      <label for="f-keyEnv" :title="t('h.keyEnv')">key env</label>
      <input id="f-keyEnv" :title="t('h.keyEnv')" type="text" :value="config.backend.apiKeyEnv ?? ''" placeholder="none (a local server)" @change="setKeyEnv(($event.target as HTMLInputElement).value)">
    </div>
    <div v-if="keyLine()" class="hint film-hide">{{ keyLine() }}</div>
    <div v-if="keyLine() && !models.length" class="hint film-hide">{{ t('form.refreshKey') }}</div>
    <label class="section film-hide" for="model-pick" :title="t('h.model')">Model</label>
    <div class="row film-hide">
      <select v-if="models.length" id="model-pick" ref="modelPick" :title="t('h.model')" v-model="config.backend.model"><option v-for="m in models" :key="m" :value="m">{{ m }}</option></select>
      <input type="text" ref="modelBox" :id="models.length ? undefined : 'model-pick'" aria-label="Model id" v-model.lazy="config.backend.model" placeholder="or type a model id">
      <button aria-label="Refresh model list" title="Refresh model list" @click="emit('refreshModels')">↻</button>
    </div>
    <div v-if="modelsError" class="warn film-hide"><T :k="modelsError.k"><template #message><code>{{ modelsError.message }}</code></template></T></div>
    <div class="row">
      <label for="f-temp" :title="t('h.temp')">temp</label><input id="f-temp" :title="t('h.temp')" type="text" inputmode="decimal" :value="config.backend.temperature" :disabled="off('temperature')" @change="setTemp($event.target as HTMLInputElement)">
      <label for="f-numCtx" :title="t('h.numCtx')">num_ctx</label><input id="f-numCtx" :title="t('h.numCtx')" type="number" v-model.number="config.backend.numCtx" :disabled="config.backend.kind !== 'ollama'">
      <label for="f-maxTokens" :title="t('h.maxTokens')">max_tokens</label><input id="f-maxTokens" :title="t('h.maxTokens')" type="number" min="1" :value="config.backend.maxTokens ?? ''" :disabled="off('maxTokens')" @change="setMaxTokens($event.target as HTMLInputElement)">
      <label for="f-think" :title="t('h.think')">think</label><select id="f-think" :title="t('h.think')" :value="config.backend.think === undefined ? '' : config.backend.think ? 'on' : 'off'" :disabled="off('think')" @change="setThink(($event.target as HTMLSelectElement).value)"><option value="">—</option><option>on</option><option>off</option></select>
      <label for="f-reasoning" :title="t('h.reasoning')">reasoning</label><select id="f-reasoning" :title="t('h.reasoning')" :value="config.backend.reasoningEffort ?? ''" :disabled="off('reasoningEffort') || (config.backend.kind !== 'openai' && !config.backend.reasoningEffort)" @change="setReasoning(($event.target as HTMLSelectElement).value)"><option value="">—</option><option v-for="e in REASONING_EFFORTS" :key="e">{{ e }}</option></select>
    </div>
    <div v-if="invalid && !invalidAdv" class="warn" role="alert">{{ invalid }}</div>
    <div v-if="locked()" class="hint">{{ t('form.locked', { knobs: locked() }) }}<span v-if="modelInfo?.takesFrom"> ({{ modelInfo.takesFrom }})</span></div>

    <div class="label section"><span :title="t('h.systemPrompt')">System prompt</span> <span v-for="(_, k) in PRESETS" :key="k"><button @click="applyPreset(k)">{{ k }}</button> </span></div>
    <div v-if="swap?.preset" class="hint">{{ receipt }} <button class="link" @click="undo">Undo</button></div>
    <textarea class="prompt" aria-label="System prompt" :title="t('h.systemPrompt')" v-model="config.systemPrompt"></textarea>
    <div class="label section"><span :title="t('h.family')">Model family</span> <span v-for="(f, k) in FAMILIES" :key="k"><button :title="t(`h.family.${k}`)" @click="family(k)">{{ k }}</button> </span></div>
    <div v-if="swap && !swap.preset" class="hint">{{ receipt }} <button class="link" @click="undo">Undo</button></div>

    <div class="label section" :title="t('h.tools')">Tools</div>
    <div class="row" style="flex-wrap:wrap">
      <label v-for="n in TOOL_NAMES" :key="n" class="check"><input type="checkbox" :title="t('h.tools')" :checked="config.tools.enabled.includes(n)" @change="toggleTool(n)"> {{ n }}</label>
    </div>
    <label class="check" :title="t('h.approveBash')"><input type="checkbox" :title="t('h.approveBash')" v-model="config.tools.approveBash"> ask before running bash</label>
    <div v-if="config.tools.bashEnv?.length" class="hint">{{ t('form.bashEnv', { list: config.tools.bashEnv.join(', ') }) }}</div>
    <label class="section" for="f-toolcalls-mode" :title="t('h.toolCalls')">Tool calls</label>
    <div class="row">
      <select id="f-toolcalls-mode" :title="t('h.toolCalls')" v-model="config.toolCalls.mode"><option value="native">native (tools[] in API)</option><option value="prompted">prompted (in text)</option></select>
      <select v-if="config.toolCalls.mode === 'prompted'" aria-label="Tool call format" :title="t('h.format')" :value="config.toolCalls.format ?? 'json'" @change="config.toolCalls.format = ($event.target as HTMLSelectElement).value as 'json' | 'hermes'"><option value="json">json {calls, final}</option><option value="hermes">hermes &lt;tool_call&gt;</option></select>
      <label v-if="config.toolCalls.mode === 'prompted' && !hermes()" class="check" :title="t('h.enforceSchema')"><input type="checkbox" :title="t('h.enforceSchema')" v-model="config.toolCalls.enforceSchema"> enforce schema</label>
    </div>
    <div class="label section">Loop</div>
    <div class="row"><label for="f-maxTurns" :title="t('h.maxTurns')">max turns</label><input id="f-maxTurns" :title="t('h.maxTurns')" type="number" v-model.number="config.loop.maxTurns"></div>
    <details :open="advOpen" @toggle="saveAdv(($event.target as HTMLDetailsElement).open)"><summary :title="t('h.advanced')">Advanced{{ advN ? ` · ${advN} set` : '' }}</summary>
    <div class="adv">
    <div class="label">Tools</div>
    <label class="check" :title="t('h.guard')"><input type="checkbox" :title="t('h.guard')" :checked="!!config.tools.requireReadBeforeEdit" @change="toggleGuard(($event.target as HTMLInputElement).checked)"> refuse to edit a file that has not been read</label>
    <div class="row"><label for="f-editMissEscalation" :title="t('h.escalation')">edit misses before a re-read note</label><input id="f-editMissEscalation" :title="t('h.escalation')" type="number" min="1" :value="config.tools.editMissEscalation ?? ''" @change="setEscalation($event.target as HTMLInputElement)"></div>
    <div class="row"><label for="f-readMaxBytes" :title="t('h.readMax')">read_file max bytes</label><input id="f-readMaxBytes" :title="t('h.readMax')" type="number" min="1" placeholder="4194304 (default)" :value="config.tools.readMaxBytes ?? ''" @change="setToolLimit('readMaxBytes', $event.target as HTMLInputElement)"></div>
    <label class="check" :title="t('h.readRanges')"><input type="checkbox" :title="t('h.readRanges')" :checked="!!config.tools.readRanges" @change="put(config.tools, 'readRanges', ($event.target as HTMLInputElement).checked || undefined)"> read_file line ranges (start/end)</label>
    <label class="check" :title="t('h.notes')"><input type="checkbox" :title="t('h.notes')" :checked="!!config.notes?.enabled" @change="toggleNotes(($event.target as HTMLInputElement).checked)"> notes from earlier runs</label>
    <div class="row"><label for="f-bashMaxBytes" :title="t('h.bashMax')">bash max bytes</label><input id="f-bashMaxBytes" :title="t('h.bashMax')" type="number" min="1" placeholder="1048576 (default)" :value="config.tools.bashMaxBytes ?? ''" @change="setToolLimit('bashMaxBytes', $event.target as HTMLInputElement)"></div>
    <div class="row"><label for="f-bashTimeoutS" :title="t('h.bashTimeout')">bash timeout, s</label><input id="f-bashTimeoutS" :title="t('h.bashTimeout')" type="number" min="1" placeholder="30 (default)" :value="config.tools.bashTimeoutS ?? ''" @change="setToolLimit('bashTimeoutS', $event.target as HTMLInputElement)"></div>
    <details><summary :title="t('h.mcp')">MCP servers ({{ mcpCount() }})</summary>
      <textarea class="film-hide" aria-label="MCP servers (JSON)" :title="t('h.mcp')" :value="mcpText" @input="editMcp(($event.target as HTMLTextAreaElement).value)" style="min-height:80px"
        placeholder='{"fs": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."], "tools": ["read_text_file"]}}'></textarea>
      <div v-if="mcpErr" class="err">{{ t('form.mcpInvalid', { message: mcpErr }) }}</div>
    </details>

    <details v-if="config.toolCalls.mode === 'prompted'"><summary>prompted template / parse-error hint</summary>
      <textarea aria-label="Prompted template" v-model="config.toolCalls.promptedTemplate"></textarea>
      <textarea aria-label="Parse-error hint" v-model="config.toolCalls.parseErrorHint" style="min-height:50px"></textarea>
    </details>

    <div class="label">Context</div>
    <div class="row">
      <label for="f-maxToolOutputChars" :title="t('h.maxToolOutput')">max tool output chars</label><input id="f-maxToolOutputChars" :title="t('h.maxToolOutput')" type="number" min="1" :value="config.context?.maxToolOutputChars ?? ''" @change="setContext('maxToolOutputChars', $event.target as HTMLInputElement)">
      <label for="f-budgetTokens" :title="t('h.budget')">budget tokens</label><input id="f-budgetTokens" :title="t('h.budget')" type="number" min="0" :value="config.context?.budgetTokens ?? ''" @change="setContext('budgetTokens', $event.target as HTMLInputElement)">
    </div>
    <div class="label">Loop · repeats</div>
    <div class="row">
      <label for="f-maxRepeats" :title="t('h.maxRepeats')">max repeats</label><input id="f-maxRepeats" :title="t('h.maxRepeats')" type="number" min="0" :value="config.loop.maxRepeats ?? ''" @change="setLoop('maxRepeats', $event.target as HTMLInputElement)">
      <label for="f-freshContext" :title="t('h.freshContext')">fresh context</label><input id="f-freshContext" :title="t('h.freshContext')" type="number" min="1" :value="config.loop.freshContext ?? ''" @change="setLoop('freshContext', $event.target as HTMLInputElement)">
    </div>
    <div class="row">
      <label for="f-repeatTemperature" :title="t('h.repeatTemp')">repeat temperature</label><input id="f-repeatTemperature" :title="t('h.repeatTemp')" type="number" min="0" max="2" step="0.1" :value="config.loop.repeatTemperature ?? ''" :disabled="off('temperature')" @change="setLoop('repeatTemperature', $event.target as HTMLInputElement)">
      <label for="f-repeatThinkTokens" :title="t('h.repeatThink')">repeat think tokens</label><input id="f-repeatThinkTokens" :title="t('h.repeatThink')" type="number" min="1" :value="config.loop.repeatThinkTokens ?? ''" :disabled="lockedThinkTokens()" @change="setLoop('repeatThinkTokens', $event.target as HTMLInputElement)">
    </div>
    <div class="row"><label for="f-untilBash" :title="t('h.untilBash')">until bash</label><input id="f-untilBash" :title="t('h.untilBash')" type="text" :value="config.loop.untilBash ?? ''" @change="setUntilBash(($event.target as HTMLInputElement).value)"></div>
      <div v-if="lockedRepeat()" class="hint">{{ t('form.locked', { knobs: locked() }) }}<span v-if="modelInfo?.takesFrom"> ({{ modelInfo.takesFrom }})</span></div>
      <div v-if="invalid && invalidAdv" class="warn" role="alert">{{ invalid }}</div>
    </div>
    </details>
    <div ref="foot" class="field-hint">{{ hint }}</div>
  </div>
</template>
