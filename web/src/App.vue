<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { api, type Delta, type EvolveStatus, type HarnessConfig, type HarnessEvent, type RunSummary, type ServerInfo } from './api'
import { DEMO_TASK } from '../../src/core/prompts'
import { isLoopbackUrl, listsModelsByItself, KEY_ENV, safeName } from '../../src/core/config'
import { knobsOff } from '../../src/core/knobs'
import { stable } from '../../src/core/diff'
import { showableText } from '../../src/core/events'
import { NEW_HARNESS, outbound } from './advanced'
import { readDraft, writeDraft, clearDraft } from './draft'
import { readUrlState, patchUrl } from './urlState'
import ConfigForm from './ConfigForm.vue'
import ContextBar from './ContextBar.vue'
import Trace from './Trace.vue'
import Bench from './Bench.vue'
import Evolve from './Evolve.vue'
import Proxy from './Proxy.vue'
import Groups from './Groups.vue'
import Preview from './Preview.vue'
import { t, tn, T, lang, LANGS, langName, setLang, type Key } from './i18n'
import { shown, namesIn, film, setFilm } from './film'
import { runModel, runWindow, reasonTone, nearBottom, endCause, summaryCause, kindLabel, outcome, checkVerdict, reasonLabel, endCheck } from './runInfo'

/** Read before any ref and any watch: the restored form is the first value, so restoring asks the server nothing more. */
const draft = readDraft()
/** The query at load: the tab is taken as it is; the run only once the server lists it (onMounted). */
const fromUrl = readUrlState(globalThis.location?.search ?? '')
{ // a malformed value is never used, and leaves the address bar before Bench reads it
  const q = new URLSearchParams(globalThis.location?.search ?? ''), bad = (['tab', 'run', 'bench', 'trace', 'base'] as const).filter(k => q.has(k) && !fromUrl[k])
  if (bad.length) patchUrl(Object.fromEntries(bad.map(k => [k, undefined])))
}
const tab = ref<'workbench' | 'bench' | 'evolve' | 'proxy'>(fromUrl.tab ?? 'workbench')
watch(tab, v => patchUrl({ tab: v }))
/** The Bench tab shows the recorded bench shipped with the package instead of ./runs: read-only, no model. */
const benchExample = ref(false)
const openExamples = () => { benchExample.value = true; tab.value = 'bench' }
const config = ref<HarnessConfig>(draft?.config ?? structuredClone(NEW_HARNESS))
/** The harness as it was loaded or saved: what Request preview compares the form with. Set where the form is replaced
 *  from outside or written out, never by a watch: the form's own buttons replace `config` too.
 *  A JSON copy: structuredClone throws on a reactive proxy, and `load` leaves one inside. */
const baseConfig = ref<HarnessConfig>(draft?.base ?? structuredClone(NEW_HARNESS))
/** The harness the form came from: set once a load has the file, or a Save as has written it; '' for a new form or a
 *  bench run's harness. `loadedFile`: the digest of that file as it was loaded or written, which Save as checks the disk against. */
const loaded = ref(draft?.loaded ?? ''); const loadedFile = ref(draft?.loadedFile ?? '')
/** Lowercase hex SHA-256 of `stable(v)`: the draft keeps this, never the file, which may hold an MCP server's env or a pasted key.
 *  '' without crypto.subtle (a page not served from a secure origin); '' never counts as unchanged. */
