// src/core/trace.ts — a run's trace file: the meta line, then one JSON event per line. Written here, read back here
// and by RunStore, so `serve`, the CLI and the proxy cannot drift apart.
import { appendFile, readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { HarnessEvent } from './events.js'

export type Meta = { meta: {
  id: string; harness: string; task: string; workdir: string; started: number
  /** Only on runs started by `bench`: the bench JSON's basename (a label, not a key) and the round. */
  bench?: { file: string; round: number }
  /** Only on runs a `proxy` records: its upstream, and its pid, which tells serve a live writer from a killed one. */
  proxy?: { upstream: string; pid: number }
  /** Only on proxy runs of Claude Code: its session, which agent this run is, its parent agent and agent type. */
  session?: string; agent?: string; parent?: string; agentType?: string
} }
/**
 * Writes one run's trace file: the meta line, then one JSON event per line. The only place that
 * knows the on-disk format RunStore.read/list/benchOpen read back, so `serve` and the CLI cannot
 * drift apart.
 *
 * `part: true` writes to `<id>.jsonl.part` and renames on close, which keeps a live or killed run
 * out of every listing; `serve` writes the final name from the start, because its Runs list is
 * meant to show a run while it is still going.
 */
export class TraceWriter {
  readonly id: string
  /** Final path, the one that exists once the run has ended. */
  readonly file: string
  private path: string

  /** `id` is minted here unless the caller already has one (the proxy names a run before it opens its file). */
  constructor(private dir: string, private part = false, id: string = randomUUID().slice(0, 8)) {
    this.id = id
    this.file = path.join(dir, `${this.id}.jsonl`)
    this.path = part ? `${this.file}.part` : this.file
  }

  /** Creates the runs directory and writes the meta line; everything after this is append-only. */
  async open(meta: Omit<Meta['meta'], 'id'>): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeFile(this.path, JSON.stringify({ meta: { id: this.id, ...meta } } satisfies Meta) + '\n')
  }

  append(...events: HarnessEvent[]): Promise<void> {
    return appendFile(this.path, events.map(e => JSON.stringify(e) + '\n').join(''))
  }

  close(): Promise<void> {
    return this.part ? rename(this.path, this.file) : Promise.resolve()
  }

  /** Same as close(), for a signal handler that must finish before process.exit. Never throws. */
  closeSync(): void {
    if (this.part) try { renameSync(this.path, this.file) } catch {}
  }
}

/** A trace file's meta line and events; a half-written last line is skipped, as replay and serve do. */
export async function readTraceFile(file: string): Promise<{ harness?: string; events: HarnessEvent[] }> {
  const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } })
  const meta = lines.find(l => 'meta' in l)?.meta as Meta['meta'] | undefined
  return { harness: meta?.harness, events: lines.filter(l => !('meta' in l)) }
}
