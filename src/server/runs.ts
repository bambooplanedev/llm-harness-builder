import { appendFile, readFile, readdir, mkdir, realpath, open, stat } from 'node:fs/promises'
import path from 'node:path'
import { TraceWriter, type Meta } from '../core/trace.js'
import { withNotes } from '../core/notes-run.js'
import { notesKey, notesPath } from '../core/notes.js'
import type { RunParams } from '../core/config.js'
import { keyRedactor } from '../core/redact.js'
import { showable, endedOnCheck, type HarnessEvent, type ToolCall } from '../core/events.js'
import type { Backend, Delta } from '../core/backends/types.js'
import { benchModels, taskLabel, cut, type BenchResult, type BenchFile, type ActiveTrace } from '../core/bench.js'
import { analyzeTrace, analysisCells, type AnalysisCells } from '../core/analyze.js'

/** `check`: what checked the run, true for PASS: its bench's verdict, else the final check it ended on; null when that is not known here; absent when nothing did. */
export type RunSummary = { id: string; harness: string; task: string; workdir: string; started: number; reason?: string; turns?: number; toolCallCount?: number; check?: boolean | null; active: boolean; session?: string; agent?: string; parent?: string; agentType?: string }
/** Live-only: fanned out to listeners, never written to the run file, no seq. */
export type DeltaMsg = Delta & { type: 'delta' }
type Listener = (e: HarnessEvent | DeltaMsg) => void
type Active = { abort: AbortController; approvals: Map<string, (ok: boolean) => void>; workdir: string; listeners: Set<Listener>; timer?: NodeJS.Timeout }

const APPROVAL_TIMEOUT_MS = 10 * 60_000
const CHUNK = 64 * 1024

/** Safe single path segment: no separators, so path.join can never leave the directory. */
export const safeName = (n: string) => /^[\w.-]{1,64}$/.test(n)

/**
 * First and last line of a run file without reading it whole: run files grow to hundreds of KB and are listed on every page
 * load. Then the whole lines read between the two, and whether that is all of them.
 */
async function firstAndLastLine(file: string): Promise<[string, string, string[], boolean]> {
  const fh = await open(file, 'r')
  try {
    const { size } = await fh.stat()
    if (size > 2 * CHUNK) {
      const head = Buffer.alloc(CHUNK), tail = Buffer.alloc(CHUNK)
      await fh.read(head, 0, CHUNK, 0); await fh.read(tail, 0, CHUNK, size - CHUNK)
      const h = head.toString('utf8'), t = tail.toString('utf8').trimEnd()
      const hn = h.indexOf('\n'), tn = t.lastIndexOf('\n')
      // the tail's first piece may be the end of a line: dropped
      if (hn !== -1 && tn !== -1) return [h.slice(0, hn), t.slice(tn + 1), t.slice(0, tn).split('\n').slice(1), false]
    }
  } finally { await fh.close() }
  const lines = (await readFile(file, 'utf8')).trim().split('\n')
  return [lines[0], lines[lines.length - 1], lines.slice(1, -1), true]
}

/** Thrown by start() when another run is already active in the same realpath'd workdir. */
export class WorkdirBusyError extends Error {
  constructor(workdir: string) { super(`a run is already active in this workdir: ${workdir}`) }
}

export class RunStore {
  private active = new Map<string, Active>()
  constructor(private dir: string) {}

  private file(id: string) { return path.join(this.dir, `${id}.jsonl`) }

  private isActiveIn(realWorkdir: string): boolean {
    for (const a of this.active.values()) if (a.workdir === realWorkdir) return true
    return false
  }