async function digest(v: unknown) {
  const d = await globalThis.crypto?.subtle?.digest('SHA-256', new TextEncoder().encode(stable(v)))
  return d ? [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('') : ''
}
/** The name the last Save as wrote, said under the Harness row until an edit; '' since a load, Discard or To Workbench.
 *  `saving`: from the check of the disk to the end of the write, so a second ⌘S or click does not start another. */
const saved = ref(''); const saving = ref(false)
/** The form came back from the tab's draft: said at the top of the stage, with Discard, until a load, a Save as or To Workbench.
 *  `strippedDraft`: the draft lost a key, token or MCP env on the way, so the notice says to enter them again, and every later
 *  draft keeps saying so (with no loadedFile) until the form is loaded, saved or replaced. */
const restored = ref(!!draft); const strippedDraft = ref(draft?.stripped ?? false)
const rebase = () => { baseConfig.value = JSON.parse(JSON.stringify(config.value)) }
/** Edits not yet loaded or saved. `sameBackend` leaves the backend out: a load that keeps it does not throw it away. */
const dirty = (sameBackend = false) => stable(sameBackend ? { ...config.value, backend: 0 } : config.value) !== stable(sameBackend ? { ...baseConfig.value, backend: 0 } : baseConfig.value)
const discard = (sameBackend = false) => !dirty(sameBackend) || confirm(t('app.discard'))
/** What To Workbench put in the form, said at the top of the stage until ×, a load or a Save as. `backend`: the bench's,
 *  when it differs from the one the form had. Kept as facts: the text follows the language and film mode. */
type BenchBackend = Pick<HarnessConfig['backend'], 'kind' | 'baseUrl' | 'model' | 'apiKeyEnv'>
const fromBench = ref<{ harness: string; bench: string; backend?: BenchBackend }>()
/** Film mode hides the picked model and server, and the bench's while the notice names them. */
const names = computed(() => {
  const b = config.value.backend, f = fromBench.value?.backend
  return { models: [b.model, ...f ? [f.model] : []], urls: [b.baseUrl, ...f ? [f.baseUrl] : []] }
})
const hostOf = (u: string) => { try { return new URL(u).host || u } catch { return u } }
const fromBenchText = computed(() => {
  const f = fromBench.value, b = f?.backend
  if (!f) return ''
  return shown([t('app.fromBench', { harness: f.harness, bench: f.bench }),
    b && t('app.fromBenchBackend', { backend: `${kindLabel(b.kind)} ${b.model}`, host: hostOf(b.baseUrl) }),
    // a key pasted in place of the name never matches KEY_ENV, and so is never printed back (as keyNote in the form)
    typeof b?.apiKeyEnv === 'string' && KEY_ENV.test(b.apiKeyEnv) && t('app.fromBenchKey', { env: b.apiKeyEnv })].filter(Boolean).join(' '), names.value)
})
const harnessNames = ref<string[]>([])
const models = ref<string[]>([]); const modelsError = ref<'' | { k: Key; message: string }>('')
/** What the server says the picked model takes; undefined is unknown, and nothing is locked. */
const modelInfo = ref<ServerInfo>()
const workdir = ref(draft?.workdir ?? ''); const task = ref(draft?.task ?? DEMO_TASK)
const runBlock = computed(() => { const what = !config.value.backend.model ? t('app.pickModel') : !workdir.value ? t('app.pickWorkdir') : ''; return what && t('app.runNeeds', { what }) })
const runs = ref<RunSummary[]>([]); const runId = ref(''); const events = ref<HarnessEvent[]>([]); const error = ref('')
/** An error is said where its action is: Save as and load under the form's name row, Browse and Create demo under the workdir row, the rest in the Run row.
 *  Each goes on that action's next success; a run's, when another run opens or it closes. */
const formError = ref(''); const workdirError = ref('')
/** Non-empty while the form's mcpServers box holds unparseable JSON: the config then still carries
 *  the last valid value, so running would use something the user cannot see. */
const mcpError = ref('')
const live = ref<Delta>({}) // the current turn's streamed text; live-only, never in the trace
let unsub: (() => void) | null = null
const exampleOpen = ref(false) // an example trace on screen: no own run to compare it with
/** The run picked with ⇄ on its card: its own stream, closed whenever the pick changes, another run opens, or the page goes. Never stored in the browser. */
const compareId = ref(''); const compareEvents = ref<HarnessEvent[]>([]); const compareError = ref('')
let compareUnsub: (() => void) | null = null
function compareWith(id: string) {
  compareUnsub?.(); compareUnsub = null; compareId.value = id; compareEvents.value = []; compareError.value = ''
  if (id) compareUnsub = api.events(id, e => compareEvents.value.push(e), msg => (compareError.value = msg))
}
/** Before (A) / after (B) marks on main runs: kept across open() and, in this tab, across a reload; a run no longer listed loses its
 *  mark. While the comparison is open, each marked run has its own stream. */
const marks = ref<Record<string, 'A' | 'B'>>((() => {
  try { return Object.fromEntries(Object.entries(JSON.parse(sessionStorage.getItem('lhb.marks') ?? '{}')).filter((e): e is [string, 'A' | 'B'] => e[1] === 'A' || e[1] === 'B')) } catch { return {} }
})())
watch(marks, m => { try { sessionStorage.setItem('lhb.marks', JSON.stringify(m)) } catch { /* not kept */ } }, { deep: true })
/** The A or B count pressed: the Runs list shows only that side's runs. */
const railOnly = ref<'' | 'A' | 'B'>('')
const groupsOpen = ref(false); const groupEvents = ref<Record<string, HarnessEvent[]>>({})
const groupUnsubs = new Map<string, () => void>()
const marked = (g: 'A' | 'B') => Object.keys(marks.value).filter(id => marks.value[id] === g).map(id => ({ id, events: groupEvents.value[id] ?? [] }))
const runLabels = computed(() => Object.fromEntries(runs.value.map(r => [r.id, [r.harness, reasonLabel(r.reason, r.check), checkVerdict(r.check)].filter(Boolean).join(' · ')])))
/** Computed, so the comparison is worked out again only when a mark or a marked run's events change, not on every render of the page. */
const groupA = computed(() => marked('A')), groupB = computed(() => marked('B'))
/** One stream per marked run while the comparison is open; none otherwise. */
function syncGroups() {
  for (const [id, stop] of groupUnsubs) if (!groupsOpen.value || !marks.value[id]) { stop(); groupUnsubs.delete(id); delete groupEvents.value[id] }
  if (groupsOpen.value) for (const id of Object.keys(marks.value)) if (!groupUnsubs.has(id)) {
    groupEvents.value[id] = []
    groupUnsubs.set(id, api.events(id, e => groupEvents.value[id]?.push(e), msg => (error.value = msg)))
  }
}
/** After the marks change: a side left empty closes the comparison (it would wait for requests that never come) and its filter. */
function marksChanged() {
  if (!groupA.value.length || !groupB.value.length) groupsOpen.value = false
  if (railOnly.value && !marked(railOnly.value).length) railOnly.value = ''
  syncGroups()
}
function mark(id: string, g: 'A' | 'B') {
  const at = listed.value.findIndex(x => x.r.id === id)
  cleared.value = undefined
  if (marks.value[id] === g) delete marks.value[id]; else marks.value[id] = g
  marksChanged()
  // a card the A or B filter now hides takes the focus with it: the card that takes its place gets it
  const to = listed.value.some(x => x.r.id === id) ? undefined : listed.value[Math.min(at, listed.value.length - 1)]?.r.id
  if (to) { railAt.value = to; void nextTick(() => railCards.get(to)?.focus()) }
}
/** What Clear marks took off, for its Undo, which takes the bar's place and the focus; the next mark ends the offer. */
const cleared = ref<Record<string, 'A' | 'B'>>()
const undoRef = shallowRef<HTMLElement | null>(null), clearRef = shallowRef<HTMLElement | null>(null)
function clearMarks() { cleared.value = marks.value; marks.value = {}; marksChanged(); void nextTick(() => undoRef.value?.focus()) }
/** Marks of runs deleted since are not given back. */
function undoClear() { marks.value = onlyListed(cleared.value ?? {}); cleared.value = undefined; marksChanged(); void nextTick(() => clearRef.value?.focus()) }
const onlyListed = (m: Record<string, 'A' | 'B'>) => { const ids = new Set(runs.value.filter(markable).map(r => r.id)); return Object.fromEntries(Object.entries(m).filter(([id]) => ids.has(id))) }
const showGroups = (on: boolean) => { groupsOpen.value = on; syncGroups() }
/** The task of the run on screen; the form's textarea is the next run's, not this one's. */
const runTask = ref('')
/** The composer (Workdir and Task) in full; an open run folds it to one bar, so the run gets the room. */
const composing = ref(true)
/** Task, the preview and the run-keys hint stand while there is something to compose, and never over Groups. */
const composerOn = computed(() => (!runId.value || composing.value) && !groupsOpen.value)
/** An open run read, not composed: Edit next run and the next task join Run's row, so the run's own head comes next. */
const bar = computed(() => !!runId.value && !composing.value && !groupsOpen.value)
/** Film mode from Settings: the address bar follows. On, a bench file name leaves it (it can name a model); Bench writes it back when off. */
function filmMode(on: boolean) { setFilm(on); patchUrl({ film: on ? '1' : undefined, bench: undefined, base: undefined }) }
/** The form column folded to its Show form button. */
const formFolded = ref(false)
/** The run this page started. Run is about it, not about any run opened from the list (a live proxy session among them). */
const ownRun = ref('')
/** Whether the opened run's own RunSummary reported `active` when it was opened: a run this page
 *  did not start itself, but that the server still tracks as running (its own run reopened after
 *  a reload, or another tab's) and so can still abort. A live proxy session is never active this
 *  way, since serve never started it. */
const openActive = ref(false)
const isDone = () => events.value.some(e => e.type === 'done')
const running = () => !!ownRun.value && runId.value === ownRun.value && !isDone()
/** Abort is enabled for a run this page started, or for any opened run the server still marks active — never for a run that only looks live because it has no `done` yet (a proxy session), which would 404. */
const canAbort = () => !!runId.value && !isDone() && (running() || openActive.value)
const waiting = computed(() => running() && events.value.at(-1)?.type === 'approval_required')
const turnNow = computed(() => events.value.at(-1)?.turn ?? 0)
const toApproval = () => document.querySelector('.ev.approval')?.scrollIntoView({ block: 'center' })

async function refreshModels() {
  modelsError.value = ''
  const b = config.value.backend, picked = b.model
  try {
    models.value = await api.models(b.kind, b.baseUrl, b.apiKeyEnv)
    // A list from elsewhere is hundreds of models at every price, and a hosted one is public, so it arrives before the key is typed:
    // the form picks by itself only from a keyless list on this machine. The page's own pick is no edit: a base without a model takes it too.
    if (!b.model && !b.apiKeyEnv && isLoopbackUrl(b.baseUrl) && models.value[0]) {
      b.model = models.value[0]
      if (!baseConfig.value.backend.model) baseConfig.value.backend.model = b.model
    }
  }
  catch (e) { models.value = []; modelsError.value = { k: 'app.modelsError', message: (e as Error).message } }
  if (b.model === picked) await refreshInfo() // a model picked from the list above is asked for by the model watch
}
const infoError = ref<'' | { k: Key; message: string }>('')
let infoAsk = 0
/** Also drops an answer still on its way: it is about the backend or model before this change. */
function forgetInfo() { infoAsk++; modelInfo.value = undefined; infoError.value = '' }
/** With a key: on the refresh button only, as the list. Without one, only Ollama: an OpenAI-compatible server's answer
 *  holds no `takes` (llama-server's /props), and a llama router loads the model it is asked about. */
async function refreshInfo() {
  forgetInfo()
  const b = config.value.backend, ask = infoAsk
  if (!b.model || (listsModelsByItself(b) && b.kind !== 'ollama')) return
  try {
    const info = await api.modelInfo(b.kind, b.baseUrl, b.model, b.apiKeyEnv)
    if (ask !== infoAsk) return // the backend or the model changed meanwhile: a later ask owns the answer
    modelInfo.value = info
  } catch (e) { if (ask === infoAsk) infoError.value = { k: 'app.infoError', message: (e as Error).message } }
}
/** A structural knob the model does not take: the run would be refused, so the form says it before Run. */
const refusal = computed(() => {
  const r = modelInfo.value && knobsOff(config.value, modelInfo.value) // unknown: nothing to say yet
  return r?.refuseKind && t(`refuse.${r.refuseKind}`, { model: config.value.backend.model, from: modelInfo.value!.takesFrom ? ` (${modelInfo.value!.takesFrom})` : '' })
})
/** The one press that makes the refused knob harmless; max_tokens has none (its value is the harness's own). */
const refusalFix = computed(() => {
  const r = modelInfo.value && knobsOff(config.value, modelInfo.value)
  return r?.refuseKind === 'tools' ? { text: 'Switch Tool calls to prompted', go: () => { config.value.toolCalls.mode = 'prompted' } }
    : r?.refuseKind === 'schema' ? { text: 'Turn off enforce schema', go: () => { config.value.toolCalls.enforceSchema = false } } : undefined
})
/** A Claude Code session is one group at the place of its newest run: mains first, then subagents, each oldest first. A group without a main still gets its head, on its first member. */
const runFilter = ref('')
const fmt = computed(() => new Intl.DateTimeFormat(lang.value, { dateStyle: 'short', timeStyle: 'short' }))
const when = (ms: number) => fmt.value.format(ms)
/** A card's ⇄ (another run of one's own is open, Groups is not) and its A/B marks (a main run): the task line leaves them room. */
const canCompare = (id: string) => !!runId.value && !exampleOpen.value && id !== runId.value && !groupsOpen.value
const markable = (r: RunSummary) => !r.agent || r.agent === 'main'
/** What names a run to a screen reader: its harness and start, or its task when it has no harness (recorded before harness names existed). */
const runName = (r: RunSummary) => shown(r.harness ? `${r.harness} ${when(r.started)}` : showableText(r.task), names.value)
const listed = computed(() => {
  const groups = new Map<string, RunSummary[]>(), seen = new Set<string>()
  const q = runFilter.value.toLowerCase(), kept = runs.value.filter(r => (!railOnly.value || marks.value[r.id] === railOnly.value) && (!q || `${r.harness}${shown(r.task, names.value)}${reasonLabel(r.reason, r.check)}${checkVerdict(r.check)}${r.id}`.toLowerCase().includes(q)))
  for (const r of kept) if (r.session) groups.set(r.session, [...(groups.get(r.session) ?? []), r])
  const out: { r: RunSummary; head?: { session: string; subagents: number }; sub?: boolean }[] = []
  for (const r of kept) {
    if (!r.session) { out.push({ r }); continue }
    if (seen.has(r.session)) continue
    seen.add(r.session)
    const g = groups.get(r.session)!.sort((a, b) => a.started - b.started)
    const members = [...g.filter(x => x.agent === 'main'), ...g.filter(x => x.agent !== 'main')]
    members.forEach((x, i) => out.push({ r: x, head: i ? undefined : { session: r.session!, subagents: g.filter(y => y.agent !== 'main').length }, sub: x.agent !== 'main' }))
  }
  return out
})
/** The Runs list is one Tab stop, not 3–4 per card: Tab reaches one card (the one last focused, else the open run's, else the first) and its
 *  ⇄ and A/B; ↑ ↓ Home End move between cards. A screen reader's own reading cursor still reaches every card. */
const railAt = ref('')
const railCur = computed(() => [railAt.value, runId.value].find(id => listed.value.some(x => x.r.id === id)) ?? listed.value[0]?.r.id)
const railCards = new Map<string, HTMLElement>()
function railKey(e: KeyboardEvent) {
  const ids = listed.value.map(x => x.r.id), i = ids.indexOf(railCur.value ?? '')
  const to = ids[{ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: ids.length - 1 }[e.key] ?? -1]
  if (i < 0 || !to || e.altKey || e.ctrlKey || e.metaKey) return // ⌘↑ and the like stay the browser's
  e.preventDefault(); railAt.value = to; railCards.get(to)?.focus()
}
async function refreshLists() {
  harnessNames.value = (await api.harnesses()).map(h => h.name); runs.value = await api.runs()
  const kept = onlyListed(marks.value)
  if (Object.keys(kept).length < Object.keys(marks.value).length) { marks.value = kept; marksChanged() }
}
/** A harness describes how the agent thinks; the backend is what it runs on. Switching the first
 *  leaves the second alone — unless no model is picked yet (models never listed), when the
 *  harness's own backend is the only usable one. True when the form was replaced, false on a refused discard. */
async function load(name: string, keepBackend = false) {
  if (!name || saving.value) return false // a Save as in flight writes the form it started with, not one loaded under it
  formError.value = ''
  const keeps = keepBackend || !!config.value.backend.model
  if (!discard(keeps)) return false
  let c: HarnessConfig, file: string
  try { c = await api.harness(name); file = await digest(c) } catch (e) { formError.value = (e as Error).message; formFolded.value = false; return false } // the form and what it came from stay
  config.value = { ...c, backend: keeps ? config.value.backend : c.backend }
  rebase(); loaded.value = name; loadedFile.value = file; saved.value = ''; restored.value = false; strippedDraft.value = false; fromBench.value = undefined; formFolded.value = false; error.value = ''
  return true
}
/** Evolve's Load vN: the tab changes once the form holds the version, or to show why it could not; a refused discard keeps the review. */
const useVersion = async (name: string, keep: boolean) => { if (await load(name, keep) || formError.value) tab.value = 'workbench' } // a failed load is said in the form
/** Asks only when the write could replace something the form did not come from: the loaded file changed on disk since, or
 *  another harness of that name in any case. The loaded file unchanged, gone (404 and no longer listed), or a new name: saved without asking. */
async function saveAs(name: string) {
  if (saving.value) return
  // the server's rule, and not dots alone: fetch folds `.` and `..` out of the path, and an empty name leaves none
  if (!safeName(name) || /^\.+$/.test(name)) { formError.value = t('app.badName'); formFolded.value = false; return }
  saving.value = true
  try {
    let ask = ''
    if (loaded.value && name === loaded.value) {
      try {
        const now = await digest(await api.harness(name))
        // nothing to compare (a draft that lost a secret, no crypto.subtle): not known to have changed, nor to be the file loaded
        if (!now || !loadedFile.value) ask = t('app.overwrite', { name })
        else if (now !== loadedFile.value) ask = t('app.overwriteChanged', { name })
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e // by status: every unknown route says 'not found' too
        // the server says 404 for a file it cannot read or parse too (a hand edit mid-way), yet lists it: gone only when unlisted
        if ((await api.harnesses()).some(h => h.name === name)) ask = t('app.overwriteChanged', { name })
      }
    } else {
      // the exact name first: with both listed, Tuned writes Tuned.json
      const hit = harnessNames.value.includes(name) ? name : harnessNames.value.find(n => n.toLowerCase() === name.toLowerCase())
      if (hit) ask = t('app.overwrite', { name: hit })
    }
    if (ask && !confirm(ask)) return
    formError.value = ''; config.value.name = name
    // what PUT writes, as JSON gives it back: the digest of a later GET of the file matches it
    const out = JSON.parse(JSON.stringify(outbound(config.value))), kept = JSON.parse(JSON.stringify(config.value)), file = await digest(out)
    await api.saveHarness(name, out)
    baseConfig.value = kept; loaded.value = name; loadedFile.value = file; saved.value = name; restored.value = false; strippedDraft.value = false; fromBench.value = undefined
    await refreshLists().catch(e => (error.value = (e as Error).message)) // the file is written: a list that fails to come back is not a failed save
  } catch (e) { formError.value = (e as Error).message; formFolded.value = false } finally { saving.value = false }
}
/** The recorded run on screen from Start here: its summary and PASS/FAIL, since `runs` lists only the page's own. */
const exampleHead = ref<RunSummary>(); const exampleVerdict = ref<'' | 'PASS' | 'FAIL'>('')
/** The summary of the open run; none yet for a run just started (the header then falls back to the form's harness name). */
const head = computed(() => runs.value.find(r => r.id === runId.value) ?? exampleHead.value)
const runHarness = computed(() => head.value?.harness ?? config.value.name)
const doneReason = computed(() => { const d = events.value.filter(e => e.type === 'done').pop(); return d?.type === 'done' ? d.reason : undefined })
const runModelName = computed(() => runModel(events.value) ?? '')
/** What checked the open run: a recorded example's verdict or Check's on the demo, else its summary's, as in the rail; a run that just ended has none yet, so the check its events end on. */
const headCheck = computed(() => {
  const v = exampleVerdict.value || verdict.value, s = head.value?.check
  return v ? v === 'PASS' : s !== undefined ? s : endCheck(events.value)
})
const headVerdict = computed(() => checkVerdict(headCheck.value))
/** Why the run ended, masked in film mode: its message may quote any model the trace names. */
const endText = computed(() => {
  const c = endCause(events.value)
  return c ? shown(t(c.k, c.p), { ...names.value, models: [...names.value.models, runModelName.value, ...namesIn(events.value).models] }) : ''
})
const outcomeNames = computed(() => ({ ...names.value, models: [...names.value.models, runModelName.value, ...namesIn(events.value).models] }))
const ended = computed(() => outcome(events.value))
/** Task and the bar's Edit next run: focus that sat on a control the page takes away goes to the one that takes its place. */
const taskRef = shallowRef<HTMLElement | null>(null), editRef = shallowRef<HTMLElement | null>(null)
const focusOn = (el: typeof taskRef) => void nextTick(() => el.value?.focus())
/** The composer comes back in the run's place: focus goes into Task. An example run was never in the URL. */
function close() {
  if (!exampleOpen.value) patchUrl({ run: undefined })
  compareWith(''); unsub?.(); unsub = null; runId.value = ''; events.value = []; error.value = ''; exampleOpen.value = false; exampleVerdict.value = ''; exampleHead.value = undefined
  focusOn(taskRef)
}
function editNext() { composing.value = true; formFolded.value = false; focusOn(taskRef) }
function open(id: string, runTaskText: string, active = false, example = false) {
  // an example is never written to the URL; the run it replaces is taken out, or a reload would bring that one back
  if (!example) patchUrl({ run: id }); else if (new URLSearchParams(globalThis.location?.search).has('run')) patchUrl({ run: undefined })
  compareWith(''); showGroups(false); error.value = ''; exampleOpen.value = example; exampleVerdict.value = ''; exampleHead.value = undefined; unsub?.(); events.value = []; live.value = {}; verdict.value = ''; runId.value = id; runTask.value = runTaskText; openActive.value = active; composing.value = false; formFolded.value = true; browse.value = null
  unsub = api.events(id,
    e => { events.value.push(e); if (e.type === 'done') refreshLists(); else if (e.type !== 'error') live.value = {} }, // keep partial text visible after an abort
    msg => (error.value = msg),
    d => { live.value = { reasoning: (live.value.reasoning ?? '') + (d.reasoning ?? ''), content: (live.value.content ?? '') + (d.content ?? '') } },
    example)
}
/** Start here, step 1: a recorded trace in this panel, read-only. */
const openExample = (id: string, v: 'PASS' | 'FAIL') => api.runs(true).then(rs => {
  const r = rs.find(r => r.id === id)
  open(id, r?.task ?? '', false, true); exampleHead.value = r; exampleVerdict.value = v
}).catch(e => (error.value = e.message))
/** Run's one enabled condition: the button and ⌘↵ / Ctrl+↵ in Task share it. */
const canRun = () => !running() && !mcpError.value && !runBlock.value
/** The run folds the composer away under the keys: focus goes to the bar, where Esc still closes the finished run. */
const runKey = async () => { if (canRun()) { await start(); focusOn(editRef) } }
/** Esc inside the run view closes a finished run. It never aborts: an abort is not undone. */
const escClose = () => { if (runId.value && !running()) close() }
async function start() {
  error.value = ''
  try { const { runId: id } = await api.startRun(outbound(config.value), task.value, workdir.value); ownRun.value = id; open(id, task.value, true) }
  catch (e) { const m = (e as Error).message; error.value = m === 'backend.model is required' ? t('app.pickModel') : m }
}
const approve = (callId: string, ok: boolean) => api.approve(runId.value, callId, ok).catch(e => (error.value = e.message))
const abort = () => api.abort(runId.value).catch(e => (error.value = e.message))
/** The folder picker: the server lists folders, since a browser never tells a page an absolute path. */
const browse = ref<Awaited<ReturnType<typeof api.dirs>> | null>(null)
let browseAsk = 0
watch(workdir, () => { workdirError.value = ''; browseAsk++ }) // it was about the folder typed before; so is a listing still on its way
const browseTo = (p: string) => { const ask = ++browseAsk; api.dirs(p).then(d => { if (ask === browseAsk) { browse.value = d; workdirError.value = '' } }).catch(e => { if (ask === browseAsk) workdirError.value = e.message }) }
/** The demo project made from this page, and Check's verdict on it: shown here only, never written to the trace. */
const demoDir = ref(''); const verdict = ref<'PASS' | 'FAIL' | ''>('')
const createDemo = () => api.demo().then(d => { workdir.value = demoDir.value = d.workdir; browse.value = null; workdirError.value = '' }).catch(e => (workdirError.value = e.message))
const canCheck = () => isDone() && runId.value === ownRun.value && !!demoDir.value && workdir.value === demoDir.value && runTask.value === DEMO_TASK
const check = () => { verdict.value = ''; api.demoCheck(workdir.value, outbound(config.value)).then(r => (verdict.value = r.verdict)).catch(e => (error.value = e.message)) }


/** Loads a bench run's harness, its backend with it, into the form; the user presses Run themselves. The workdir stays:
 *  the run's was a temp folder, gone after the run. A copy: the form never writes into the bench's result. */
const formRef = ref<InstanceType<typeof ConfigForm> | null>(null)
/** New bench has no model to run on: the Workbench opens with its model field focused. */
async function toModel() { tab.value = 'workbench'; formFolded.value = false; await nextTick(); formRef.value?.focusModel() }
function toWorkbench(c: HarnessConfig, from: string) {
  if (!discard()) return
  const was = config.value.backend
  config.value = JSON.parse(JSON.stringify(c)); rebase(); loaded.value = ''; loadedFile.value = ''; saved.value = ''; restored.value = false; strippedDraft.value = false; formError.value = ''
  const { kind, baseUrl, model, apiKeyEnv } = config.value.backend
  const changed = kind !== was.kind || baseUrl !== was.baseUrl || model !== was.model || apiKeyEnv !== was.apiKeyEnv
  fromBench.value = { harness: c.name, bench: from, ...changed ? { backend: { kind, baseUrl, model, apiKeyEnv } } : {} }
  composing.value = true; formFolded.value = false; tab.value = 'workbench'
}

/** The restored notice's Discard: asks as a load would, then the page is as freshly opened, and the draft is gone. */
function discardDraft() {
  if (!discard()) return
  config.value = structuredClone(NEW_HARNESS); rebase()
  workdir.value = ''; task.value = DEMO_TASK; loaded.value = ''; loadedFile.value = ''; saved.value = ''; restored.value = false; strippedDraft.value = false; formError.value = ''
  clearDraft()
}
/** Kept while there is anything to lose: an edit, a task of one's own, a workdir. A fresh page keeps nothing. */
watch([config, baseConfig, workdir, task, loaded, loadedFile, strippedDraft], () => {
  if (dirty() || task.value !== DEMO_TASK || workdir.value !== '')
    writeDraft({ v: 1, config: config.value, base: baseConfig.value, loaded: loaded.value, loadedFile: loadedFile.value, workdir: workdir.value, task: task.value, stripped: strippedDraft.value })
  else clearDraft()
}, { deep: true })
/** The browser asks before a reload or a close only while the form holds edits that are not saved. */
const guard = (e: BeforeUnloadEvent) => { if (dirty()) { e.preventDefault(); e.returnValue = '' } }
onMounted(() => globalThis.addEventListener?.('beforeunload', guard))
onUnmounted(() => globalThis.removeEventListener?.('beforeunload', guard))
/** `/` to the Runs filter, j and k to the next and previous run in the list. Single keys, so they are off until Settings turns them
 *  on (WCAG 2.1.4), and never taken from a field, a dialog or a modified key. A non-Latin layout uses the J and K keys where they sit. */
const keysOn = ref((() => { try { return localStorage.getItem('lhb.keys') === '1' } catch { return false } })())
function setKeys(on: boolean) { keysOn.value = on; try { localStorage.setItem('lhb.keys', on ? '1' : '0') } catch { /* not kept */ } }
const filterRef = shallowRef<HTMLElement | null>(null)
function shortcut(e: KeyboardEvent) {
  const k = /^[\x20-\x7e]$/.test(e.key) ? e.key : ({ KeyJ: 'j', KeyK: 'k' } as Record<string, string>)[e.code]
  if (tab.value !== 'workbench' || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented) return
  if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], dialog')) return
  if (k === '/') { e.preventDefault(); filterRef.value?.focus(); return }
  if (k !== 'j' && k !== 'k') return
  const rs = listed.value.map(x => x.r), i = rs.findIndex(r => r.id === runId.value), r = rs[i < 0 ? 0 : i + (k === 'j' ? 1 : -1)]
  if (!r) return
  e.preventDefault(); open(r.id, r.task, r.active); railAt.value = r.id; railCards.get(r.id)?.scrollIntoView({ block: 'nearest' })
}
watch(keysOn, (on, _, cleanup) => {
  if (!on) return
  globalThis.addEventListener?.('keydown', shortcut); cleanup(() => globalThis.removeEventListener?.('keydown', shortcut))
}, { immediate: true })

