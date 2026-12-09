<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, onActivated, onDeactivated, watch, nextTick } from 'vue'
import { api, type BenchConsent, type ActiveTrace, type AnalysisCells, type BenchFile, type BenchHarness, type BenchResult, type BenchRun, type HarnessConfig, type HarnessEvent } from './api'
import { formatTable, wideCells, WIDE_HEAD, pCells, pPass, P_HEAD, extraCols, rowNames, benchModels, median, wilson, benchTotal, runTitle, taskLabel, BENCH_TASKS, defaultSize, BENCH_MAX_HARNESSES, demoHarnesses, isRuns } from '../../src/core/bench'
import Trace from './Trace.vue'
import { t, tn, T, lang, type Key } from './i18n'
import Diff from './Diff.vue'
import type { DiffSide } from '../../src/core/diff'
import { shown, namesIn, film } from './film'
import { readUrlState, patchUrl, type UrlState } from './urlState'
import { showable } from '../../src/core/events'
import { KEY_ENV } from '../../src/core/config'
import { reasonTone, nearBottom, endCause, kindLabel, outcome } from './runInfo'
import { benchState, vsBase, verdictLine, analysisWords, nSays, dur } from './benchInfo'

/** App's id="content" goes on the main pane, not the whole page: Skip to content lands past the bench list. */
defineOptions({ inheritAttrs: false })

/** `toWorkbench`: the open run's harness and the bench file it came from; never the run's workdir, a temp folder gone after the run. */
const emit = defineEmits<{ toWorkbench: [config: HarnessConfig, from: string]; example: [on: boolean]; toModel: [] }>()
/** The Workbench form's model: New bench always runs on it. `example`: the shipped recorded bench, read-only — its backend is not yours. */
const props = defineProps<{ backend: HarnessConfig['backend']; example: boolean }>()

const files = ref<BenchFile[]>([])
const file = ref('')
const result = ref<BenchResult | null>(null)
const analysis = ref<Record<string, AnalysisCells>>({})
const active = ref<ActiveTrace | null>(null)
const events = ref<HarnessEvent[]>([])
/** 'live' follows the running trace; { id } pins the panel to one finished run (SSE). */
const sel = ref<'live' | { id: string }>('live')
const error = ref('')
const now = ref(Date.now())
const pane = ref<HTMLElement | null>(null)
const diffRef = ref<InstanceType<typeof Diff> | null>(null)
let unsub: (() => void) | null = null

/** Side B of the comparison: side A is whatever `sel` has open. */
const diff = ref<{ name: string; run: BenchRun; config: HarnessConfig } | null>(null)
const diffEvents = ref<HarnessEvent[]>([])
let diffUnsub: (() => void) | null = null

const TITLE = 'llm-harness-builder'
/** An SSE stream that never opens usually means a killed run: its trace is still a .part file. */
const killedHint = (msg: string, id: string) => (killed.value = { id, text: t('bench.killed', { msg, id }) }).text
/** The killed run's id and the error text it came with; the `mv -n` command shows only while that text is the error. Cleared with it. */
const killed = ref<{ id: string; text: string }>()
const copy = () => void globalThis.navigator?.clipboard?.writeText(killedCmd.value).catch(() => {})
const SAFE_ID = (id: string) => /^[\w.-]{1,64}$/.test(id) && !id.startsWith('-') && !id.includes('..')
const killedCmd = computed(() => {
  const k = killed.value
  return k && error.value === k.text && (state.value === 'idle' || state.value === 'stopped') && own.value !== file.value && SAFE_ID(k.id)
    ? `mv -n runs/${k.id}.jsonl.part runs/${k.id}.jsonl` : ''
})

async function compare(name: string, run: BenchRun, config: HarnessConfig) {
  leaveNew()
  diffUnsub?.(); diffEvents.value = []
  diff.value = { name, run, config }
  diffUnsub = api.events(run.trace!, e => diffEvents.value.push(e),
    m => (error.value = killedHint(t('bench.comparedRun', { msg: m }), run.trace!)), undefined, props.example)
  await nextTick()
  const el = diffRef.value?.$el as HTMLElement | undefined
  el?.scrollIntoView({ block: 'start' }); el?.focus()
}
function closeDiff() { diffUnsub?.(); diffUnsub = null; diff.value = null; diffEvents.value = []; killed.value = undefined }
/** The open run's heading: where focus goes when the Diff over it closes. */
const headRef = shallowRef<HTMLElement | null>(null)
function leaveDiff() { closeDiff(); void nextTick(() => headRef.value?.focus()) }
/** Esc closes the Diff first, then the open run. Esc in a field is the field's: a search box clears itself. */
function esc(e: KeyboardEvent) {
  const el = e.target as HTMLInputElement | null
  if (/^(SELECT|TEXTAREA)$/.test(el?.tagName ?? '') || (el?.tagName === 'INPUT' && !['checkbox', 'radio'].includes(el.type))) return
  if (newOpen.value) { void toggleNew(); toNew() }
  else if (diff.value) leaveDiff()
  else unpin()
}
/** Template-ref maps by key: each harness's run group by row name (for its name in the table), each run card's button by trace id. */
const groups = new Map<string, HTMLDetailsElement>(), cards = new Map<string, HTMLElement>()
const refIn = <E,>(m: Map<string, E>, k: string) => (el: unknown) => { el ? m.set(k, el as E) : m.delete(k) }
/** Closing the open run takes its heading away: focus goes to the run's card. */
function unpin() {
  if (sel.value === 'live') return
  const id = sel.value.id
  sel.value = 'live'
  void nextTick(() => cards.get(id)?.focus())
}
/** A run card opens its run; the open one's card closes it, unless New bench hid it: then the card brings it back. */
const pin = (id: string) => {
  const hid = newOpen.value
  leaveNew()
  if (sel.value !== 'live' && sel.value.id === id) { if (!hid) unpin() } else sel.value = { id }
}
function toGroup(name: string) { const d = groups.get(name); if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); (d.firstElementChild as HTMLElement | null)?.focus() } }

let gen = 0
let timer: ReturnType<typeof setTimeout> | null = null
let stopped = false
/** Another tab shows: App keeps this page alive, and it sleeps — no poll, no title. */
let paused = false
/** Set by the tick's own catch; only the tick clears its own failure, never an SSE error it did not cause. */
let fetchFailed = false
/** The URL's bench and run, read once: the bench opens once the list has it, then the run once that bench's runs do.
 *  An unlisted one leaves the URL, and nothing is asked for it. The example neither reads nor writes the URL. */
