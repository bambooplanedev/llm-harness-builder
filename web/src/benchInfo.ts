import type { AnalysisCells, BenchHarness, BenchResult } from './api'
import { wilson } from '../../src/core/bench'
import type { EditKind } from '../../src/core/analyze'
import type { Key, PluralKey } from './i18n'

/** The loop cell's kind codes (analyze's `loop()`: `code n`) in words. */
const KIND_WORDS: Record<EditKind, string> = {
  identical: 'old and new identical', zero: 'old text not found', many: 'old text found more than once', notRead: 'file not read first', other: 'other error' }
/** `path ×calls (zero 2, notRead 1)`: the codes in the last parentheses spelled out; the path is the model's and stays as it is. */
const loopWords = (loop: string) => loop.replace(/ \(([^()]*)\)$/, (_, kinds: string) => ` (${kinds.split(', ').map(k => {
  const [, code, n] = /^(\w+) (\d+)$/.exec(k) ?? []
  return code && Object.hasOwn(KIND_WORDS, code) ? `${KIND_WORDS[code as EditKind]} ×${n}` : k
}).join(', ')})`)

/** A run card's analysis: only the cells that say something, in summaryLine's words, English as the trace summary; '' when every cell is —. */
export function cardCells(c: AnalysisCells): string {
  return [c.stub === '?' ? 'stubs unknown' : c.stub === '—' ? '' : `first stub ${c.stub} (ate: ${c.ate})`, c.edit === '—' ? '' : `first edit ${c.edit}`,
    c.loop === '—' ? '' : `loop on ${loopWords(c.loop)}`, c.reread === '—' ? '' : `reread ${c.reread}`].filter(Boolean).join(' · ')
}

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

/** Two Wilson intervals do not overlap: the one rule for "told apart", in the table and in what n can do. */
export const apart = (a: [number, number], b: [number, number]) => !(b[0] <= a[1] && a[0] <= b[1])
const pairApart = (lo: number, hi: number, n: number) => apart(wilson(hi, n)!, wilson(lo, n)!)

/** At n runs each: `gap`, the smallest PASS difference that tells a pair apart; `all`, the smallest from which every pair is apart. undefined when no pair is. */
export function nApart(n: number): { gap: number; all: number } | undefined {
  const every = (g: number) => Array.from({ length: n - g + 1 }, (_, lo) => pairApart(lo, lo + g, n)).every(Boolean)
  const some = (g: number) => Array.from({ length: n - g + 1 }, (_, lo) => pairApart(lo, lo + g, n)).some(Boolean)
  const gap = Array.from({ length: n }, (_, i) => i + 1).find(some)
  if (gap === undefined) return undefined
  let all = n
  while (all > gap && every(all - 1)) all--
  return { gap, all }
}

/** What n runs per harness can tell apart, as a `bench.nSays.*` group and its params (besides n); undefined unless n is an integer 1–50. */
export function nSays(n: number): { k: PluralKey; p: Record<string, number> } | undefined {
  if (!Number.isInteger(n) || n < 1 || n > 50) return undefined
  const a = nApart(n)
  if (!a) { let min = n + 1; while (!nApart(min)) min++; return { k: 'bench.nSays.none', p: { min } } }
  if (a.gap === n) return { k: 'bench.nSays.only', p: {} }
  return a.gap === a.all ? { k: 'bench.nSays.all', p: { gap: a.gap } } : { k: 'bench.nSays.ends', p: { gap: a.gap, all: a.all } }
}

/** The fewest runs each, past `from` and up to `max`, at which rates `ra` and `rb` would be told apart; 'same' for equal rates, undefined past `max`. */
export function runsToTell(ra: number, rb: number, from: number, max = 50): number | 'same' | undefined {
  if (ra === rb) return 'same'
  for (let m = from + 1; m <= max; m++) if (apart(wilson(Math.round(ra * m), m)!, wilson(Math.round(rb * m), m)!)) return m
}

/**
 * Each harness against its base, the first harness on the same model (the rule of the CLI, pCells and evolve). Overlapping
 * Wilson intervals are not told apart, whatever p says; apart, the side and the PASS p of `pPass` without its permutation count.
 * null: alone on its model, or no runs on either side.
 */
export function vsBase(hs: BenchHarness[], pPass: string[]): ({ k: Key; p?: Record<string, string>; need?: number | 'same' | 'past'; overlap?: string } | null)[] {
  return hs.map((h, i) => {
    const base = hs.find(b => b.config.backend?.model === h.config.backend?.model)!
    const a = wilson(base.pass, base.runs.length), b = wilson(h.pass, h.runs.length)
    if (!hs.some(o => o !== h && o.config.backend?.model === h.config.backend?.model) || !a || !b) return null
    if (base === h) return { k: 'bench.vs.base' }
    if (!apart(a, b)) {
      const [na, nb] = [base.runs.length, h.runs.length], need = runsToTell(base.pass / na, h.pass / nb, Math.max(na, nb))
      return { k: 'bench.vs.same', need: need ?? 'past', ...need !== 'same' && { overlap: (Math.min(a[1], b[1]) - Math.max(a[0], b[0])).toFixed(2) } }
    }
    return { k: b[0] > a[1] ? 'bench.vs.higher' : 'bench.vs.lower', p: { p: (pPass[i] ?? '-').split(' ')[0] } }
  })
}