const evolve = ref<EvolveStatus>({})
let evolveAsk = 0, evolveTimer: ReturnType<typeof setTimeout> | undefined, gone = false
/** The Notes switch is under Advanced; the form reads the key once, when the Workbench opens. */
function openAdvanced() { try { localStorage.setItem('lhb.advanced', '1') } catch { /* not kept */ } tab.value = 'workbench'; formFolded.value = false }
/** On mount, on the window's ask, then every 2 s while one runs. An evolve that just ended may have written a vN: the
 *  harness list is read again, and the status once more, since the report's tail can still be arriving.
 *  `evolveAsk` drops an answer a later ask overtook, so two chains never run at once. */
async function pollEvolve() {
  const ask = ++evolveAsk, was = !!evolve.value.running
  clearTimeout(evolveTimer)
  try { const s = await api.evolveStatus(); if (ask !== evolveAsk) return; evolve.value = s }
  catch { if (ask !== evolveAsk) return } // serve without a cli has no such route: idle; a blip mid-run keeps the last status and polls on
  if (was && !evolve.value.running) refreshLists().catch(e => (error.value = e.message))
  if ((evolve.value.running || was) && !gone) evolveTimer = setTimeout(pollEvolve, 2000)
}
onUnmounted(() => { compareUnsub?.(); showGroups(false); gone = true; clearTimeout(evolveTimer) })

