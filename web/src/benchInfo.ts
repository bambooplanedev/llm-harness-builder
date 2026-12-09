import type { AnalysisCells, BenchHarness, BenchResult } from './api'
import { wilson } from '../../src/core/bench'
import { EDIT_KINDS, type EditKind } from '../../src/core/analyze'
import { showable } from '../../src/core/events'
import { t, tn, lang, type Key, type PluralKey } from './i18n'

/** The page's one duration format: "88 s" under two minutes (with `tenths`, "1.9 s", and "0.04 s" under a second), else "4 min 12 s" or "10 min". */
export function dur(ms: number, tenths = false): string {
  const s = Math.round(ms / 1000)
  if (s < 120) return t('dur.s', { s: tenths ? (ms / 1000).toLocaleString(lang.value, { minimumFractionDigits: 1, maximumFractionDigits: ms < 1000 ? 2 : 1 }) : s })
  return s % 60 ? t('dur.ms', { m: Math.floor(s / 60), s: s % 60 }) : t('dur.m', { m: s / 60 })
}

/**
 * The analysis cells as a line in words, in the page's language; the paths and `ate` are the model's, so they pass showable.
 * Only the cells that say something, '' when every cell is —; `full` (the trace) also says what did not happen.
 */
export function analysisWords(c: AnalysisCells, o: { full?: boolean; unanswered?: number } = {}): string {
  const none = (k: Key) => o.full ? [t(k)] : []
  const loop = /^([^]*) ×(\d+) \(([^()]*)\)$/.exec(c.loop)
  const reread = /^t(\d+) ([^]*?)( \+\d+)?$/.exec(c.reread)
  return [
    ...c.stub === '?' ? [t('an.stubsUnknown')] : c.stub === '—' ? none('an.noStub') : [t('an.stub', { turn: showable(c.stub.slice(1)), ate: showable(c.ate) })],
    ...c.edit === '—' ? none('an.noEdit') : [t('an.edit', { turn: showable(c.edit.slice(1)) })],
    ...c.loop === '—' ? none('an.noLoop') : [loop
      ? tn('an.loop', Number(loop[2]), { path: showable(loop[1]), kinds: loop[3].split(', ').map(k => {
        const [, code, n] = /^(\w+) (\d+)$/.exec(k) ?? []
        return code && (EDIT_KINDS as readonly string[]).includes(code) ? `${t(`an.kind.${code as EditKind}`)} ×${n}` : showable(k)
      }).join(', ') })
      : showable(c.loop)],
    ...c.reread === '—' ? [] : [reread ? t('an.reread', { turn: reread[1], path: showable(reread[2]), more: reread[3] ?? '' }) : showable(c.reread)],
    ...o.unanswered === undefined ? [] : [t('an.unanswered', { t: dur(o.unanswered * 1000) })],
  ].join(' · ')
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
    // every base run aborted or errored, none passed: 0/n is no rate, nothing stands against it
    if (base.pass === 0 && base.runs.every(r => r.reason === 'aborted' || String(r.reason).endsWith('error'))) return { k: 'bench.vs.baseNever' }
    if (!apart(a, b)) {
      const [na, nb] = [base.runs.length, h.runs.length], need = runsToTell(base.pass / na, h.pass / nb, Math.max(na, nb))
      return { k: 'bench.vs.same', need: need ?? 'past', ...need !== 'same' && { overlap: (Math.min(a[1], b[1]) - Math.max(a[0], b[0])).toFixed(2) } }
    }
    return { k: b[0] > a[1] ? 'bench.vs.higher' : 'bench.vs.lower', p: { p: (pPass[i] ?? '-').split(' ')[0] } }
  })
}

/**
 * The verdicts of `vsBase` as the bench's answer: per base (one per model), who passes more or less often than it and who
 * is not told apart from it, the p beside each side taken; a base that never finished says so instead. '' with nothing compared.
 */
export function verdictLine(hs: BenchHarness[], vs: ReturnType<typeof vsBase>, labels: string[]): string {
  const list = (xs: string[]) => new Intl.ListFormat(lang.value, { type: 'conjunction' }).format(xs)
  return hs.flatMap((b, bi) => {
    if (vs[bi]?.k !== 'bench.vs.base') return []
    const others = hs.flatMap((h, i) => i !== bi && vs[i] && h.config.backend?.model === b.config.backend?.model ? [{ name: labels[i], v: vs[i]! }] : [])
    if (others.some(o => o.v.k === 'bench.vs.baseNever')) return [t('bench.verdict.baseNever', { base: labels[bi] })]
    return (['higher', 'lower', 'same'] as const).flatMap(w => {
      const xs = others.filter(o => o.v.k === `bench.vs.${w}`).map(o => o.v.p?.p && o.v.p.p !== '-' ? `${o.name} (p ${o.v.p.p})` : o.name)
      return xs.length ? [tn(`bench.verdict.${w}`, xs.length, { names: list(xs), base: labels[bi] })] : []
    })
  }).join(' ')
}
