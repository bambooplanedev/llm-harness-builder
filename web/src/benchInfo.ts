import type { BenchHarness, BenchResult } from './api'
import { wilson } from '../../src/core/bench'
import type { Key } from './i18n'

/**
 * Whether a bench is alive. The server names its .part trace with no liveness check, and a killed
 * bench leaves its last one behind for good: a .part counts only while its run could still be within
 * the bench's timeout (plus a minute for the kill and the rename). `ownIsThis`: this server runs this very file.
 */
export function benchState(r: Pick<BenchResult, 'complete' | 'stopped' | 'timeoutS'>, o: { activeStarted?: number; ownIsThis: boolean; now: number }): 'done' | 'stopped' | 'running' | 'idle' {
  if (r.complete) return 'done'
  if (r.stopped) return 'stopped'
  if (o.ownIsThis) return 'running'
  if (o.activeStarted !== undefined && o.now - o.activeStarted <= r.timeoutS * 1000 + 60_000) return 'running'
  return 'idle'
}

/**
 * Each harness against its base, the first harness on the same model (the rule of the CLI, pCells and evolve). Overlapping
 * Wilson intervals are not told apart, whatever p says; apart, the side and the PASS p of `pPass` without its permutation count.
 * null: alone on its model, or no runs on either side.
 */
export function vsBase(hs: BenchHarness[], pPass: string[]): ({ k: Key; p?: Record<string, string> } | null)[] {
  return hs.map((h, i) => {
    const base = hs.find(b => b.config.backend?.model === h.config.backend?.model)!
    const a = wilson(base.pass, base.runs.length), b = wilson(h.pass, h.runs.length)
    if (!hs.some(o => o !== h && o.config.backend?.model === h.config.backend?.model) || !a || !b) return null
    if (base === h) return { k: 'bench.vs.base' }
    if (b[0] <= a[1] && a[0] <= b[1]) return { k: 'bench.vs.same' }
    return { k: b[0] > a[1] ? 'bench.vs.higher' : 'bench.vs.lower', p: { p: (pPass[i] ?? '-').split(' ')[0] } }
  })
}
