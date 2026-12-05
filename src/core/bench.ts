// src/core/bench.ts — result shape of `bench` and the pure helpers that summarise it. No fs, no process.
import { showable, type DoneReason, type HarnessEvent } from './events.js'
import { keyNote, type HarnessConfig } from './config.js'
import { costCheck, tokensGate, type Cost } from './evolve-cost.js'
import type { RunLite } from './evolve.js'
import { groupBy, mean, permP } from './stats.js'

export type BenchRun = {
  round: number; verdict: 'PASS' | 'FAIL'; reason: DoneReason | 'error'
  turns: number; toolCalls: number; parseErrors: number; lastError?: string; ms: number; workdir: string
  /** Id of the run's trace, runs/<trace>.jsonl. Absent when the run failed before it had one, and in JSON written before v2.0.3. */
  trace?: string
  /** description + schema characters every mcp server put in front of the model. Absent when the harness has no mcp server. */
  toolChars?: number
  /** Model time: the sum of the replies' latencyMs, 429 pauses left out. 0 when no reply came; absent in older JSON. */
  modelMs?: number
  /** Dollars the run's replies cost: the sum of their costUsd. Absent when the harness has no price or the server reported no usage. */
  costUsd?: number
  /** The biggest prompt + reply of the run, in the server's own tokens: how close it came to the window. Absent when the server reported no usage, and in older JSON. */
  peakTokens?: number
  /** The run's replies' prompt + completion tokens added up: what the run cost in the server's own tokens. 0 when no reply came at all; absent when replies came without usage, and in older JSON. */
  tokens?: number
  /** The prompt tokens of the run's first reply: what the harness puts in front of the model before any work. Absent when that reply had no usage. */
  firstPromptTokens?: number
  /** Calls per tool name, built-in and mcp: what the run did. Absent in JSON written before v2.59. */
  toolCounts?: Record<string, number>
  /** Lines of tool output the model saw (after any cut; a final newline is not a line). Absent in older JSON. */
  outputLines?: number
  /** The sum of the replies' usage.completion_tokens_details.reasoning_tokens. Absent when no reply reported it: a server that does not say is not a server that said 0. */
  reasoningTokens?: number
  /** Tool results that came back as errors — mcp or built-in. */
  toolErrors?: number
  /** Edits the read-before-edit guard refused. Absent when the harness had the guard off. */
  guardBlocks?: number
  /** Edits whose "old" did not occur exactly once. Absent in JSON written before v2.2. */
  editMiss?: number
  /** The task's name in a bench on the user's own tasks (bench --tasks). */
  task?: string
  /** Green tests of a task that counts them (polyglot); total is fixed per exercise, also for a run that died before its check. */
  tests?: { passed: number; total: number }
  /** The status that ended the run when it is one evolve stops on (isStop); the check did not run. */
  stop?: number
  /** That stop was a 429 after part of the reply had streamed: not retried. */
  stopMidReply?: boolean
}
export type BenchHarness = {
  name: string; config: HarnessConfig; pass: number; reasons: Record<string, number>
  median: { turns: number; toolCalls: number; ms: number }; runs: BenchRun[]
  /** What preflight learnt from the server: its window (Ollama: the harness's numCtx) and llama-server's build. Absent in JSON written before v2.27, and under the test backend. */
  server?: { nCtx?: number; build?: string }
  /** Sum of the runs' tests; set only when some run has them. */
  tests?: { passed: number; total: number }
}
export type BenchResult = { version: 1; date: string; task: string; taskName?: string; size?: number; node?: string; n: number; timeoutS: number; complete: boolean;
  /** bench --tasks: the repo (real path) and the commit its lhb-tasks.json was read from; taskName is 'tasks'. */
  tasksRepo?: string; tasksSha?: string; taskCount?: number; only?: string[]
  /** Set by Ctrl-C (or Stop bench on the page): no run of it is live any more, though its last .part stays. */
  stopped?: boolean; harnesses: BenchHarness[] }

/** One row of the Bench tab's file list. `model` (every model of the file) and the file name tell two bench files apart.
 *  `task` is taskLabel, showable; `rows` the first 8 harnesses' PASS counts by harness name (showable, 64 code points at most)
 *  and, when the file holds more than one model, the row's model (showable, whole, so film mode can mask it); `more` the harnesses left out. */