let want: UrlState = props.example ? {} : readUrlState(globalThis.location?.search ?? '')

const runs = computed(() => result.value?.harnesses.flatMap(h => h.runs) ?? [])
/** A is the open run: its row in the JSON carries the verdict, its harness carries the config. */
const sideA = computed<DiffSide | null>(() => {
  if (sel.value === 'live' || !result.value) return null
  const id = sel.value.id
  for (const [i, h] of result.value.harnesses.entries()) {
    const run = h.runs.find(r => r.trace === id)
    if (run) return { name: labels.value[i], run, config: h.config, events: events.value }
  }
  return null
})
/** ⇄ shows on a run that has a trace and is neither side already. */
const canCompare = (r: BenchRun) => !!r.trace && !!sideA.value && r.trace !== sideA.value.run.trace && r.trace !== diff.value?.run.trace
const sideB = computed<DiffSide | null>(() => diff.value && { ...diff.value, events: diffEvents.value })
const total = computed(() => result.value ? benchTotal(result.value) : 0)
const perHarness = computed(() => result.value ? total.value / result.value.harnesses.length : 0)
const msDone = computed(() => runs.value.reduce((a, r) => a + r.ms, 0))
const backend = computed(() => result.value?.harnesses[0].config.backend)
const modelsLine = computed(() => result.value ? benchModels(result.value.harnesses).join(', ') : '')
/** Film mode hides every model and server the page names. */
const names = computed(() => {
  const be = [props.backend, ...result.value?.harnesses.map(h => h.config.backend) ?? []]
  return { models: [...files.value.flatMap(f => f.model), ...be.map(b => b.model)].filter(Boolean), urls: be.map(b => b.baseUrl) }
})
/** Why the open run ended, after its trace heading; masked as the page is. */
const endText = computed(() => {
  const c = endCause(events.value)
  return c ? shown(t(c.k, c.p), { ...names.value, models: [...names.value.models, ...namesIn(events.value).models] }) : ''
})
const outcomeNames = computed(() => ({ ...names.value, models: [...names.value.models, ...namesIn(events.value).models] }))
const ended = computed(() => outcome(events.value))
const nCtx = computed(() => result.value?.harnesses.find(h => h.server?.nCtx)?.server?.nCtx)
/** How a run ended, as its card says it: a PASS says nothing ('final' is the only way to pass); an abort at the timeout says so. */
const reasonText = (r: BenchRun) => r.verdict === 'PASS' && r.reason === 'final' ? '' : r.reason === 'aborted' && r.ms >= (result.value?.timeoutS ?? Infinity) * 1000 ? 'aborted (timeout)' : r.reason
const hasCost = computed(() => runs.value.some(r => r.costUsd !== undefined))
/** The harness of the open run: its row in the table is marked. */
const openHarness = computed(() => sideA.value?.name)
const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const ci = (pass: number, n: number) => wilson(pass, n) ?? [0, 0]
/** A base bracket at its bound (0: `[` at lo, 1: `]` at hi), its strokes at most half the interval long: on a narrow one the two never cross. */
const bracket = (iv: number[], end: 0 | 1) => ({ left: pct(iv[end]), width: `min(4px, ${pct((iv[1] - iv[0]) / 2)})` })
/** The biggest prompt + reply of any run: the one that came closest to the window. */
const hasPeak = computed(() => runs.value.some(r => r.peakTokens !== undefined))
const peak = (h: BenchHarness) => Math.max(0, ...h.runs.map(r => r.peakTokens ?? 0)) || undefined
const starting = ref(false)
/** The lines a refused New bench came back with, shown at its Start. */
const newErrors = ref<string[]>([])
/** The box beside Run bench again: the bench's own n until changed. Sent only when it differs, so an older n over 50 still runs as recorded. */
const againN = ref<number | ''>(5)
/** The box is said wrong beside it, and Run bench again waits, before any trip to the server. */
const againOk = computed(() => againN.value === result.value?.n || isRuns(againN.value))
/** Why Run bench again was refused, under the head its box is in. It goes with the question (`drop`: the box changes, another bench opens, New bench)
 *  and on the next start; a refusal that comes back after that is about what is gone, and goes to the page's banner. */
const againError = ref('')
const againCall: Call = accept => { const n = againN.value; return api.benchAgain(file.value, accept, n === result.value?.n ? undefined : n as number) }
const again = () => start(againCall)
/** The server's question before a start: what the harness files run without asking. Shown as it came — the yes is given to this text. */
type Call = (accept?: string) => Promise<{ file: string } | BenchConsent>
const pending = ref<{ call: Call; text: string; hash: string; changed: boolean; done?: () => void }>()
const accepted = ref(false)
/** The question goes when what it was asked about goes; an answer still on its way is then not shown. */
let asks = 0
const drop = () => { pending.value = undefined; newErrors.value = []; againError.value = ''; asks++ }
// By file and by its n, never by the result object: a poll brings a new one every 2 s and must not wipe a box being typed in.
watch(() => `${file.value}\n${result.value?.n}`, () => { if (result.value) againN.value = result.value.n })
watch(againN, drop)
/** The form's Cancel (and Esc) takes away the panel its button was in: focus goes back to New bench. */
const newRef = shallowRef<HTMLElement | null>(null)
const toNew = () => void nextTick(() => newRef.value?.focus())
/** The question takes focus as it comes, ~400px above a Run bench again that asked it; its Cancel gives focus back to the Start that asked
 *  (New bench's own, `done`, which the Cancel brings back) or to Run bench again. */