  async start(params: RunParams, backend?: Backend): Promise<string> {
    // runAgent redacts its own events; the meta line and the catch below write outside it. First, so nothing is reserved yet if this throws.
    const redact = keyRedactor(params.config.backend)
    const workdir = await realpath(params.workdir)
    // Check-and-reserve with no `await` between them: nothing else can run on this thread
    // in between, so two concurrent starts for the same workdir cannot both pass the check.
    if (this.isActiveIn(workdir)) throw new WorkdirBusyError(workdir)
    const trace = new TraceWriter(this.dir)
    const id = trace.id
    const a: Active = { abort: new AbortController(), approvals: new Map(), workdir, listeners: new Set() }
    this.active.set(id, a)

    try {
      await trace.open({ harness: params.config.name, task: redact.text(params.task), workdir, started: Date.now() })
    } catch (e) {
      this.active.delete(id)
      throw e
    }

    const approve = (call: ToolCall) => new Promise<boolean>(resolve => {
      a.approvals.set(call.callId, ok => { clearTimeout(a.timer); a.approvals.delete(call.callId); resolve(ok) })
      a.timer = setTimeout(() => this.abort(id), APPROVAL_TIMEOUT_MS)
    })

    void (async () => {
      let seq = 0
      try {
        const onDelta = (d: Delta) => { for (const fn of a.listeners) fn({ type: 'delta', ...d }) }
        const notes = { file: notesPath(await notesKey(workdir)), write: true }
        for await (const e of withNotes(params, { signal: a.abort.signal, approve, backend, onDelta }, notes, id)) {
          seq = e.seq + 1
          await trace.append(e)
          for (const fn of a.listeners) fn(e)
        }
      } catch (e) {
        // A throw here (disk full, EMFILE, or anything escaping runAgent) must not become an
        // unhandled rejection that kills the process and every other run. Best-effort record
        // it as a terminal error/done pair; if even that fails, swallow it.
        try {
          const errEvent: HarnessEvent = { seq: seq++, turn: 0, ts: Date.now(), type: 'error', message: redact.text((e as Error).message) }
          const doneEvent: HarnessEvent = { seq: seq++, turn: 0, ts: Date.now(), type: 'done', reason: 'backend_error', turns: 0, toolCallCount: 0 }
          await trace.append(errEvent, doneEvent)
          for (const fn of a.listeners) { fn(errEvent); fn(doneEvent) }
        } catch { /* nothing more we can do */ }
      } finally {
        clearTimeout(a.timer)
        this.active.delete(id)
      }
    })()
    return id
  }

  /** Tolerates a half-written last line: the CLI appends while we read, and a killed process can leave one. */
  async read(id: string): Promise<HarnessEvent[]> {
    return this.readPath(this.file(id))
  }