export type BenchFile = { file: string; date: string; model: string[]; complete: boolean; stopped?: boolean
  task: string; rows: { name: string; model?: string; pass: number; runs: number }[]; more?: number }
/** The run a `bench` process is executing right now, read from its still-unrenamed runs/<id>.jsonl.part. */
export type ActiveTrace = { id: string; harness: string; round: number; started: number; events: HarnessEvent[] }

/** demo and bench pass yes: true — that approves the harness files' mcpServers, loop.untilBash and hooks.userPrompt too, not only the model's commands. The Bench page shows the same words. */
export const autoApproves = (cmd: 'demo' | 'bench' | 'evolve') => `${cmd} approves everything without asking: the model's commands and the harness files' mcpServers, loop.untilBash and hooks.userPrompt, in fresh temp workdirs`

/** A value from a file, as the consent shows it: quoted, on one line, no character a screen would act on. */
const q = (v: unknown) => showable(JSON.stringify(v))

/** What a harness runs or hands over without asking, one line each; [] when nothing. `c` has passed validateConfig, overrides applied. */
export function unaskedLines(c: HarnessConfig): string[] {
  const key = c.backend.apiKeyEnv
  return [
    ...Object.entries(c.mcpServers ?? {}).map(([name, m]) => `mcp ${q(name)}: ${q([m.command, ...m.args ?? []])} — gets this process's whole environment${key ? `, except ${q(key)}` : ''}`),
    ...c.loop.untilBash ? [`loop.untilBash: ${q(c.loop.untilBash)}`] : [],
    ...c.hooks?.userPrompt ? [`hooks.userPrompt: ${q([c.hooks.userPrompt.command, ...c.hooks.userPrompt.args ?? []])}`] : [],
    ...c.tools.bashEnv?.length ? [`bash, loop.untilBash, task checks and setup get: ${q(c.tools.bashEnv)}`] : [],
  ]
}

/** A backend that comes from a file, not from the form: the model, the kind, the address, and where the key goes. */
export const backendLines = (c: HarnessConfig): string[] =>
  [`model ${q(c.backend.model)}, ${q(c.backend.kind)} at ${q(c.backend.baseUrl)}`, keyNote(c.backend) ?? 'no key']

/** The text a bench started from the page is accepted by: what each harness brings first, the job and its size, the approval last.
 *  The numbers are the caller's to check: they are printed as they are. */
export function benchConsent(job: { task: string; size?: number; n: number; timeoutS?: number }, harnesses: { name: string; config: HarnessConfig }[], backends: boolean): string {
  const per = job.n * (job.task === 'polyglot' ? job.size ?? 1 : 1)
  return [
    ...harnesses.flatMap(h => {
      const lines = [...unaskedLines(h.config), ...backends ? backendLines(h.config) : []]
      return lines.length ? [`${q(h.name)}:`, ...lines.map(l => `  ${l}`)] : [`${q(h.name)}: nothing besides the model's commands`]
    }),
    `task ${q(job.task)}${job.size ? `, size ${job.size}` : ''}, ${harnesses.length} harnesses × ${per} runs = ${harnesses.length * per} runs${job.timeoutS ? `, ${job.timeoutS} s each at most` : ''}`,
    autoApproves('bench'),
  ].join('\n')
}

/** The tasks `bench` runs and the largest size of each (0 = no sizes), for the page: tasks.ts reads files and cannot reach the browser. A test keeps the two equal. */
/** Most harnesses one bench may take. */
export const BENCH_MAX_HARNESSES = 8
export const DEMO_HARNESSES = ['bare', 'tuned-nothink', 'tuned-hermes']
/** tuned-nothink sets backend.think, which config.ts refuses on a hosted API (openai kind with a key): there demo runs tuned. */
export const demoHarnesses = (kind?: string, apiKeyEnv?: string): string[] => kind === 'openai' && apiKeyEnv ? DEMO_HARNESSES.map(h => h === 'tuned-nothink' ? 'tuned' : h) : DEMO_HARNESSES
export const BENCH_TASKS: Record<string, number> = { slug: 0, pool: 10, pool2: 10, pool3: 10, sift: 12, triage: 12, judge: 12, polyglot: 47 }