const askRef = shallowRef<HTMLElement | null>(null), newStartRef = shallowRef<HTMLElement | null>(null), againRef = shallowRef<HTMLElement | null>(null)
watch(pending, p => { if (p) void nextTick(() => askRef.value?.focus()) })
function cancelAsk() { const back = pending.value?.done ? newStartRef : againRef; pending.value = undefined; void nextTick(() => back.value?.focus()) }
/** The bench JSON this server started, while it runs (from every tick, so a reload keeps it): Stop bench shows for it. */
const own = ref('')
const stopping = ref(false)
async function start(call: Call, accept?: string, done?: () => void) {
  if (starting.value) return // its buttons stay focusable while it starts (aria-disabled): a second press is dropped here
  starting.value = true; error.value = ''; newErrors.value = []; againError.value = ''
  const my = ++asks
  try {
    const r = await call(accept)
    accepted.value = false
    // An accepted text that is asked again is not the same text any more: the file changed in between.
    if ('consent' in r) { if (my === asks) pending.value = { call, ...r.consent, changed: accept !== undefined, done }; return }
    pending.value = undefined; done?.()
    own.value = r.file; openFile(r.file)
  } catch (e) {
    const errs = (e as { errors?: string[] }).errors // `done` is New bench's own; Run bench again's go under its box
    if (errs?.length && done && !pending.value) newErrors.value = errs; else if (call === againCall && my === asks) againError.value = (e as Error).message; else error.value = (e as Error).message
  } finally { starting.value = false }
}
async function stop() {
  if (!confirm(t('bench.stopConfirm'))) return
  stopping.value = true; error.value = ''
  try { await api.benchStop() } catch (e) { error.value = (e as Error).message; stopping.value = false }
  restart()
}
watch(() => !starting.value && !own.value, idle => { if (idle) stopping.value = false })

/** New bench: harnesses from ./harnesses, the model from the Workbench form, nothing else from anywhere. A view of its own:
 *  the open bench waits hidden under it, and a pick in the list (a bench, a run, the live row) leaves it. */
const newOpen = ref(false)
const leaveNew = () => { if (newOpen.value) void toggleNew() }
const list = ref<{ name: string; description?: string }[]>([])
const picked = ref<string[]>([])
const harnessFilter = ref('')
/** The demo harnesses (the ones that exist) first, in demo order; the rest in server order. A picked box stays listed under any filter. */
const ordered = computed(() => {
  const demo = demoHarnesses(props.backend.kind, props.backend.apiKeyEnv), q = harnessFilter.value.toLowerCase()
  const first = demo.flatMap(d => list.value.filter(h => h.name === d)), rest = list.value.filter(h => !demo.includes(h.name))
  return [...first, ...rest].filter(h => picked.value.includes(h.name) || h.name.toLowerCase().includes(q))
})
const task = ref('slug')
const size = ref(0)
const runsPer = ref(5)
watch(task, t => { size.value = defaultSize(t) })
// The question was about one job: any change to the form is another job, asked about afresh.
watch(() => [picked.value.join('\n'), task.value, size.value, runsPer.value, props.backend.kind, props.backend.baseUrl, props.backend.model, props.backend.apiKeyEnv], drop)
async function toggleNew() {
  newOpen.value = !newOpen.value; drop()
  if (!newOpen.value) return
  try { list.value = await api.harnesses() } catch (e) { error.value = (e as Error).message; return }
  picked.value = picked.value.filter(n => list.value.some(h => h.name === n))
}
async function startNew() {
  const b = props.backend
  const body = { harnesses: picked.value, task: task.value, ...BENCH_TASKS[task.value] ? { size: size.value } : {}, n: runsPer.value,
    backend: { kind: b.kind, baseUrl: b.baseUrl, model: b.model, ...b.apiKeyEnv ? { apiKeyEnv: b.apiKeyEnv } : {} } }
  await start(accept => api.benchNew({ ...body, accept }), undefined, () => { newOpen.value = false })
}
/** Rows made the base by hand, by their place in the file: at most one per model. The numbers are worked out on `ranked`, these rows
 *  first: the first harness on a model, the base of every vs, bracket, p and per-PASS column (and of the CLI), is then the one picked
 *  on it. `back` puts per-row results in the page's order again: rows keep their place. Per file, kept in the URL as `base=2-5`
 *  (row numbers name no model; film mode drops it with the bench). */
const baseBy = ref<number[]>([])
const order = computed(() => { const r = (i: number) => baseBy.value.indexOf(i); return [...(result.value?.harnesses ?? []).keys()].sort((a, b) => r(b) - r(a)) })
const ranked = computed(() => order.value.map(i => result.value!.harnesses[i]))
const back = <T,>(xs: T[]): T[] => order.value.map((_, i) => xs[order.value.indexOf(i)])
const modelOf = (i: number) => result.value?.harnesses[i]?.config.backend?.model
const makeBase = (hi: number) => { baseBy.value = [...baseBy.value.filter(i => modelOf(i) !== modelOf(hi)), hi] }
const baseQuery = () => baseBy.value.length ? baseBy.value.join('-') : undefined
watch(baseBy, () => { if (onScreen && !film.value && file.value && !props.example) patchUrl({ base: baseQuery() }) })
// Per-success costs against the base (the same rule as evolve) and the tool-use means; '-' where a run did not report.
// p is up to 20000 shuffles per number per harness, and a poll hands over a new result every two seconds: it is redone only when a run came in, the base or the file changed.
let pKey = '', pMemo: string[][] = [], pText = ''
const more = ref(false)
/** On, the table scrolls to the first added column, just past the harness column that stays put; off, back to the start. */
const wrapRef = shallowRef<HTMLElement | null>(null)
async function toggleMore() {
  more.value = !more.value
  await nextTick()
  const w = wrapRef.value
  if (!w?.querySelector) return // no table, or the tests' renderer, which has no DOM queries
  const first = w.querySelector<HTMLElement>('th.more'), name = w.querySelector<HTMLElement>('th')
  w.scrollLeft = more.value && first && name ? first.offsetLeft - name.offsetWidth : 0
}
/** What More columns adds, in the plain table's order: wide, p, then the measured extras (not med $: the default table has a cost column). A column of only '-' is dropped. */
const moreCols = computed(() => {
  const hs = ranked.value, key = `${result.value?.date}/${runs.value.length}/${order.value}`
  if (key !== pKey) { pMemo = back(pCells(hs)); pText = formatTable(hs, { wide: true }); pKey = key }
  const x = extraCols(result.value?.harnesses ?? []), w = back(wideCells(hs))
  const cols = [...WIDE_HEAD.map((head, i) => ({ head, hint: t('h.wide'), cells: w.map(c => c[i]) })),
    ...P_HEAD.map((head, i) => ({ head, hint: t('h.p'), cells: pMemo.map(c => c[i]) })),
    ...x.head.flatMap((head, i) => head === 'med $' ? [] : [{ head, hint: t(EXTRA_HINT[head]), cells: x.rows.map(r => r[i]) }])]
  return cols.filter(c => c.cells.some(v => v !== '-')).map(c => ({ ...c, label: COL_LABEL[c.head] ?? c.head }))
})
/** The code heads of More columns in words (web only: the CLI prints the code heads). */
const COL_LABEL: Record<string, string> = { 'turns/ok': 'turns per PASS', 'tok/ok': 'tokens per PASS', 'model s/ok': 'model time per PASS', '$/ok': 'cost per PASS',
  tools: 'tool calls', 'out lines': 'output lines', 'reason tok': 'reasoning tokens', 'p PASS': 'p · PASS', 'p turns': 'p · turns', 'p s': 'p · time', 'p tok': 'p · tokens',
  'p calls': 'p · calls', 'p lines': 'p · lines', 'p reason': 'p · reasoning', toolChars: 'tool text chars', 'med errs': 'med tool errors', guard: 'guard blocks', editMiss: 'edit misses' }