const settings = ref<HTMLDialogElement | null>(null)
const stage = ref<HTMLElement | null>(null)
// A live run follows its tail, unless the reader has scrolled up. Measured before the patch: flush is 'pre'.
watch(() => events.value.length, async () => {
  const el = stage.value
  if (!el || !running() || !nearBottom(el)) return
  await nextTick()
  el.scrollTop = el.scrollHeight
})
onMounted(async () => {
  void pollEvolve()
  // a restored name is kept only if the server lists it as it is; failing to ask is not listing it
  try { await refreshLists() } finally { if (!harnessNames.value.includes(loaded.value)) loaded.value = '' }
  // the URL's run opens as the server lists it; an unlisted one leaves the URL, and nothing is asked for it
  if (fromUrl.run && !runId.value) { const r = runs.value.find(r => r.id === fromUrl.run); if (r) open(r.id, r.task, r.active); else patchUrl({ run: undefined }) }
  if (listsModelsByItself(config.value.backend)) await refreshModels()
})
// Three sources, not one getter returning an array: a new array never equals the last, so a family button, which swaps the
// whole config, would ask for the model list again and blink the panel with every click.
watch([() => config.value.backend.kind, () => config.value.backend.baseUrl, () => config.value.backend.apiKeyEnv], () => {
  // With a key, asking for the list sends the key to baseUrl: that waits for the refresh button, so opening a harness
  // or a bench run sends nothing, and a list from the previous host is not kept.
  if (listsModelsByItself(config.value.backend)) refreshModels()
  else { models.value = []; modelsError.value = ''; forgetInfo() }
})
watch(() => config.value.backend.model, () => {
  if (listsModelsByItself(config.value.backend)) refreshInfo()
  else forgetInfo()
})
</script>

