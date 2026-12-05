<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import Anatomy from './Anatomy.vue'
import ReqDiff from './ReqDiff.vue'
import Sources from './Sources.vue'
import { t, tn, T } from './i18n'
import type { Delta, HarnessEvent } from './api'
import { mcpApprovalServer, mcpCounts, showableText, UNTIL_BASH, PROMPT_HOOK } from '../../src/core/events'
import { analyzeTrace, analysisCells } from '../../src/core/analyze'
import { diffsBySeq, versusBySeq, sourcesOf } from './reqDiffs'
import { lineLabels, type Source } from '../../src/core/sources'
import { isNoChange, type ReqDiff as ReqDiffT } from '../../src/core/diff'
import { anatomies, anatomyLine } from '../../src/core/anatomy'
import { film, filmDeep, filmText, namesIn, shown, type FilmNames } from './film'
import { endCause } from './runInfo'
import { analysisWords, dur } from './benchInfo'
// approvable is a Boolean-typed prop, so Vue casts an ABSENT value to `false` (not `undefined`).
// App.vue's live Workbench never passes this prop and needs the opposite default -- only a
// finished/replayed trace (Bench.vue, Diff.vue) opts out by passing `false` explicitly.
// `live` is only ever set by the live Workbench; a replayed trace (Bench.vue, Diff.vue) omits it.
// `bars` is what belongs to a whole trace: the anatomy strip, the summary line and the knobs not sent. Diff.vue passes
// `false` for a turn pair, which is one turn of a trace its page already sums up.
const props = withDefaults(defineProps<{ events: HarnessEvent[]; live?: Delta; task?: string; approvable?: boolean; bars?: boolean; names?: FilmNames; compareEvents?: HarnessEvent[]; compareId?: string }>(), { approvable: true, bars: true, live: () => ({}) })
const emit = defineEmits<{ approve: [callId: string, ok: boolean] }>()
/** `names`: the models and servers the page knows of (the trace names no server, and a live run's knobs_off comes before its first model). */
const names = computed(() => ({ models: [...namesIn(props.events).models, ...props.compareEvents ? namesIn(props.compareEvents).models : [], ...props.names?.models ?? []], urls: props.names?.urls ?? [] }))
/** What the screen shows: in film mode a copy with model names, servers and paths replaced. */
const shownEvents = computed(() => film.value ? filmDeep(props.events, names.value) : props.events)
/** Why the run ended, as shown; empty when there is no cause or its message is empty (no stray separator). */
const endText = computed(() => { const c = endCause(props.events); return c ? shown(t(c.k, c.p), names.value) : '' })
/** A live approval shows the real command, film mode or not: you approve what executes. As in the terminal's question, what a
 *  screen would act on (a bidi override, a C1 control) is an escape; a newline and a tab stay. */
const shownCommand = (c: unknown) => showableText(typeof c === 'string' ? c : c == null ? '' : JSON.stringify(c, null, 2))
const command = (seq: number) => shownCommand((props.events.find(e => e.seq === seq) as Extract<HarnessEvent, { type: 'approval_required' }>).call.args.command)

/** The same words as the CLI line (cli.ts describe). */
const hookWhat = (e: Extract<HarnessEvent, { type: 'prompt_hook' }>) => e.chars ? `${e.chars} chars of context`
  : `no context (${e.error === 'spawn' ? 'spawn failed' : e.error ?? (e.exitCode ? `exit ${e.exitCode}` : 'empty')})`