const EXTRA_HINT: Record<string, 'h.toolChars' | 'h.medErrs' | 'h.guardBlocks' | 'h.editMiss' | 'h.tests'> = { toolChars: 'h.toolChars', 'med errs': 'h.medErrs', guard: 'h.guardBlocks', editMiss: 'h.editMiss', tests: 'h.tests' }
// The default table's PASS p, redone on the same key as pMemo: one test per harness, not seven.
let passKey = '', passMemo: string[] = []
const passP = computed(() => {
  const key = `${result.value?.date}/${runs.value.length}/${order.value}`
  if (key !== passKey) { passMemo = pPass(ranked.value); passKey = key }
  return passMemo
})
/** Each harness's verdict against its base; the column shows when one harness has one. */
const vs = computed(() => back(vsBase(ranked.value, passP.value)))
/** The same verdicts as one answer under the header. */
const verdict = computed(() => verdictLine(result.value?.harnesses ?? [], vs.value, labels.value))
/** What n runs per harness can tell apart, as one sentence ('' for a count the server would refuse). */
const nSaysLine = (n: number) => { const s = nSays(n); return s ? tn(s.k, n, s.p) : '' }
/** The vs cell's hover: how far the intervals overlap, then what this bench's n can tell apart. */
const vsTitle = (v: NonNullable<(typeof vs.value)[number]>) => [v.overlap && t('bench.vs.overlap', { x: v.overlap }), nSaysLine(result.value?.n ?? 0)].filter(Boolean).join(' ')
/** The files filter: file name or (film-masked) model, case-insensitive. */
const fileFilter = ref('')
const shownFiles = computed(() => {
  const q = fileFilter.value.toLowerCase()
  return files.value.filter(f => !q || `${f.file} ${shown(f.model.join(', '), names.value)} ${cardLine(f)}`.toLowerCase().includes(q))
})
/** Each run card's analysis line by trace id, in words (its paths are the model's and come out showable). The id is the bench JSON's: only an own key of `analysis` is a run's, never `constructor`. */
const analysisLine = computed(() => new Map(runs.value.flatMap(r => r.trace && Object.hasOwn(analysis.value, r.trace) ? [[r.trace, analysisWords(analysis.value[r.trace])] as const] : [])))
/** A file card's line: its task, then each harness's PASS count ("tuned 5/5, guard-only 0/5, +3"); under --models each name with its model,
 *  sent whole so film mode masks all of it. The server made them showable. */
const cardLine = (f: BenchFile) => {
  const rows = [...(f.rows ?? []).map(r => `${r.model ? `${r.name} · ${r.model}` : r.name} ${r.pass}/${r.runs}`), ...f.more ? [`+${f.more}`] : []].join(', ')
  return shown([f.task, rows].filter(Boolean).join(' · '), names.value)
}
/** The grid (head + a row per harness) stays in a pre; the notes under it wrap. */
const plainTable = computed(() => { moreCols.value; const l = pText.split('\n'), n = 1 + (result.value?.harnesses.length ?? 0); return { grid: l.slice(0, n).join('\n'), notes: l.slice(n).join('\n') } })
/** The headers of the table as drawn, each with its hint: the table and "What the columns mean" read this one list. */
const heads = computed(() => [
  { head: 'harness', cls: '', hint: t('bench.colHarness') }, { head: 'pass', cls: 'n', hint: t('h.pass') }, { head: 'rate · 95% interval', cls: '', hint: t('h.rate') },
  // one model: the head names its base; with several, each row's own base says "base"
  ...vs.value.some(Boolean) ? [{ head: benchModels(ranked.value).length === 1 ? `vs ${shown(labels.value[order.value[0]], names.value)}` : 'vs base', cls: '', hint: t('h.vsBase') }] : [],
  { head: 'how runs ended', cls: '', hint: t('h.reasons') }, { head: 'med turns', cls: 'n', hint: t('h.medTurns') }, { head: 'med time', cls: 'n', hint: t('h.medTime') },
  ...hasCost.value ? [{ head: 'med cost', cls: 'n', hint: t('h.medCost') }] : [], ...hasPeak.value ? [{ head: 'peak tok', cls: 'n', hint: t('h.peak') }] : [],
  ...more.value ? moreCols.value.map(c => ({ head: c.label, cls: 'n more', hint: c.hint })) : []])
/** A row's name: with --models the same harness name stands on several models, so the model is part of it (and of every key). */
const labels = computed(() => result.value ? rowNames(result.value.harnesses) : [])
/** Per row, the base harness's interval (null on the base itself, on a row without a base, and when the base never finished: it has no rate). */
const baseIv = computed(() => (result.value?.harnesses ?? []).map((h, i) => {
  const b = vs.value[i] && vs.value[i]!.k !== 'bench.vs.base' && vs.value[i]!.k !== 'bench.vs.baseNever' ? ranked.value.find(o => o.config.backend?.model === h.config.backend?.model) : undefined
  return b && wilson(b.pass, b.runs.length)
}))
/** "What the columns mean": one entry per hint, the heads sharing it joined. */
const legend = computed(() => {
  const by = new Map<string, string[]>()
  for (const c of heads.value) by.set(c.hint, [...by.get(c.hint) ?? [], c.head])
  return [...by].map(([hint, hs]) => ({ head: hs.join(', '), hint }))
})
const legendIx = computed(() => new Map(legend.value.map((l, i) => [l.hint, i])))
const tracedRuns = computed(() => runs.value.filter(r => r.trace).length)
const medCost = (h: BenchHarness) => { const c = h.runs.flatMap(r => r.costUsd ?? []); return c.length ? `$${Number(median(c).toPrecision(3))}` : '-' }