<template>
  <div class="app">
    <a class="skip" href="#content">Skip to content</a>
    <nav class="tabs" aria-label="Tabs">
      <h1 class="brand">llm-harness-builder</h1>
      <button :class="{ on: tab === 'workbench' }" :aria-current="tab === 'workbench' ? 'page' : undefined" @click="tab = 'workbench'">Workbench</button>
      <button :class="{ on: tab === 'bench' }" :aria-current="tab === 'bench' ? 'page' : undefined" @click="tab = 'bench'">Bench</button>
      <button :class="{ on: tab === 'evolve' }" :aria-current="tab === 'evolve' ? 'page' : undefined" @click="tab = 'evolve'">Evolve<span v-if="evolve.running" class="chip">running</span></button>
      <button :class="{ on: tab === 'proxy' }" :aria-current="tab === 'proxy' ? 'page' : undefined" @click="tab = 'proxy'">Proxy</button>
      <button class="settings" @click="settings?.showModal()">⚙ Settings</button>
    </nav>
    <!-- kept, not rebuilt: a trip to another tab leaves the open bench, run and Diff as they were. Two: yours and the example. -->
    <KeepAlive :max="2"><Bench v-if="tab === 'bench'" id="content" tabindex="-1" :key="String(benchExample)" :backend="config.backend" :example="benchExample" @example="v => (benchExample = v)" @to-workbench="toWorkbench" @to-model="toModel" /></KeepAlive>
    <Evolve v-if="tab === 'evolve'" id="content" tabindex="-1" :harness-names="harnessNames" :current="config.name" :workdir="workdir" :notes-on="!!config.notes?.enabled" :status="evolve" @poll="pollEvolve" @workbench="openAdvanced" @use="useVersion" />
    <Proxy v-if="tab === 'proxy'" id="content" tabindex="-1" @open="r => { tab = 'workbench'; open(r.id, r.task, r.active) }" />
    <div id="content" tabindex="-1" class="layout wb" :class="{ folded: formFolded }" v-if="tab === 'workbench'">
      <a v-if="composerOn || (runId && !groupsOpen)" class="skip" :href="composerOn ? '#task' : '#edit-next'">Skip to task</a><a class="skip" href="#runs">Skip to runs</a>
      <section class="col left" aria-label="Harness">
        <button class="fold" :aria-expanded="!formFolded" @click="formFolded = !formFolded">{{ formFolded ? 'Show form' : 'Hide form' }}</button>
        <ConfigForm ref="formRef" v-model="config" v-model:mcp-error="mcpError" :models="models" :models-error="modelsError || infoError" :model-info="modelInfo" :harness-names="harnessNames" :loaded="loaded" :dirty="dirty()" :saved="saved" :saving="saving" :error="shown(formError, names)" @refresh-models="refreshModels" @load="load" @save-as="saveAs" />
      </section>
      <main class="col stage" ref="stage">
        <h2 class="head sr-only">Workbench</h2>
        <div v-if="restored && composerOn" class="hint" role="status">{{ t('app.restored') }}<template v-if="strippedDraft">. {{ t('app.restoredStripped') }}</template> <button @click="discardDraft">Discard</button></div>
        <div v-if="fromBench && composerOn" class="hint from-bench" role="status">{{ fromBenchText }} <button aria-label="Dismiss" @click="fromBench = undefined">×</button></div>
        <template v-if="composerOn">
        <label for="workdir" class="film-hide" :title="t('h.workdir')">Workdir</label>
        <div class="browse film-hide" @keydown.esc="browse = null">
        <div class="row">
          <input id="workdir" type="text" v-model="workdir" placeholder="/path/to/project">
          <button @click="browse ? (browse = null) : browseTo(workdir)">{{ browse ? 'Close' : 'Browse…' }}</button>
          <button @click="createDemo">Create demo project</button>
        </div>
        <div v-if="workdirError" class="err" role="alert">{{ shown(workdirError, names) }}</div>
        <div v-if="browse" class="backdrop" @click="browse = null"></div><!-- a click anywhere else closes the dropdown -->
        <div v-if="browse" class="picker">
          <div class="row"><code>{{ browse.path }}</code><button @click="workdir = browse.path; browse = null">Use this folder</button></div>
          <div class="dirs">
            <button v-if="browse.parent" class="dir" @click="browseTo(browse.parent)">..</button>
            <button v-for="d in browse.dirs" :key="d.path" class="dir" @click="browseTo(d.path)">{{ d.name }}/</button>
            <div v-if="!browse.dirs.length" class="muted">{{ t('app.noFolders') }}</div>
          </div>
        </div>
        </div>
        <label for="task" :title="t('h.task')">Task</label>
        <textarea id="task" ref="taskRef" v-model="task" class="task" @keydown.meta.enter.prevent="runKey" @keydown.ctrl.enter.prevent="runKey"></textarea>
        </template>
        <div v-if="refusal" class="warn">{{ shown(refusal, names) }} <button v-if="refusalFix" @click="refusalFix.go()">{{ refusalFix.text }}</button></div>
        <div class="row run-row" :class="{ stuck: !runId || canAbort(), 'compose-bar': bar }" @keydown.esc="bar && escClose()">
          <template v-if="bar"><button id="edit-next" ref="editRef" @click="editNext">Edit next run</button> <span class="task-line">{{ showableText(shown(task.trim().split('\n')[0], names)) }}</span></template>
          <button class="primary" :title="composerOn ? t('app.runKeys') : bar && runBlock || undefined" @click="start" :disabled="!canRun()">{{ runId ? 'Run next' : 'Run' }}</button>
          <button v-if="canAbort()" @click="abort" :disabled="!canAbort()">Abort</button>
          <span aria-live="polite"><button v-if="waiting" class="link" @click="toApproval">waiting for your approval ↓</button><span v-else-if="running()" class="chip">running · turn {{ turnNow }}</span></span>
          <span v-if="runBlock && !bar" class="muted">{{ runBlock }}</span>
          <span class="err" role="alert">{{ shown(error, names) }}</span>
        </div>
        <Preview v-if="composerOn" :config="config" :base="baseConfig" :task="task" :info="modelInfo" :mcp-error="mcpError" :quiet="!config.backend.model" />
        <div v-if="canCheck()" class="row" style="margin:8px 0">
          <button @click="check">Check</button>
          <span class="muted">{{ t('app.checkNote') }}</span>
        </div>
        <Groups v-if="groupsOpen" :a="groupA" :b="groupB" :names="names" :labels="runLabels" @close="showGroups(false)" />
        <div v-else-if="runId" class="run-view" style="display: contents" @keydown.esc="escClose">
        <div class="run-head" :class="{ stuck: !canAbort() }">
          <span class="rh">
          <b>{{ runHarness }}</b>
          <span>{{ shown(runModelName, { ...names, models: [...names.models, runModelName] }) }}</span>
          <span class="muted">run</span> <code>{{ runId }}</code>
          <span v-if="head" class="muted">{{ new Date(head.started).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }}</span>
          <span :class="['chip', reasonTone(doneReason ?? 'running')]" :title="doneReason === 'final' ? t('run.finalTitle') : undefined">{{ reasonLabel(doneReason, headCheck) }}</span>
          <span v-if="endText" class="muted">{{ endText }}</span>
          <span v-if="headVerdict" :class="['chip', 'solid', headVerdict === 'PASS' ? 'ok' : 'err']">{{ headVerdict }}</span>
          <button v-if="!exampleOpen && harnessNames.includes(runHarness)" :title="shown(`${runHarness}: ${t('run.loadHint')}`, names)" @click="load(runHarness, true)">Load into form</button>
          <template v-if="compareId"><span>· vs <b>{{ runs.find(r => r.id === compareId)?.harness }}</b> <code>{{ compareId }}</code></span><button class="link" @click="compareWith('')">Stop comparing</button></template>
          <span v-if="compareError" class="muted">{{ compareError }}</span>
          </span>
          <button aria-label="Close run" @click="close">×</button>
        </div>
        <div v-if="doneReason" class="outcome">
          <span>{{ ended.answer === undefined ? t('run.noAnswer') : shown(t(ended.final ? 'run.answer' : 'run.lastReply', { text: ended.answer }), outcomeNames) }}</span>
          <span v-if="ended.check" :class="ended.check.passed ? 'ok' : 'err'">{{ shown(t(ended.check.passed ? 'run.checkPassed' : 'run.checkFailed', { cmd: ended.check.command }), outcomeNames) }}</span>
        </div>
        <ContextBar :events="events" :num-ctx="runWindow(events)" />
        <Trace :events="events" :live="live" :task="runTask" :names="names" :compare-events="compareId && !compareError ? compareEvents : undefined" :compare-id="compareId" @approve="approve" />
        </div>
        <template v-else>
        <div v-if="!runs.length" class="start">
          <h2 class="head">Start here</h2>
          <p class="muted">{{ t('start.lede') }}</p>
          <ol>
            <li><T k="start.example"><template #pass><button class="link" @click="openExample('059867d3', 'PASS')">PASS</button></template><template #fail><button class="link" @click="openExample('d63e9548', 'FAIL')">FAIL</button></template></T></li>
            <li><T k="start.bench"><template #bench><button class="link" @click="openExamples">{{ t('start.benchLink') }}</button></template></T></li>
            <li>{{ t('start.run') }}</li>
          </ol>
        </div>
        </template>
      </main>
      <aside id="runs" class="col rail" aria-label="Runs">
        <h2 class="head">Runs <button class="link" @click="openExample('059867d3', 'PASS')">Example runs</button> <button class="link" @click="openExamples">Example bench →</button></h2>
        <input ref="filterRef" type="search" v-model="runFilter" aria-label="Filter runs" :aria-keyshortcuts="keysOn ? '/' : undefined" placeholder="harness, task, reason, id">
        <div v-if="groupA.length || groupB.length" class="abbar">
          <span class="ab-marks"><button v-for="g in (['A', 'B'] as const)" :key="g" :aria-pressed="railOnly === g" :disabled="!marked(g).length" :title="t(`runs.only${g}`)" @click="railOnly = railOnly === g ? '' : g">{{ g }}: {{ marked(g).length }}</button><button ref="clearRef" aria-label="Clear marks" :title="t('runs.clearMarks')" @click="clearMarks">Clear</button></span>
          <button v-if="!groupsOpen && groupA.length && groupB.length" :title="t('runs.compareGroups')" @click="showGroups(true)">Compare groups</button>
        </div>
        <div v-else-if="cleared" class="abbar"><span>{{ t('runs.cleared', { a: Object.values(cleared).filter(g => g === 'A').length, b: Object.values(cleared).filter(g => g === 'B').length }) }} <button ref="undoRef" class="link" aria-label="Undo clear marks" @click="undoClear">Undo</button></span></div>
        <div class="runs" role="group" aria-label="Run cards, the arrow keys move between them" @keydown="railKey">
          <div v-if="runFilter && !listed.length" class="muted">{{ shown(t('app.noMatch', { q: runFilter }), names) }} <button @click="runFilter = ''">Clear</button></div>
          <div v-for="{ r, head, sub } in listed" :key="r.id" :class="{ card: 1, session: r.session, sub, on: r.id === runId, b: r.id === compareId && !groupsOpen }" :style="{ '--acts': +canCompare(r.id) + (markable(r) ? 2 : 0) }" @focusin="railAt = r.id">
            <button :ref="el => el ? railCards.set(r.id, el as HTMLElement) : railCards.delete(r.id)" class="open" :tabindex="r.id === railCur ? undefined : -1" @click="open(r.id, r.task, r.active)">
              <span class="line segs"><b>{{ r.harness }}</b><span v-if="head">session {{ head.session.slice(0, 4) }}…</span><span v-if="sub">↳ subagent {{ r.agentType ?? r.agent }}</span><span v-else-if="head">main</span></span>
              <span class="line muted meta"><span class="chips"><span :class="['chip', reasonTone(r.reason ?? 'running')]" :title="summaryCause(r.reason, r.turns) && t(summaryCause(r.reason, r.turns)!.k, summaryCause(r.reason, r.turns)!.p)">{{ reasonLabel(r.reason, r.check) }}</span> <span v-if="checkVerdict(r.check)" :class="['chip', 'solid', r.check ? 'ok' : 'err']">{{ checkVerdict(r.check) }}</span></span><span v-if="head?.subagents">{{ tn('count.subagents', head.subagents) }}</span><span>{{ when(r.started) }}</span><span v-if="r.turns != null">{{ tn('count.turns', r.turns) }}</span><span v-if="r.toolCallCount != null">{{ tn('count.calls', r.toolCallCount) }}</span></span>
              <span class="line muted task" :title="shown(showableText(r.task), names)">{{ shown(showableText(r.task), names) }}</span>
            </button>
            <div v-if="canCompare(r.id) || markable(r)" class="actions">
              <button v-if="canCompare(r.id)" :tabindex="r.id === railCur ? undefined : -1" :title="t('trace.compare')" :aria-pressed="compareId === r.id" :aria-label="`Compare ${runName(r)} with the open run`" @click="compareWith(compareId === r.id ? '' : r.id)">⇄</button>
              <template v-if="markable(r)"><button v-for="g in (['A', 'B'] as const)" :key="g" :tabindex="r.id === railCur ? undefined : -1" :class="{ mark: 1, on: marks[r.id] === g }" :aria-pressed="marks[r.id] === g" :aria-label="`Mark ${runName(r)} run as ${g} (${g === 'A' ? 'before' : 'after'})`" :title="t(`runs.mark${g}`)" @click="mark(r.id, g)">{{ g }}</button></template>
            </div>
          </div>
        </div>
      </aside>
    </div>
    <dialog ref="settings" aria-labelledby="settings-title">
      <form method="dialog">
        <h3 id="settings-title">Settings</h3>
        <fieldset>
          <legend>Language</legend>
          <label v-for="l in LANGS" :key="l"><input type="radio" name="lang" :value="l" :autofocus="l === lang" :checked="l === lang" @change="setLang(l)"> {{ langName(l) }}</label>
        </fieldset>
        <label><input type="checkbox" :checked="film" @change="filmMode(($event.target as HTMLInputElement).checked)"> Film mode</label>
        <p class="muted">{{ t('settings.filmNote') }}</p>
        <label><input type="checkbox" :checked="keysOn" @change="setKeys(($event.target as HTMLInputElement).checked)"> Keyboard shortcuts</label>
        <p class="muted">{{ t('settings.keysNote') }}</p>
        <button>Close</button>
      </form>
    </dialog>
  </div>
</template>