/** What the Bench page starts a task's size at: polyglot is slow, so 5 of its 47; the rest start at their largest. */
export const defaultSize = (task: string): number => task === 'polyglot' ? 5 : BENCH_TASKS[task]

/** Local time as YYYYMMDD-HHMMSS. */
export const stamp = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** The default name of a bench JSON, from local time: bench-YYYYMMDD-HHMMSS.json. */
export const benchFileName = (d: Date): string => `bench-${stamp(d)}.json`

/** Lower-middle element of the numerically sorted copy; [] → 0. Never mutates xs. */
export const median = (xs: number[]): number => xs.length ? [...xs].sort((a, b) => a - b)[(xs.length - 1) >> 1] : 0

/** Four of five `bare` runs are over 900 s: 1800s reads worse than 30:00. */
export const mmss = (ms: number): string => {
  const s = Math.round(ms / 1000)
  return s < 120 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 95% Wilson score interval of a PASS rate, as [low, high] in 0..1; no runs → undefined. At n = 3 it is wide on purpose: 1/3 is 0.06–0.79. */
export function wilson(pass: number, n: number, z = 1.96): [number, number] | undefined {
  if (n <= 0) return undefined
  const p = pass / n, z2 = z * z
  const center = (p + z2 / (2 * n)) / (1 + z2 / n)
  const half = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / (1 + z2 / n)
  return [Math.max(0, center - half), Math.min(1, center + half)]
}

/** Calls per run by tool, over the runs that counted them: "bash 2.5 read_file 1"; '-' when none did. */
const toolsCell = (runs: BenchRun[]): string => {
  const rs = runs.filter(r => r.toolCounts), names = [...new Set(rs.flatMap(r => Object.keys(r.toolCounts!)))].sort()
  return rs.length ? names.map(k => `${k} ${Number(mean(rs.map(r => r.toolCounts![k] ?? 0)).toFixed(1))}`).join(' ') || '0' : '-'
}
const meanCell = (xs: (number | undefined)[]): string => { const v = xs.flatMap(x => x ?? []); return v.length ? String(Number(mean(v).toFixed(1))) : '-' }

/** The wide columns of each harness, in order: turns, tokens, model time, dollars per success on the tasks shared with the base
 *  (the first harness on the same model), then tool use. A cost past evolve's tolerance against the base ends in "!", tok/ok also past its all-tokens gate; nothing is refused. */
export function wideCells(harnesses: BenchHarness[]): string[][] {
  const lite = (h: BenchHarness) => h.runs.map(r => ({ task: r.task ?? 'task', verdict: r.verdict, turns: r.turns, tokens: r.tokens, modelMs: r.modelMs ?? r.ms }))
  const pick = { turns: (r: RunLite) => r.turns, tokens: (r: RunLite) => r.tokens, time: (r: RunLite) => r.modelMs }
  return harnesses.map(h => {
    const base = harnesses.find(b => b.config.backend?.model === h.config.backend?.model)!
    const passes = lite(h).filter(r => r.verdict === 'PASS')
    const cell = (cost: Cost, f: (x: number) => string) => {
      const c = costCheck(lite(base), lite(h), cost, base.config.loop?.maxTurns ?? Infinity)
      const mark = base !== h && (c?.over || (cost === 'tokens' && tokensGate(lite(base), lite(h)))) ? '!' : ''
      if (c) return f(base === h ? c.before : c.after) + mark
      // Under MIN_SHARED the shared tasks judge nothing: the plain mean per pass, marked only by the all-tokens gate.
      const v = passes.flatMap(r => pick[cost](r) ?? [])
      return v.length ? f(mean(v)) + mark : '-'
    }
    const paid = h.runs.flatMap(r => r.verdict === 'PASS' && r.costUsd !== undefined ? r.costUsd : [])
    return [cell('turns', x => x.toFixed(1)), cell('tokens', x => String(Math.round(x))), cell('time', x => (x / 1000).toFixed(1)),
      paid.length ? String(Number(mean(paid).toPrecision(4))) : '-', toolsCell(h.runs), meanCell(h.runs.map(r => r.outputLines)), meanCell(h.runs.map(r => r.reasoningTokens))]
  })
}
export const WIDE_HEAD = ['turns/ok', 'tok/ok', 'model s/ok', '$/ok', 'tools', 'out lines', 'reason tok']

/** The numbers a p is computed on, per run: PASS, turns, seconds (model time, wall-clock in an old JSON), tokens, total calls, output lines, reasoning tokens. */
const P_NUMBERS: ((r: BenchRun) => number | undefined)[] = [
  r => +(r.verdict === 'PASS'), r => r.turns, r => (r.modelMs ?? r.ms) / 1000, r => r.tokens,
  r => r.toolCounts && Object.values(r.toolCounts).reduce((a, x) => a + x, 0), r => r.outputLines, r => r.reasoningTokens]
export const P_HEAD = ['p PASS', 'p turns', 'p s', 'p tok', 'p calls', 'p lines', 'p reason']

/** Per harness, one cell per number: "p (permutations)" of a two-sided test of the mean against the first harness on the same model, runs shuffled inside their task only.
 *  '-' for the base, a harness alone on its model, and a number no pair of tasks has on both sides. Computed here, never stored, so an old JSON has it too. */
export function pCells(harnesses: BenchHarness[]): string[][] {
  return harnesses.map(h => P_NUMBERS.map(f => pCell(harnesses, h, f)))
}

/** Only the PASS p of each harness, as pCells has it: what the page's vs base needs without the other six tests. */
export const pPass = (harnesses: BenchHarness[]): string[] => harnesses.map(h => pCell(harnesses, h, P_NUMBERS[0]))

/** One cell of pCells: the p of one number of `h` against its base. */
function pCell(harnesses: BenchHarness[], h: BenchHarness, f: (r: BenchRun) => number | undefined): string {
  const base = harnesses.find(b => b.config.backend?.model === h.config.backend?.model)!
  if (base === h) return '-'
  const by = (x: BenchHarness) => groupBy(x.runs, r => r.task ?? 'task', f)
  const a = by(base), b = by(h)
  const strata = [...b].filter(([t]) => a.has(t)).map(([t, bs]) => ({ a: a.get(t)!, b: bs }))
  if (!strata.length) return '-'
  const { p, perms } = permP(strata, 'two')
  return `${p.toFixed(3)} (${perms})`
}

/** The models of a bench, in the order the harnesses name them. */
export const benchModels = (harnesses: BenchHarness[]): string[] => [...new Set(harnesses.map(h => h.config.backend?.model ?? ''))].filter(Boolean)

/** `harness · model` when the file holds more than one model (--models), else the name as it is. Derived, never stored; the model is the file's text, so showable. */
export const rowNames = (harnesses: BenchHarness[]): string[] => {
  const multi = benchModels(harnesses).length > 1
  return harnesses.map(h => multi ? showable(`${h.name} · ${h.config.backend?.model ?? ''}`) : h.name)
}

/** The columns that only earn their width when a run measured them (tool chars and errors, med $, guard, editMiss, tests): the CLI table's, and the page's More columns. */
export function extraCols(harnesses: BenchHarness[]): { head: string[]; rows: string[][] } {
  // A bench of built-in harnesses prints exactly the table it printed before mcp existed.
  const tools = harnesses.some(h => h.runs.some(r => r.toolChars))
  const cost = harnesses.some(h => h.runs.some(r => r.costUsd !== undefined))
  const guard = harnesses.some(h => h.runs.some(r => r.guardBlocks !== undefined))
  const miss = harnesses.some(h => h.runs.some(r => r.editMiss !== undefined))
  const tests = harnesses.some(h => h.tests)
  const sum = (xs: (number | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0)
  return {
    head: [...tools ? ['toolChars', 'med errs'] : [], ...cost ? ['med $'] : [], ...guard ? ['guard'] : [], ...miss ? ['editMiss'] : [], ...tests ? ['tests'] : []],
    rows: harnesses.map(h => [
      // toolChars is the same in every run of a harness, so it is taken, not averaged.
      ...tools ? [String(h.runs.find(r => r.toolChars)?.toolChars ?? '-'), String(median(h.runs.map(r => r.toolErrors ?? 0)))] : [],
      ...cost ? [h.runs.some(r => r.costUsd !== undefined) ? String(Number(median(h.runs.flatMap(r => r.costUsd ?? [])).toPrecision(4))) : '-'] : [],
      // Sums, not medians: a median of five small integers is 0 and hides the signal. An arm whose
      // runs never defined guardBlocks had the guard off and could not produce one — "-", not 0.
      ...guard ? [h.runs.some(r => r.guardBlocks !== undefined) ? String(sum(h.runs.map(r => r.guardBlocks))) : '-'] : [],
      ...miss ? [String(sum(h.runs.map(r => r.editMiss)))] : [],
      ...tests ? [h.tests ? `${h.tests.passed}/${h.tests.total}` : '-'] : [],
    ]),
  }
}

/** `wide` adds the tool-use and per-success columns; without it the table is what it always was. */
export function formatTable(harnesses: BenchHarness[], opts: { wide?: boolean } = {}): string {
  const extra = extraCols(harnesses), tests = harnesses.some(h => h.tests)
  const head = ['harness', 'PASS', '95% CI', 'reasons', 'med turns', 'med s', ...extra.head, ...opts.wide ? [...WIDE_HEAD, ...P_HEAD] : []]
  const ps = opts.wide ? pCells(harnesses) : []
  const wide = opts.wide ? wideCells(harnesses).map((c, i) => [...c, ...ps[i]]) : []
  const names = rowNames(harnesses)
  const rows = harnesses.map((h, i) => [
    names[i], `${h.pass}/${h.runs.length}`,
    wilson(h.pass, h.runs.length)?.map(x => x.toFixed(2)).join('–') ?? '-',
    Object.entries(h.reasons).map(([k, v]) => `${k}×${v}`).join(' ') || '-',
    String(h.median.turns), String(Math.round(h.median.ms / 1000)),
    ...extra.rows[i],
    ...wide[i] ?? [],
  ])
  const w = head.map((c, i) => Math.max(c.length, ...rows.map(r => r[i].length)) + 2)
  const line = (r: string[]) => r.map((c, i) => c.padEnd(w[i])).join('').trimEnd()
  return [line(head), ...rows.map(line), 'medians over all runs incl. failures; s = wall-clock per run',
    '95% CI = Wilson interval of the PASS rate; two harnesses whose intervals overlap are not told apart by this bench',
    ...opts.wide ? ['turns/ok, tok/ok, model s/ok: on 5+ tasks shared with the first harness of the same model, the mean over those tasks\' passes, and ! = dearer than evolve allows; under 5, a plain mean per pass. tok/ok also takes ! on any number of tasks when all the tokens per success (all the tokens, at 0 PASS in that harness) are over +10%, evolve\'s all-tokens gate. A JSON without model time falls back to wall-clock.',
      '$/ok = plain mean over all passes, never marked. tools, out lines, reason tok = mean per run. - = not reported',
      'p = two-sided permutation test of the mean (PASS: of the rate) against the first harness of the same model, runs shuffled inside their task; (n) = labellings tried, all of them up to 20000, else 20000 random ones. With many columns some p < 0.05 come by chance.'] : [],
    ...tests ? ['tests = green tests over all runs; no interval: the tests of one exercise are not independent'] : []].join('\n')
}

/** How many runs a bench makes: n per harness, per task of a tasks bench. */
export const benchTotal = (r: Pick<BenchResult, 'n' | 'harnesses' | 'taskCount'>): number => r.n * r.harnesses.length * (r.taskCount ?? 1)

/** `s` cut to n code points, … included, so no surrogate pair is split. */
export const cut = (s: string, n: number): string => { const cp = [...s]; return cp.length > n ? cp.slice(0, n - 1).join('') + '…' : s }

/** A bench's name on the page: its taskName, else the first line of its task, cut to 40 code points. The JSON is untrusted:
 *  a name or task that is not a string, or is blank, reads 'bench'. */
export const taskLabel = (r: Pick<BenchResult, 'taskName' | 'task'>): string => {
  const name = typeof r.taskName === 'string' ? r.taskName.trim() : ''
  return cut(name || (typeof r.task === 'string' ? r.task.trim().split('\n')[0].trim() : '') || 'bench', 40)
}

/** A run's heading on the Bench page: its round, and its task in a tasks bench. */
export const runTitle = (r: Pick<BenchRun, 'round' | 'task'>): string => `#${r.round}${r.task ? ` ${r.task}` : ''}`