const turns = computed(() => {
  const map = new Map<number, HarnessEvent[]>()
  for (const e of shownEvents.value) { if (!map.has(e.turn)) map.set(e.turn, []); map.get(e.turn)!.push(e) }
  return [...map.entries()]
})
const answered = computed(() => {
  const ids = new Set(props.events.filter(e => e.type === 'tool_result').map(e => (e as any).callId))
  // A server-start approval never produces a tool_result; once the server has started (or the
  // run has ended some other way), treat every mcp: approval as answered so its buttons don't
  // stay live forever and a second click doesn't 404.
  if (props.events.some(e => e.type === 'mcp_server_start' || e.type === 'done')) {
    for (const e of props.events) if (e.type === 'approval_required' && mcpApprovalServer(e.call.name)) ids.add(e.call.callId)
  }
  // Nor does an untilBash approval. The run waits on it, so any later event means it was answered.
  const lastSeq = props.events.length ? props.events[props.events.length - 1].seq : -1
  for (const e of props.events) if (e.type === 'approval_required' && (e.call.name === UNTIL_BASH || e.call.name === PROMPT_HOOK) && e.seq < lastSeq) ids.add(e.call.callId)
  return ids
})
const analysis = computed(() => analyzeTrace(shownEvents.value))
const summary = computed(() => shownEvents.value.length ? analysisWords(analysisCells(analysis.value), { full: true, unanswered: analysis.value.unanswered }) : '')
/** callId → the turn whose request first went out without that result. */
const stubbedAt = computed(() => {
  const m = new Map<string, number>(), s = analysis.value.stubs
  if (s !== 'unknown') for (const st of s) for (const it of st.items) if (it.callId && !m.has(it.callId)) m.set(it.callId, st.turn)
  return m
})
/** Long output is folded to its first lines on screen only; the events and the raw inspector keep the whole text. */
const FOLD = 12
const unfolded = reactive(new Set<number>())
const fold = (seq: number, text: string, never = false) => {
  const lines = text.split('\n')
  return lines.length > FOLD && !never && !unfolded.has(seq) ? { text: lines.slice(0, FOLD).join('\n'), total: lines.length } : { text, total: 0 }
}
const toggle = (seq: number) => { if (unfolded.has(seq)) unfolded.delete(seq); else unfolded.add(seq) }
/** "turn 2 · 1.9 s · 500 tok"; the setup (turn 0) has no head. */
const turnHead = (turn: number, evs: HarnessEvent[]) => {
  const r = evs.find((e): e is Extract<HarnessEvent, { type: 'llm_response' }> => e.type === 'llm_response')
  return `turn ${turn}` + (r ? ` · ${dur(r.latencyMs, true)}` : '') + (r?.usage?.promptTokens !== undefined ? ` · ${r.usage.promptTokens} tok` : '')
}
/** The notes run.ts appends to a tool's output (loop.maxRepeats, tools.editMissEscalation), apart from what the tool said: the harness at work is what is being tuned. */
const NOTE = /\n(note: (?:identical call #\d+ (?:in this run|since the last file change)|miss #\d+ on .+ — read the file again with read_file before editing it, or rewrite it with write_file))$/
const toolNotes = (output: string) => {
  const notes: string[] = []
  for (let m; (m = NOTE.exec(output)); output = output.slice(0, m.index)) notes.unshift(m[1])
  return { body: output, notes }
}
const pretty = (v: unknown) => JSON.stringify(v, null, 2)
/** The raw request/response dump, once per event object: a live delta re-renders every turn, and an event never changes after it arrives (a film copy is a new object). */
const rawText = new WeakMap<object, string>()
const raw = (e: HarnessEvent) => rawText.get(e) ?? (rawText.set(e, pretty(e.type === 'llm_request' ? e.payload : (e as Extract<HarnessEvent, { type: 'llm_response' }>).raw)), rawText.get(e)!)
/** The CLI's knobs_off line: what the file sets and was not sent, and who said so. */
const knobsOff = computed(() => shownEvents.value.flatMap(e => e.type === 'knobs_off' ? e.off.map(o => ({ knob: o.knob, value: JSON.stringify(o.value), reason: o.reason })) : []))
/** The anatomy of every request the trace shows, and the same by event seq: counts only, from the trace as recorded. */
const anat = computed(() => anatomies(props.events))
/** Strip column click: open that turn's inspector (view A) and scroll to it. */
const turnEls = new Map<number, HTMLElement>()
const strip = ref<{ $el?: HTMLElement }>()
/** The turn a jump landed on, lit for 1.2 s. */
const flashTurn = ref<number>()
let flashTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(flashTimer))
function pick(turn: number) {
  flashTurn.value = turn
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => { flashTurn.value = undefined }, 1200)
  const el = turnEls.get(turn)
  const d = el?.querySelector('details.inspector') as HTMLDetailsElement | null
  if (d) d.open = true
  ;(d ?? el)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
/** Computed from the events as recorded (cached per event), then filmed: the result is small, the bodies are not. */
const filmed = new WeakMap<object, { key: string; out: unknown }>()
/** f once per (object, names): a new event must not rebuild every block. */
const filmOnce = <T extends object>(x: T, f: (x: T, n: FilmNames) => T): T => {
  const key = JSON.stringify(names.value), c = filmed.get(x)
  if (c?.key === key) return c.out as T
  const out = f(x, names.value); filmed.set(x, { key, out }); return out
}
const filmedDiff = (d: ReqDiffT): ReqDiffT => filmOnce(d, filmDeep)
/** Inspectors that are open, by turn: sources and line labels are read only for these. */
const openTurns = reactive(new Set<number>())
const onToggle = (turn: number, ev: Event) => { if ((ev.target as HTMLDetailsElement).open) openTurns.add(turn); else openTurns.delete(turn) }
const eventBySeq = computed(() => new Map(props.events.map(e => [e.seq, e])))
/** seq of an llm_request → seq of the llm_request before it (the pair diffsBySeq compares). */
const prevReq = computed(() => {
  const m = new Map<number, number>()
  let p: number | undefined
  for (const e of props.events) if (e.type === 'llm_request') { if (p !== undefined) m.set(e.seq, p); p = e.seq }
  return m
})
const filmSources = (s: Source[], n: FilmNames): Source[] => s.map(x => ({ ...x, where: filmText(x.where, n), label: filmText(x.label, n), text: filmText(x.text, n) }))
/** The sources of a request as recorded (cached per event), filmed once per array in film mode. */
const sourcesAt = (seq: number | undefined): Source[] | undefined => {
  const e = seq === undefined ? undefined : eventBySeq.value.get(seq), s = e && sourcesOf(e)
  return s && film.value ? filmOnce(s, filmSources) : s
}
/** line → label, once per sources array; from filmed sources in film mode, so keys and labels match the filmed diff. */
const labelCache = new WeakMap<Source[], Map<string, string>>()
const labelsAt = (seq: number | undefined) => {
  const s = sourcesAt(seq)
  if (!s) return undefined
  let m = labelCache.get(s)
  if (!m) labelCache.set(s, m = lineLabels(s))
  return m
}
const diffBySeq = computed(() => {
  const m = diffsBySeq(props.events)
  return film.value ? new Map([...m].map(([k, d]) => [k, filmedDiff(d)])) : m
})
/** The same against the other run's same-numbered request; the bodies are read as recorded, only the result is filmed. */
const versusBySeqM = computed(() => {
  const m = props.compareEvents ? versusBySeq(props.events, props.compareEvents) : new Map()
  return film.value ? new Map([...m].map(([k, v]) => [k, v.diff ? { ...v, diff: filmedDiff(v.diff) } : v])) : m
})
/** seq of each llm_request that differs from the other run's (or has no counterpart there), in run order. */
const differing = computed(() => [...versusBySeqM.value].filter(([, v]) => v.missing || (v.diff && !isNoChange(v.diff))).map(([seq]) => seq).sort((a, b) => a - b))
const differTurns = computed(() => new Set(differing.value.map(s => eventBySeq.value.get(s)?.turn)))
const requestCount = computed(() => props.events.filter(e => e.type === 'llm_request').length)
const anatBySeq = computed(() => new Map(anat.value.map(x => [x.seq, x.a])))
// The current turn is "open" from its llm_request until its llm_response; the live bubble shows the streamed text meanwhile,
// and stays (without the cursor) if the run ended first, since that text is not in the trace.
const done = computed(() => props.events.some(e => e.type === 'done'))
const openTurn = computed(() => {
  const last = props.events.at(-1)?.turn
  const evs = props.events.filter(e => e.turn === last)
  return evs.some(e => e.type === 'llm_request') && !evs.some(e => e.type === 'llm_response')
})
const liveText = computed(() => (props.live.reasoning ?? '') + (props.live.content ?? ''))
const liveTok = computed(() => Math.ceil(liveText.value.length / 4))
</script>
<template>
  <div v-if="bars && summary" class="analysis" :title="t('h.analysis')">{{ summary }}</div>
  <div v-for="(k, i) in bars ? knobsOff : []" :key="i" class="warn"><T k="trace.notSent"><template #knob>{{ k.knob }}</template><template #value>{{ k.value }}</template><template #reason><code>{{ k.reason }}</code></template></T></div>
  <div v-if="compareEvents && requestCount && (differing.length || versusBySeqM.size === requestCount)" class="vs-summary muted">{{ differing.length ? t('trace.vsSummary', { id: compareId ?? '', n: differing.length, m: requestCount, turn: eventBySeq.get(differing[0])?.turn ?? 0 }) : t('trace.vsSame', { id: compareId ?? '' }) }}</div>
  <Anatomy v-if="bars" ref="strip" :items="anat" @pick="pick" />
  <div v-if="task" class="ev user">{{ shown(task, names) }}</div>
  <div v-for="[turn, evs] in turns" :key="turn" class="turn" :class="{ flash: flashTurn === turn }" :ref="(el: any) => { el ? turnEls.set(turn, el) : turnEls.delete(turn) }">
    <div v-if="turn > 0" class="turn-head">{{ turnHead(turn, evs) }} <button v-if="differTurns.has(turn)" class="chip warn" @click="pick(turn)">differs</button></div>
    <template v-for="e in evs" :key="e.seq">
      <template v-if="e.type === 'llm_response'">
        <div v-if="e.reasoning" class="ev think"><details class="think"><summary>thinking · {{ tn('count.lines', e.reasoning.split('\n').length) }}</summary><div class="muted">{{ e.reasoning }}</div></details></div>
        <div class="ev assistant">{{ (typeof e.content === 'string' ? e.content : '').trim() || t('trace.emptyContent') }}<small v-if="e.costUsd !== undefined" class="muted"> · ${{ Number(e.costUsd.toPrecision(4)) }}</small></div>
      </template>
      <div v-else-if="e.type === 'parse_error'" class="ev parse_error">parse error: {{ e.message }}<span v-if="e.droppedChars"> · {{ tn('trace.dropped', e.droppedChars) }}</span></div>
      <div v-else-if="e.type === 'tool_call'" class="ev tool_call">{{ e.call.name }} {{ pretty(e.call.args) }}</div>
      <div v-else-if="e.type === 'approval_required' && !answered.has(e.call.callId)" class="ev approval" :role="props.approvable !== false ? 'alert' : undefined">
        <template v-if="props.approvable !== false">
          <T v-if="mcpApprovalServer(e.call.name)" k="trace.askMcp"><template #name><code>{{ mcpApprovalServer(e.call.name) }}</code></template><template #cmd><code>{{ command(e.seq) }}</code></template></T>
          <T v-else-if="e.call.name === PROMPT_HOOK" k="trace.askHook"><template #cmd><code>{{ command(e.seq) }}</code></template></T>
          <T v-else-if="e.call.name === UNTIL_BASH" k="trace.askUntil"><template #cmd><code>{{ command(e.seq) }}</code></template></T>
          <T v-else k="trace.askRun"><template #cmd><code>{{ command(e.seq) }}</code></template></T>
          <button @click="emit('approve', e.call.callId, true)">Allow</button> <button @click="emit('approve', e.call.callId, false)">Deny</button>
        </template>
        <template v-else>approval_required: <code>{{ shownCommand(e.call.args.command) }}</code> ({{ t('trace.autoApproved') }})</template>
      </div>
      <div v-else-if="e.type === 'final_check'" class="ev tool_result" :class="{ err: !e.passed }">final check <code>{{ e.command }}</code>: {{ e.passed ? 'passed' : t('trace.checkFailed') }}<template v-if="!e.passed"><br>{{ e.output }}</template></div>
      <div v-else-if="e.type === 'context_reset'" class="ev parse_error">{{ tn('trace.reset', e.chars) }}</div>
      <div v-else-if="e.type === 'proxy_note'" class="ev muted">
        <template v-if="e.kind === 'compaction'">compaction · {{ t('trace.compaction') }}</template>
        <template v-else>auxiliary · {{ e.model }}<template v-if="e.error !== undefined"> · failed: {{ e.error }}</template><template v-else><template v-if="e.usage"> · {{ e.usage.promptTokens }}+{{ e.usage.completionTokens }} tok</template><template v-if="e.latencyMs !== undefined"> · {{ dur(e.latencyMs, true) }}</template></template></template>
      </div>
      <div v-else-if="e.type === 'prompt_hook'" class="ev muted">{{ t('trace.promptHook', { what: hookWhat(e) }) }}</div>
      <div v-else-if="e.type === 'notes_loaded'" class="ev muted">notes: {{ e.ids.length }} loaded · {{ e.chars }} chars</div>
      <div v-else-if="e.type === 'note_written'" class="ev muted"><template v-if="e.error !== undefined">note not written: {{ e.error }}</template><template v-else-if="e.notes.length"><template v-for="n in e.notes" :key="n.id">note: {{ n.text }}<br></template></template><template v-else>note: nothing new</template></div>
      <div v-else-if="e.type === 'mcp_server_start'" class="ev tool_call">
        mcp <code>{{ e.server }}</code>: {{ mcpCounts(e) }}
      </div>
      <template v-else-if="e.type === 'tool_result'"><template v-for="p in [toolNotes(e.output)]" :key="e.seq">
        <div class="ev tool_result" :class="{ err: e.error }">{{ fold(e.seq, p.body, e.error).text }} <button v-if="fold(e.seq, p.body, e.error).total" class="link" @click="toggle(e.seq)">show all ({{ fold(e.seq, p.body, e.error).total }} lines)</button><small v-if="e.truncated" class="warn"> [truncated]</small><small v-if="stubbedAt.has(e.callId)" class="stubbed"> [stubbed at t{{ stubbedAt.get(e.callId) }}]</small></div>
        <div v-for="(n, i) in p.notes" :key="i" class="ev harness">{{ n }}</div>
      </template></template>
      <div v-else-if="e.type === 'error'" class="ev error">{{ e.message }}<br>{{ e.body }}</div>
      <div v-else-if="e.type === 'done'" class="ev" :class="{ parse_error: e.reason === 'final' && e.toolCallCount === 0 }"><b>done: {{ e.reason }}</b> · {{ e.turns }} turns · {{ e.toolCallCount }} tool calls<span v-if="endText"> · {{ endText }}</span><span v-if="e.reason === 'final' && e.toolCallCount === 0"> · {{ t('trace.quit') }}</span></div>
    </template>
    <div v-if="turn === events.at(-1)?.turn && openTurn && (liveText || !done)" class="ev assistant">
      <small class="muted">{{ live.content ? t('trace.answering') : t('trace.thinkingLive') }}<span v-if="liveText"> ~{{ liveTok }} tok</span><span v-if="done"> · {{ t('trace.partial') }}</span></small>
      <div v-if="live.reasoning" class="muted">thinking: {{ shown(live.reasoning, names) }}</div>{{ shown(live.content ?? '', names) }}<span v-if="!done">▍</span>
    </div>
    <details class="inspector" @toggle="onToggle(turn, $event)"><summary>{{ turn === 0 ? 'setup' : `turn ${turn}` }} — raw request / response</summary>
      <button v-if="bars" class="link" @click="strip?.$el?.scrollIntoView?.()">↑ overview</button>
      <template v-for="e in evs" :key="'raw' + e.seq">
        <template v-if="e.type === 'llm_request'"><template v-if="anatBySeq.get(e.seq)"><div class="hint" :title="t('trace.anatomySplit')">{{ anatomyLine(anatBySeq.get(e.seq)!) }}</div>
          <div v-if="!anatBySeq.get(e.seq)!.exact" class="hint">{{ t('trace.anatomyEstimate') }}</div>
          <div v-if="anatBySeq.get(e.seq)!.toolsInSystem" class="hint">{{ t('trace.anatomyToolsInSystem') }}</div>
          <div v-if="anatBySeq.get(e.seq)!.thinkingBlocks" class="hint">{{ t('trace.anatomyThinking') }}</div></template>          <ReqDiff v-if="diffBySeq.get(e.seq)" :diff="diffBySeq.get(e.seq)!" title="changes since the previous request"
            :labels-a="openTurns.has(turn) ? labelsAt(prevReq.get(e.seq)) : undefined" :labels-b="openTurns.has(turn) ? labelsAt(e.seq) : undefined" />
          <template v-if="versusBySeqM.get(e.seq)"><div v-if="versusBySeqM.get(e.seq)!.missing" class="muted">no request {{ versusBySeqM.get(e.seq)!.k }} there</div>
            <ReqDiff v-else :diff="versusBySeqM.get(e.seq)!.diff!" :title="`vs ${compareId} request ${versusBySeqM.get(e.seq)!.k}`" :hint="t('trace.reqDiffVs')" /></template><details v-if="openTurns.has(turn) && sourcesAt(e.seq)?.length"><summary :title="t('trace.sources')">sources ({{ sourcesAt(e.seq)!.length }})</summary><Sources :sources="sourcesAt(e.seq)!" /></details>
          <h4>request</h4><pre>{{ raw(e) }}</pre></template>
        <template v-if="e.type === 'llm_response'"><h4>response</h4><pre>{{ raw(e) }}</pre></template>
      </template>
    </details>
  </div>
</template>