  /** The parser behind read(), taking a full path so callers who already have a matched filename (e.g. benchOpen's scan) don't have to re-derive it from untrusted meta content. */
  private async readPath(file: string): Promise<HarnessEvent[]> {
    const text = await readFile(file, 'utf8')
    return text.split('\n').filter(Boolean)
      .flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } })
      .filter(e => !('meta' in e))
  }

  /** A proxy run is written by another process: while that process lives, a missing `done` means "still recording", not "killed". */
  private async liveProxy(id: string): Promise<boolean> {
    let pid: unknown
    try { pid = (JSON.parse((await firstAndLastLine(this.file(id)))[0]) as Meta).meta.proxy?.pid } catch { return false }
    if (!Number.isInteger(pid) || (pid as number) <= 0) return false
    try { process.kill(pid as number, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
  }

  /**
   * Repairs a run file left without a terminal `done` event (process killed mid-run):
   * appends a synthetic `{ reason: 'aborted' }` done and returns it. Returns null if the
   * run is still active, or already has a `done` event, or is a proxy run whose proxy
   * process is still alive, so callers can no-op in that case.
   */
  async ensureDone(id: string): Promise<HarnessEvent | null> {
    if (this.isActive(id) || await this.liveProxy(id)) return null
    const events = await this.read(id)
    if (events.some(e => e.type === 'done')) return null
    const last = events[events.length - 1]
    const turns = last?.turn ?? 0
    const toolCallCount = events.filter(e => e.type === 'tool_call').length
    const doneEvent: HarnessEvent = { seq: (last?.seq ?? -1) + 1, turn: turns, ts: Date.now(), type: 'done', reason: 'aborted', turns, toolCallCount }
    await appendFile(this.file(id), JSON.stringify(doneEvent) + '\n')
    return doneEvent
  }

  subscribe(id: string, fn: Listener): () => void {
    const a = this.active.get(id)
    a?.listeners.add(fn)
    return () => a?.listeners.delete(fn)
  }

  isActive(id: string) { return this.active.has(id) }

  approve(id: string, callId: string, ok: boolean): boolean {
    const fn = this.active.get(id)?.approvals.get(callId)
    if (!fn) return false
    fn(ok); return true
  }

  abort(id: string): boolean {
    const a = this.active.get(id)
    if (!a) return false
    for (const fn of a.approvals.values()) fn(false)
    a.abort.abort(); return true
  }

  async list(): Promise<RunSummary[]> {
    await mkdir(this.dir, { recursive: true })
    const out: RunSummary[] = []
    // A bench checks its runs itself and keeps the verdict in its JSON, untrusted: the trace has no final_check for it.
    const benched = new Map<string, boolean>()
    for (const { result } of await this.benchFiles()) for (const h of result.harnesses) for (const r of Array.isArray(h.runs) ? h.runs : [])
      if (typeof r?.trace === 'string' && (r.verdict === 'PASS' || r.verdict === 'FAIL')) benched.set(r.trace, r.verdict === 'PASS')
    const read = (l: string): unknown => { try { return JSON.parse(l) } catch { return undefined } }
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith('.jsonl')) continue
      try {
        const [first, last, middle, all] = await firstAndLastLine(path.join(this.dir, f))
        if (!first) continue
        const meta = (JSON.parse(first) as Meta).meta
        const lastEv = last !== first ? JSON.parse(last) : null
        const done = lastEv?.type === 'done' ? lastEv : undefined
        // A bench or evolve run whose JSON is not here was checked out of sight. Else untilBash: a run that ends on its check
        // ends right after it (a note_written between), PASS as final, FAIL as whatever stopped it; two lines tell, unread ones are not known.
        const near = middle.slice(-2).map(read)
        const check = benched.get(meta.id) ?? (meta.bench ? null : done ? endedOnCheck(all && middle.length <= 2 ? near : [undefined, ...near]) : undefined)
        const r: RunSummary = { id: meta.id, harness: meta.harness, task: meta.task, workdir: meta.workdir, started: meta.started, reason: done?.reason, turns: done?.turns, toolCallCount: done?.toolCallCount, ...check !== undefined && { check }, active: this.isActive(meta.id) }
        for (const k of ['session', 'agent', 'parent', 'agentType'] as const) if (typeof meta[k] === 'string') r[k] = meta[k]
        out.push(r)
      } catch {
        // Unreadable or malformed run file (e.g. truncated write, stray empty file): skip it
        // rather than failing the whole listing.
        continue
      }
    }
    return out.sort((x, y) => y.started - x.started)
  }

  /** Every poll lists every bench: a file is parsed again only once its size or mtime moved. null is a file that is not a bench. */
  private benches = new Map<string, { size: number; mtimeMs: number; result: BenchResult | null }>()

  /**
   * Every *.json in the runs dir that is a v1 bench result; anything else there is somebody's stray file.
   * `only` narrows the scan to that one name: the Bench page polls benchOpen every two seconds, and
   * parsing every bench JSON in the directory to answer for one of them is work nobody asked for.
   */
  private async benchFiles(only?: string): Promise<{ file: string; result: BenchResult }[]> {
    await mkdir(this.dir, { recursive: true })
    const out: { file: string; result: BenchResult }[] = []
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith('.json') || !safeName(f) || (only !== undefined && f !== only)) continue
      try {
        const file = path.join(this.dir, f), { size, mtimeMs } = await stat(file)
        let hit = this.benches.get(f)
        if (hit?.size !== size || hit.mtimeMs !== mtimeMs) {
          const result = JSON.parse(await readFile(file, 'utf8'))
          // A harness entry with no config, or a date that is not a string, is garbage, not a bench: skipping it here keeps
          // such a file out of the list and out of ?file= alike, so nothing downstream has to survive opening one (§3.1).
          const ok = result?.version === 1 && typeof result.date === 'string' && Array.isArray(result.harnesses) && result.harnesses.length > 0 && result.harnesses.every((h: any) => h?.config?.backend)
          this.benches.set(f, hit = { size, mtimeMs, result: ok ? result : null })
        }
        if (hit.result) out.push({ file: f, result: hit.result })
      } catch { continue }
    }
    return out
  }

  async benchList(): Promise<BenchFile[]> {
    const files: BenchFile[] = []
    // The JSON is untrusted: whatever in one file throws skips that file, never the whole list.
    for (const { file, result } of await this.benchFiles()) {
      try {
        const hs = result.harnesses, multi = benchModels(hs).length > 1, num = (x: unknown) => Number.isFinite(x) ? x as number : 0
        files.push({ file, date: result.date, complete: result.complete, model: benchModels(hs), ...result.stopped ? { stopped: true } : {},
          task: showable(taskLabel(result)),
          rows: hs.slice(0, 8).map(h => ({ name: cut(showable(String(h.name)), 64), ...multi ? { model: showable(String(h.config.backend.model ?? '')) } : {},
            pass: num(h.pass), runs: Array.isArray(h.runs) ? h.runs.length : 0 })),
          ...hs.length > 8 ? { more: hs.length - 8 } : {} })
      } catch { continue }
    }
    return files.sort((a, b) => b.date.localeCompare(a.date))
  }

  /** Finished traces do not change, and the Bench page polls every two seconds: keyed by size, a grown file is read again. */
  private analyses = new Map<string, { size: number; cells: AnalysisCells }>()

  /** Cells for each run of a bench that has a finished trace here. The bench JSON is untrusted: an id that is not a plain name is skipped, never read. */
  async benchAnalysis(result: BenchResult): Promise<Record<string, AnalysisCells>> {
    const out: Record<string, AnalysisCells> = {}
    for (const h of result.harnesses) for (const r of Array.isArray(h.runs) ? h.runs : []) {
      // `safeName(5)` passes — RegExp.test stringifies — so the type is checked first.
      if (typeof r?.trace !== 'string' || !safeName(r.trace) || r.trace.includes('..')) continue
      const file = this.file(r.trace)
      let size: number
      try { size = (await stat(file)).size } catch { continue }
      const hit = this.analyses.get(r.trace)
      if (hit?.size === size) { out[r.trace] = hit.cells; continue }
      try {
        const cells = analysisCells(analyzeTrace(await this.readPath(file)))
        this.analyses.set(r.trace, { size, cells }); out[r.trace] = cells
      } catch { continue }
    }
    return out
  }

  /**
   * One bench result plus the run its `bench` process is executing right now, if any.
   * The live run is found by the back-link subproject 3 writes into every trace's meta
   * (`bench.file`), and is read straight from the still-unrenamed .part file.
   */
  async benchOpen(file: string): Promise<{ result: BenchResult; active?: ActiveTrace } | null> {
    const hit = (await this.benchFiles(file)).find(b => b.file === file)
    if (!hit) return null
    const { result } = hit
    if (result.complete || result.stopped) return { result } // a stopped bench leaves its last .part behind: not a live run
    // Anything older than the bench itself is an orphan a killed run left behind: it would otherwise
    // win the match in every pause between rounds and drag the panel onto an hours-old corpse.
    const floor = Date.parse(result.date)
    let best: Meta['meta'] | undefined
    let bestFile: string | undefined
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith('.jsonl.part')) continue
      try {
        // Whole step in the try: what throws is open() on a file the CLI renamed between readdir and here.
        const [first] = await firstAndLastLine(path.join(this.dir, f))
        const meta = (JSON.parse(first) as Meta).meta
        if (meta.bench?.file !== file || !(meta.started >= floor)) continue
        if (!best || meta.started > best.started) { best = meta; bestFile = f }
      } catch { continue }
    }
    if (!best || !bestFile) return { result }
    try {
      // Read the filename the scan actually matched, not path.join(this.dir, `${best.id}.jsonl.part`):
      // meta.id is untrusted file content and may disagree with the filename (hand-written or renamed file).
      const events = await this.readPath(path.join(this.dir, bestFile))
      return { result, active: { id: best.id, harness: best.harness, round: best.bench!.round, started: best.started, events } }
    } catch {
      // The winner is exactly the file execRun is about to rename; a miss here is a normal state, not a 500.
      return { result }
    }
  }
}