/**
 * One poll. A setTimeout chain, not setInterval: a tick reads the whole .part and every bench JSON,
 * and an overlapping pair of responses arriving out of order would rewind the trace. `gen` covers the
 * other three races at once — switching file, switching tab, unmount.
 */
async function tick() {
  const my = ++gen
  try {
    const r = await api.bench(file.value || undefined, props.example)
    if (my !== gen || stopped || paused) return
    files.value = r.files
    own.value = r.own ?? ''
    now.value = Date.now()
    if (file.value) {
      result.value = r.result ?? null
      analysis.value = r.analysis ?? {}
      const prev = active.value?.id
      active.value = r.active ?? null // always tracks reality; only `events` freezes below
      if (sel.value === 'live') {
        // The run we were watching just ended: freeze the panel on it. `{ id }` is the ordinary SSE
        // path, so its tail — llm_response and done — is read in for free, and from here on the tick
        // no longer touches `events`. Never clear on a missing `active`: between rounds it is normal.
        if (prev && r.active?.id !== prev) sel.value = { id: prev }
        else if (r.active) events.value = r.active.events
      }
    }
    if (want.bench && !file.value) {
      if (r.files.some(f => f.file === want.bench)) { openFile(want.bench); baseBy.value = want.base?.split('-').map(Number) ?? []; want = { trace: want.trace } }
      else { want = {}; patchUrl({ bench: undefined, trace: undefined, base: undefined }) }
    } else if (want.trace && file.value) {
      if (runs.value.some(x => x.trace === want.trace)) pin(want.trace); else patchUrl({ trace: undefined })
      want = {}
    }
    if (fetchFailed) { fetchFailed = false; error.value = '' }
  } catch (e) {
    if (my === gen) { fetchFailed = true; error.value = (e as Error).message }
  } finally {
    if (!stopped && !paused && my === gen) timer = setTimeout(tick, document.hidden ? 30000 : 2000)
  }
}

function restart() { if (paused) return; if (timer) clearTimeout(timer); timer = null; void tick() }
/** A hidden tab polls every 30 s: back in view, do not wait for it. `gen` covers a tick still in flight; asleep, restart does nothing. */
const onVisible = () => { if (!document.hidden) restart() }

/** The bench list: open until a bench is; @toggle keeps it in step when opened by hand, so the next pick closes it. */
const pickerOpen = ref(true)
/** The run list folded to its Show runs button; in film mode a pick folds it, so the table keeps the room. */
const listFolded = ref(false)
/** Film off again: the open bench's name goes back to the address bar (on, it was dropped). */
let onScreen = true // outside a KeepAlive onActivated never fires
const restoreUrl = () => { if (onScreen && !film.value && file.value && !props.example) patchUrl({ bench: file.value, base: baseQuery() }) }
watch(film, restoreUrl)
/** Its summary takes the focus of whatever opened a bench: a card the pick folds away, a Start or an Open that goes. */
const pickerRef = shallowRef<HTMLElement | null>(null)
function openFile(f: string) {
  // in film mode no file name goes to the URL: it can name a model
  if (!props.example) patchUrl({ bench: film.value ? undefined : f, base: undefined })
  leaveNew(); closeDiff(); drop(); pickerOpen.value = false; fileFilter.value = ''; if (film.value) listFolded.value = true
  file.value = f; more.value = false; baseBy.value = []; sel.value = 'live'; result.value = null; analysis.value = {}; active.value = null; events.value = []
  unsub?.(); unsub = null
  restart()
  void nextTick(() => pickerRef.value?.focus())
}

watch(sel, s => {
  if (!props.example) patchUrl({ trace: s === 'live' ? undefined : s.id })
  closeDiff()
  unsub?.(); unsub = null
  error.value = ''; killed.value = undefined
  if (s === 'live') { events.value = active.value?.events ?? [] ; return }
  events.value = []
  unsub = api.events(s.id, e => events.value.push(e),
    m => (error.value = killedHint(m, s.id)), undefined, props.example)
})

/** The server names the newest .part with no liveness check: a killed bench would read "running" for good. */
const state = computed(() => result.value ? benchState(result.value, { activeStarted: active.value?.started, ownIsThis: own.value === file.value, now: now.value }) : undefined)
/** The live row: a .part young enough to be a run in flight. Whoever runs the bench, an older one is what a killed run left. */
const live = computed(() => !!result.value && !!active.value && benchState(result.value, { activeStarted: active.value.started, ownIsThis: false, now: now.value }) === 'running')
const age = computed(() => active.value ? now.value - active.value.started : 0)
const silence = computed(() => active.value ? now.value - (active.value.events.at(-1)?.ts ?? active.value.started) : 0)

// A bench run takes up to 30 minutes: without this, "live" means "scroll it yourself". A pinned (finished) run is read from the top.
watch(() => events.value.length, async () => {
  const el = pane.value
  if (sel.value !== 'live' || !el || !nearBottom(el)) return // measured before the patch: flush is 'pre'
  await nextTick()
  el.scrollTop = el.scrollHeight
})

// Show progress in the browser tab title; reset on unmount handled by existing onUnmounted.
watch([runs, total, () => result.value?.complete], () => {
  if (paused) return
  document.title = result.value ? `${runs.value.length}/${total.value}${result.value.complete ? ' done' : ''} · bench` : TITLE
})

onMounted(() => { document.addEventListener('visibilitychange', onVisible); props.example ? openFile('bench-example.json') : void tick() })
// The first mount activates too, unpaused: onMounted has already polled.
onActivated(() => { onScreen = true; restoreUrl(); if (paused) { paused = false; restart() } })
// The SSE streams stay open: the open run and the Diff are there on return. A consent question goes: it was asked about this view.
onDeactivated(() => { onScreen = false; paused = true; gen++; if (timer) clearTimeout(timer); timer = null; document.title = TITLE; drop(); accepted.value = false })
onUnmounted(() => { document.removeEventListener('visibilitychange', onVisible); stopped = true; if (timer) clearTimeout(timer); unsub?.(); diffUnsub?.(); document.title = TITLE })
</script>

