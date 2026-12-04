import type { BenchResult } from './api'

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