<template>
  <!-- tabindex: a click on blank space or text keeps focus in the page, so Esc still reaches esc() -->
  <div class="layout bench" :class="{ folded: listFolded }" tabindex="-1" @keydown.esc="esc">
    <a v-if="runs.length && !newOpen" class="skip" href="#results">Skip to results</a>
    <aside class="col left" aria-label="Benches and runs">
      <button class="fold" :aria-expanded="!listFolded" @click="listFolded = !listFolded">{{ listFolded ? 'Show runs' : 'Hide runs' }}</button>
      <div class="bench-title"><h2 class="head">Bench</h2> <span role="group" aria-label="Benches shown"><button :aria-pressed="!example" @click="emit('example', false)">Your benches</button><button :aria-pressed="example" @click="emit('example', true)">Example bench</button></span></div>
      <div v-if="example" class="hint">{{ t('bench.exampleNote') }}</div>
      <div v-else class="actions">
        <button ref="newRef" :aria-expanded="newOpen" @click="toggleNew">New bench</button>
        <button v-if="starting || own" :disabled="stopping" :title="t('bench.stopTitle')" @click="stop">{{ stopping ? 'stopping…' : 'Stop bench' }}</button>
      </div>
      <div v-if="!files.length && !example" class="hint">
        <T k="bench.empty"><template #cmd><code>llm-harness-builder bench</code></template><template #examples><button class="link" @click="emit('example', true)">Example bench</button></template></T><br>
        <T k="bench.emptyRuns"><template #runs><code>runs/*.json</code></template><template #out><code>--out</code></template></T>
      </div>
      <details v-if="files.length" class="bench-picker" :open="pickerOpen" @toggle="pickerOpen = ($event.target as HTMLDetailsElement).open"><summary ref="pickerRef">{{ file ? `Change bench · ${shown(file, names)}` : `Benches (${files.length})` }}</summary>
      <input type="search" v-model="fileFilter" aria-label="Filter benches" placeholder="file, task, harness, model">
      <div class="runs">
        <div v-for="f in shownFiles" :key="f.file" :class="{ card: 1, on: f.file === file }">
          <button class="open" @click="openFile(f.file)">
            <b>{{ shown(f.file, names) }}</b>
            <span class="line split one muted"><span :title="shown(f.model.join(', '), names)">{{ shown(f.model.join(', '), names) || '?' }}</span><span><span v-if="!f.complete" class="chip">{{ t(own === f.file ? 'bench.state.running' : f.stopped ? 'bench.state.stopped' : 'bench.state.idle') }}</span> {{ new Date(f.date).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }}</span></span>
            <span class="line">{{ cardLine(f) }}</span>
          </button>
        </div>
      </div>
      </details>

      <template v-if="result">
        <button v-if="live && active" type="button" class="ev live" @click="leaveNew(); sel = 'live'">
          ● {{ active.harness }} #{{ active.round }} · {{ t('bench.ofTimeout', { t: dur(age), total: dur(result.timeoutS * 1000) }) }} · {{ t('bench.silent', { t: dur(silence) }) }}
        </button>
        <div v-if="!runs.length && state !== 'done'" class="hint">{{ t(state === 'running' ? 'bench.round1' : 'bench.noRunIdle') }}</div>
        <div class="runs">
          <template v-for="(h, hi) in result.harnesses" :key="labels[hi]"><details v-if="h.runs.length" :ref="refIn(groups, labels[hi])" open>
            <summary><h3 class="group">{{ shown(labels[hi], names) }} · runs</h3></summary>
            <div v-for="(r, i) in h.runs" :key="labels[hi] + '#' + i" :class="{ card: 1, notrace: !r.trace, on: !!r.trace && sideA?.run.trace === r.trace, b: !!r.trace && diff?.run.trace === r.trace }">
              <!-- a button is named short; the card's text describes it -->
              <component :is="r.trace ? 'button' : 'div'" :ref="r.trace ? refIn(cards, r.trace) : undefined" class="open" @click="r.trace && pin(r.trace)" :title="film ? undefined : showable(r.workdir)"
                :aria-label="r.trace ? `${shown(`${labels[hi]} ${runTitle(r)}`, names)}, ${r.verdict}, ${tn('count.turns', r.turns)}, ${dur(r.ms)}` : undefined"
                :aria-describedby="r.trace ? `run-${hi}-${i}` : undefined">
                <span :id="`run-${hi}-${i}`" class="details">
                <span class="line split"><span><b>{{ runTitle(r) }}</b> <span :class="['chip', 'solid', r.verdict === 'PASS' ? 'ok' : 'err']">{{ r.verdict }}</span> {{ reasonText(r) }}</span><span>{{ tn('count.turns', r.turns) }} · {{ tn('count.calls', r.toolCalls) }} · {{ dur(r.ms) }}</span></span>
                <span v-if="r.verdict === 'FAIL' && r.reason === 'final'">{{ t('bench.redTests') }}</span>
                <span v-if="r.lastError" class="clip" :title="shown(r.lastError, names)">{{ shown(r.lastError, names) }}</span>
                <span v-if="r.trace && analysisLine.get(r.trace)" class="analysis" :title="t('h.analysis')">{{ shown(analysisLine.get(r.trace)!, names) }}</span>
                <small class="where">
                  <template v-if="r.trace">{{ r.trace }}</template>
                  <template v-else>{{ t('bench.noTrace') }}</template>
                </small>
                </span>
              </component>
              <div v-if="canCompare(r)" class="actions">
                <button :title="t('bench.compareTitle')" :aria-label="shown(`Compare ${labels[hi]} #${r.round} with the open run`, names)" @click="compare(labels[hi], r, h.config)">⇄</button>
              </div>
            </div>
          </details></template>
        </div>
      </template>
    </aside>
    <main class="col" ref="pane" v-bind="$attrs">
      <div v-if="error" class="err" role="alert">{{ shown(error, names) }}</div>
      <div v-if="killedCmd" class="row"><code>{{ killedCmd }}</code> <button @click="copy">Copy</button></div>
      <div v-if="pending" ref="askRef" class="table-wrap new-bench" tabindex="-1" role="region" aria-labelledby="ask-changed ask-what">
        <p v-if="pending.changed" id="ask-changed" class="warn">{{ t('evolve.changed') }}</p>
        <p id="ask-what">{{ t('bench.consent') }}</p>
        <pre class="consent">{{ pending.text }}</pre>
        <label class="accept"><input type="checkbox" :checked="accepted" @change="accepted = ($event.target as HTMLInputElement).checked"> I accept these commands</label>
        <div class="row"><button class="primary" :disabled="!accepted" :aria-disabled="starting || undefined" @click="start(pending.call, pending.hash, pending.done)">Start</button> <button @click="cancelAsk">Cancel</button></div>
      </div>
      <!-- while the question is asked the form is hidden, so one Start is on screen; the question's Cancel brings the form back -->
      <div v-if="newOpen && !pending" class="table-wrap new-bench">
        <h2 class="head">New bench</h2>
        <h3 class="group">Harnesses <span class="muted">· {{ t('bench.fromHarnesses') }}</span> <span class="muted">· {{ t('bench.pickedOf', { n: picked.length, max: BENCH_MAX_HARNESSES }) }}</span> <button @click="picked = []">Clear</button></h3>
        <input type="search" v-model="harnessFilter" aria-label="Filter harnesses" placeholder="name">
        <label v-for="h in ordered" :key="h.name" class="check"><input type="checkbox" :value="h.name" v-model="picked" :disabled="picked.length >= BENCH_MAX_HARNESSES && !picked.includes(h.name)"> <span>{{ h.name }}</span> <span v-if="h.description" class="muted film-hide">{{ shown(h.description, names) }}</span></label>
        <div class="row"><b>Model</b> <span class="muted"><T k="bench.modelFrom"><template #model><template v-if="props.backend.model">{{ shown(props.backend.model, names) }}</template><span v-else class="warn">(none picked)</span></template></T> · {{ kindLabel(props.backend.kind) }} {{ shown(props.backend.baseUrl, names) }}<template v-if="KEY_ENV.test(props.backend.apiKeyEnv ?? '')"> · key {{ props.backend.apiKeyEnv }}</template></span></div>
        <div class="row">
          <label><b>Task</b> <select v-model="task"><option v-for="(_, name) in BENCH_TASKS" :key="name" :value="name">{{ name }}</option></select></label>
          <label v-if="BENCH_TASKS[task]"><b>size</b> <input type="number" min="1" :max="BENCH_TASKS[task]" v-model.number="size"> <span class="muted">{{ t(`bench.size.${task.replace(/\d$/, '')}` as Key, { max: BENCH_TASKS[task] }) }}</span></label>
          <label><b>runs per harness</b> <input type="number" min="1" max="50" :aria-invalid="!isRuns(runsPer) || undefined" aria-describedby="new-n-wrong" v-model.number="runsPer"></label>
        </div>
        <div class="hint">{{ t(`bench.task.${task}` as Key) }}</div>
        <div class="hint" aria-live="polite">{{ nSaysLine(runsPer) }}</div>
        <div v-if="picked.length && isRuns(runsPer)" class="warn">{{ tn('bench.runsWarn', picked.length * runsPer, { task }) }}</div>
        <div class="warn block">{{ t('bench.autoApproves') }}</div>
        <div class="row start-row">
          <button ref="newStartRef" class="primary" :disabled="!picked.length || !props.backend.model || !isRuns(runsPer)" :aria-disabled="starting || undefined" @click="startNew">{{ starting ? 'Starting…' : 'Start' }}</button>
          <button @click="toggleNew(); toNew()">Cancel</button>
          <button v-if="!props.backend.model" @click="emit('toModel')">Pick a model in Workbench</button>
          <span v-if="!picked.length" class="muted">{{ t('bench.needHarness') }}</span>
          <span v-if="!isRuns(runsPer)" id="new-n-wrong" class="err">{{ t('bench.nRange') }}</span>
          <ul v-if="newErrors.length" class="err" role="alert"><li v-for="e in newErrors" :key="e">{{ shown(e, names) }}</li></ul>
        </div>
      </div>
      <div v-if="!pending && !newOpen && !file" class="bench-intro">
        <p>{{ t('bench.what') }}</p>
        <div class="row"><template v-if="files.length"><button class="primary" @click="openFile(files[0].file)">Open latest bench</button> <span class="muted">{{ shown(files[0].file, names) }}</span> <button @click="emit('example', true)">Example bench</button></template>
          <button v-else class="primary" @click="emit('example', true)">Example bench</button></div>
      </div>
      <template v-if="!newOpen">
      <template v-if="result">
        <div class="bench-head">
          <div>
          <h2>{{ shown(file, names) }}</h2>
          <div class="muted task" :title="shown(showable(String(result.task)), names)">{{ shown(showable(taskLabel(result)), names) }}<template v-if="result.size"> · size {{ result.size }}</template> · {{ tn('count.harnesses', result.harnesses.length) }} × {{ tn('count.runs', perHarness) }}</div>
          <div class="muted meta"><span class="models">{{ shown(modelsLine, names) }}</span><span>{{ kindLabel(backend?.kind) }} {{ shown(backend?.baseUrl ?? '', names) }}</span><span v-if="nCtx">window {{ nCtx.toLocaleString(lang) }}</span><span>timeout {{ dur(result.timeoutS * 1000) }}</span><span :title="new Date(result.date).toLocaleString(lang)">{{ new Date(result.date).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }}</span></div>
          <div class="muted">{{ runs.length }}/{{ tn('count.runs', total) }}<template v-if="state && state !== 'done'"> · {{ t(`bench.state.${state}`) }}</template> · {{ t('bench.took', { t: dur(msDone) }) }}</div>
          </div>
          <span v-if="!example" class="again">
            <label for="again-n">runs per harness</label>
            <input id="again-n" type="number" min="1" max="50" aria-describedby="again-says" :aria-invalid="!againOk || undefined" v-model.number="againN">
            <button ref="againRef" @click="again" :disabled="state === 'running' || !againOk" :aria-disabled="starting || undefined" :title="state === 'running' ? t('h.againBusy') : !againOk ? t('bench.nRange') : t('h.again')">{{ starting ? 'Starting…' : 'Run bench again' }}</button>
            <small id="again-says" :class="againOk ? 'hint' : 'err'" aria-live="polite">{{ !againOk ? t('bench.nRange') : Number(againN) === result.n ? '' : nSaysLine(Number(againN)) }}</small>
          </span>
        </div>
        <!-- under the head, the box and button just above it: a refusal can be the bench's whole stderr, too long for their column -->
        <div v-if="againError" class="err again-err" role="alert">{{ shown(againError, names) }}</div>
        <p v-if="verdict" class="verdict">{{ shown(verdict, names) }}</p>
        <div v-if="state === 'idle' || state === 'stopped'" class="warn block">{{ tn('bench.endedAt', total, { done: runs.length }) }}</div>
        <div v-if="nSaysLine(result.n)" class="hint">{{ nSaysLine(result.n) }}</div>
        <div v-if="runs.length" id="results" ref="wrapRef" class="table-wrap">
          <table class="bench">
            <thead><tr><th v-for="c in heads" :key="c.head" :class="c.cls || undefined" :title="c.hint" :aria-describedby="`colmean-${legendIx.get(c.hint)}`">{{ c.head }}</th></tr></thead>
            <tbody>
              <tr v-for="(h, hi) in result.harnesses" :key="labels[hi]" :class="{ on: labels[hi] === openHarness, b: labels[hi] === diff?.name }">
                <td><button v-if="h.runs.length" class="link" @click="toGroup(labels[hi])">{{ shown(labels[hi], names) }}</button><template v-else>{{ shown(labels[hi], names) }}</template></td>
                <td class="n"><span :class="['chip', h.runs.length && h.pass === 0 ? 'err' : h.runs.length && h.pass === h.runs.length ? 'ok' : '']">{{ h.pass }} / {{ h.runs.length }}</span></td>
                <td :title="h.runs.length ? undefined : 'no runs yet'">
                  <template v-if="h.runs.length"><div class="ci"><div class="axis"></div>
                    <div class="range" :style="{ left: pct(ci(h.pass, h.runs.length)[0]), width: pct(ci(h.pass, h.runs.length)[1] - ci(h.pass, h.runs.length)[0]) }"></div>
                    <i class="tick"></i><i class="tick mid"></i><i class="tick end"></i>
                    <template v-if="baseIv[hi]"><i class="base-lo" :style="bracket(baseIv[hi]!, 0)"></i><i class="base-hi" :style="bracket(baseIv[hi]!, 1)"></i></template>
                    <div class="pt" :style="{ left: pct(h.pass / h.runs.length) }"></div></div>
                    <small class="muted ci-num">{{ ci(h.pass, h.runs.length).map(x => x.toFixed(2)).join('–') }}</small></template>
                  <span v-else class="muted">-</span>
                </td>
                <td v-if="vs.some(Boolean)" class="vs"><span v-if="vs[hi]" class="vs-row"><input type="radio" class="base-pick" :name="`base ${h.config.backend?.model}`" :checked="vs[hi]!.k === 'bench.vs.base'" :aria-label="`${shown(labels[hi], names)} as base`" :title="t('bench.makeBase')" @change="makeBase(hi)"><span :title="vs[hi]!.k === 'bench.vs.same' ? vsTitle(vs[hi]!) || undefined : undefined">{{ t(vs[hi]!.k, vs[hi]!.p) }}<template v-if="vs[hi]!.need !== undefined">{{ ' ' }}<small class="vs-need">{{ vs[hi]!.need === 'same' ? t('bench.vs.sameRate') : vs[hi]!.need === 'past' ? t('bench.vs.past') : tn('bench.vs.needs', vs[hi]!.need as number) }}</small></template></span></span><span v-else class="muted">-</span></td>
                <td class="reasons"><span v-for="(v, k) in h.reasons" :key="k" :class="['chip', reasonTone(String(k))]">{{ k }} ×{{ v }}</span></td>
                <td class="n">{{ h.median.turns }}</td>
                <td class="n">{{ dur(h.median.ms) }}</td>
                <td v-if="hasCost" class="n">{{ medCost(h) }}</td>
                <td v-if="hasPeak" class="n" :class="{ warn: nCtx && (peak(h) ?? 0) > nCtx * 0.9 }">{{ peak(h)?.toLocaleString(lang) ?? '-' }}</td>
                <template v-if="more"><td v-for="c in moreCols" :key="c.head" class="n">{{ c.cells[hi] }}</td></template>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="runs.length" class="table-tools"><button :aria-pressed="more" @click="toggleMore">More columns</button>
          <details class="inspector"><summary class="hint">What the columns mean</summary>
            <dl class="columns-mean"><template v-for="(c, i) in legend" :key="c.head"><dt>{{ c.head }}</dt><dd :id="`colmean-${i}`">{{ c.hint }}</dd></template></dl>
            <p class="hint">{{ t('bench.wilsonNote') }}</p>
          </details>
          <details class="inspector"><summary class="hint">CLI output (copy as text)</summary><pre>{{ shown(plainTable.grid, names) }}</pre><div class="plain-notes">{{ plainTable.notes }}</div></details>
        </div>
        <p v-if="runs.length && !sideA && !diff" class="hint">{{ [t('bench.readRuns'), ...tracedRuns > 1 ? [t('bench.readRunsCompare')] : []].join(' ') }}</p>
      </template>
      <!-- an open run is headed before its events come, and when they never do: its harness can still go to Workbench -->
      <h3 v-if="sideA && !sideB" ref="headRef" class="run-head stuck" tabindex="-1">
        <span class="rh"><b>{{ shown(sideA.name, names) }} #{{ sideA.run.round }}</b> <span :class="['chip', 'solid', sideA.run.verdict === 'PASS' ? 'ok' : 'err']">{{ sideA.run.verdict }}</span> <span v-if="endText" class="muted">{{ endText }}</span>
        <button v-if="!example" @click="emit('toWorkbench', sideA.config, file)">To Workbench</button></span>
        <button aria-label="Close run" @click="unpin">×</button>
      </h3>
      <div v-if="sideA && !sideB && events.length" class="outcome">
        <span>{{ ended.answer === undefined ? t('run.noAnswer') : shown(t(ended.final ? 'run.answer' : 'run.lastReply', { text: ended.answer }), outcomeNames) }}</span>
        <span v-if="ended.check" :class="ended.check.passed ? 'ok' : 'err'">{{ shown(t(ended.check.passed ? 'run.checkPassed' : 'run.checkFailed', { cmd: ended.check.command }), outcomeNames) }}</span>
      </div>
      <h3 v-if="result && events.length && !sideA" class="group">{{ active ? `${active.harness} #${active.round} · ${t(live ? 'bench.liveTrace' : 'bench.staleTrace')}` : t('bench.trace') }}</h3>
      <Diff v-if="sideA && sideB" ref="diffRef" :a="sideA" :b="sideB" @close="leaveDiff" />
      <Trace v-else-if="result && events.length" :events="events" :task="result.task" :approvable="false" :names="names" />
      </template>
    </main>
  </div>
</template>
