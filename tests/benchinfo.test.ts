import { describe, expect, it } from 'vitest'
import { benchState, vsBase, verdictLine, analysisWords, apart, nApart, nSays, runsToTell, dur } from '../web/src/benchInfo'
import { pPass, wilson, type BenchHarness } from '../src/core/bench'
import { lang, t, tn } from '../web/src/i18n'
import { uk } from '../web/src/uk'
import { analysisCells, EDIT_KINDS, type TraceAnalysis } from '../src/core/analyze'

const r = { complete: false, timeoutS: 60 }
const now = 1_000_000_000
const ago = (s: number) => now - s * 1000

describe('benchState', () => {
  it('a complete bench is done, whatever else is said', () => {
    expect(benchState({ ...r, complete: true }, { ownIsThis: true, activeStarted: now, now })).toBe('done')
  })
  it('a stopped bench is stopped, though its .part is fresh and this server ran it', () => {
    expect(benchState({ ...r, stopped: true }, { ownIsThis: true, activeStarted: now, now })).toBe('stopped')
  })
  it('the bench this server runs is running, with no .part between rounds', () => {
    expect(benchState(r, { ownIsThis: true, now })).toBe('running')
  })
  it('a .part younger than the timeout plus a minute is running', () => {
    expect(benchState(r, { ownIsThis: false, activeStarted: ago(5), now })).toBe('running')
    expect(benchState(r, { ownIsThis: false, activeStarted: ago(60 + 60), now })).toBe('running')
  })
  it('a .part older than that is a killed run: idle', () => {
    expect(benchState(r, { ownIsThis: false, activeStarted: ago(60 + 61), now })).toBe('idle')
  })
  it('another file run by this server does not make this one alive', () => {
    // Bench passes ownIsThis: own === file, so another file's own arrives here as false.
    expect(benchState(r, { ownIsThis: 'other.json' === 'b1.json', now })).toBe('idle')
  })
  it('nothing alive and nothing finished is idle', () => {
    expect(benchState(r, { ownIsThis: false, now })).toBe('idle')
  })
})

/** `pass` of `n` runs, one task, on `model`. */
const hb = (name: string, pass: number, n: number, model = 'm') => ({ name, config: { backend: { model } }, pass, reasons: {}, median: { turns: 1, toolCalls: 1, ms: 1 },
  runs: Array.from({ length: n }, (_, i) => ({ round: i + 1, verdict: i < pass ? 'PASS' : 'FAIL', reason: 'final', turns: 1, toolCalls: 1, parseErrors: 0, ms: 1, workdir: '/w' })) }) as BenchHarness

describe('vsBase', () => {
  it('the first harness on the model is the base; overlapping intervals are not told apart', () => {
    expect(vsBase([hb('a', 3, 5), hb('b', 2, 5)], ['-', '1.000 (252)'])).toEqual([{ k: 'bench.vs.base' }, { k: 'bench.vs.same', need: 'past', overlap: '0.54' }])
  })
  it('5/5 against 0/5 is told apart: lower, with the p up to its first space; the other way, higher', () => {
    // Wilson 0.57–1.00 against 0.00–0.43
    expect(vsBase([hb('a', 5, 5), hb('b', 0, 5)], ['-', '0.008 (252)'])).toEqual([{ k: 'bench.vs.base' }, { k: 'bench.vs.lower', p: { p: '0.008' } }])
    expect(vsBase([hb('a', 0, 5), hb('b', 5, 5)], ['-', '0.008 (252)'])[1]).toEqual({ k: 'bench.vs.higher', p: { p: '0.008' } })
    expect(vsBase([hb('a', 0, 5), hb('b', 5, 5)], ['-', '-'])[1]).toEqual({ k: 'bench.vs.higher', p: { p: '-' } })
  })
  it('null alone on the model, and when the harness or its base has no runs', () => {
    expect(vsBase([hb('a', 5, 5, 'A'), hb('b', 0, 5, 'B'), hb('c', 0, 5, 'A')], ['-', '-', '0.008 (252)'])).toEqual([{ k: 'bench.vs.base' }, null, { k: 'bench.vs.lower', p: { p: '0.008' } }])
    expect(vsBase([hb('a', 0, 0), hb('b', 5, 5)], ['-', '-'])).toEqual([null, null])
    expect(vsBase([hb('a', 5, 5), hb('b', 0, 0)], ['-', '-'])).toEqual([{ k: 'bench.vs.base' }, null])
  })
  it('a base whose every run aborted or errored never finished: no comparison against it', () => {
    const never = hb('a', 0, 3)
    never.runs.forEach((r, i) => (r.reason = i ? 'aborted' : 'backend_error'))
    expect(vsBase([never, hb('b', 2, 3)], ['-', '-'])).toEqual([{ k: 'bench.vs.base' }, { k: 'bench.vs.baseNever' }])
    never.runs[0].reason = 'max_turns' // one run that ran to its end is a measurement, a poor one
    expect(vsBase([never, hb('b', 2, 3)], ['-', '-'])[1]).toMatchObject({ k: 'bench.vs.same' })
    // a run that timed out and still passed the check measured something
    const late = hb('a', 1, 3); late.runs.forEach(r => (r.reason = 'aborted'))
    expect(vsBase([late, hb('b', 2, 3)], ['-', '-'])[1]).toMatchObject({ k: 'bench.vs.same' })
  })
  it('overlapping intervals read not told apart though p < 0.05, as the hint says: 8/8 against 3/8', () => {
    // Wilson 0.68–1.00 and 0.14–0.69 overlap; the permutation test, exact at 12870 labellings, says 0.026
    const hs = [hb('a', 8, 8), hb('b', 3, 8)]
    expect(pPass(hs)).toEqual(['-', '0.026 (12870)'])
    expect(vsBase(hs, pPass(hs))[1]).toEqual({ k: 'bench.vs.same', need: 9, overlap: '0.02' })
  })
})

describe('dur', () => {
  it('seconds under two minutes, then minutes and seconds; tenths on ask, in the page language', () => {
    expect([0, 95_400, 119_400, 120_000, 252_000, 600_000].map(ms => dur(ms))).toEqual(['0 s', '95 s', '119 s', '2 min', '4 min 12 s', '10 min'])
    expect([dur(13_931, true), dur(40, true), dur(500, true)]).toEqual(['13.9 s', '0.04 s', '0.5 s'])
    lang.value = 'uk'
    try { expect([dur(13_931, true), dur(252_000)]).toEqual([uk['dur.s']!.replace('{s}', '13,9'), uk['dur.ms']!.replace('{m}', '4').replace('{s}', '12')]) } finally { lang.value = 'en' }
  })
})

describe('what n can tell apart', () => {
  it('nSays at the pinned n', () => {
    const k = (n: number) => nSays(n)
    expect([1, 2, 3].map(k)).toEqual(Array(3).fill({ k: 'bench.nSays.none', p: { min: 4 } }))
    expect(k(4)).toEqual({ k: 'bench.nSays.only', p: {} })
    expect(k(5)).toEqual({ k: 'bench.nSays.only', p: {} })
    expect(k(6)).toEqual({ k: 'bench.nSays.all', p: { gap: 5 } })
    expect(k(7)).toEqual({ k: 'bench.nSays.ends', p: { gap: 5, all: 6 } })
    expect([8, 9].map(k)).toEqual(Array(2).fill({ k: 'bench.nSays.all', p: { gap: 6 } }))
    expect(k(10)).toEqual({ k: 'bench.nSays.ends', p: { gap: 6, all: 7 } })
    expect(k(12)).toEqual({ k: 'bench.nSays.ends', p: { gap: 6, all: 7 } })
    expect(k(20)).toEqual({ k: 'bench.nSays.ends', p: { gap: 7, all: 9 } })
    expect(k(50)).toEqual({ k: 'bench.nSays.ends', p: { gap: 8, all: 14 } })
    expect([0, 51, 2.5, NaN].map(k)).toEqual([undefined, undefined, undefined, undefined])
  })
  it('nApart: none under 4; 7 has its smallest pair 5/7 against 0/7', () => {
    expect(nApart(3)).toBeUndefined()
    expect(nApart(7)).toEqual({ gap: 5, all: 6 })
  })
  it('runsToTell at equal n, and across unequal n', () => {
    expect([[1, 0.8, 5], [1, 0.6, 5], [1, 0.5, 2], [1, 3 / 8, 8], [0.6, 0.4, 5]].map(([a, b, f]) => runsToTell(a, b, f))).toEqual([33, 17, 12, 9, undefined])
    expect(runsToTell(0.5, 0.5, 5)).toBe('same')
    expect(runsToTell(1, 0.5, 3)).toBe(12)
  })
  it('vsBase and nApart share apart', () => {
    for (const [a, b] of [[5, 0], [5, 4], [3, 0], [4, 0]]) {
      const told = vsBase([hb('a', a, 5), hb('b', b, 5)], ['-', '0.5'])[1]!.k !== 'bench.vs.same'
      expect(told).toBe(apart(wilson(b, 5)!, wilson(a, 5)!))
    }
    expect(nApart(5)!.gap).toBe(5)
  })
})

describe('analysisWords', () => {
  const none = { stub: '—', ate: '—', edit: '—', loop: '—', reread: '—' }
  it('every cell —: nothing to say', () => expect(analysisWords(none)).toBe(''))
  it('each cell in the trace summary\'s words, joined with ·', () => {
    expect(analysisWords({ stub: 't3', ate: 'read_file src/a.js', edit: 't4', loop: 'src/a.js ×3 (zero 2, notRead 1)', reread: 't6 src/a.js +1' }))
      .toBe('turn 3: first tool result stubbed (read_file src/a.js) · turn 4: first edit · loop on src/a.js: 3 edits (old text not found ×2, file not read first ×1) · turn 6: reread src/a.js +1')
  })
  it('only the cells that say something', () => {
    expect(analysisWords({ ...none, edit: 't4' })).toBe('turn 4: first edit')
    expect(analysisWords({ ...none, stub: 't2', ate: '120 chars, unmatched', reread: 't5 a.js' })).toBe('turn 2: first tool result stubbed (120 chars, unmatched) · turn 5: reread a.js')
  })
  it('? reads stubs unknown', () => {
    expect(analysisWords({ ...none, stub: '?' })).toBe('stubs unknown (no recorded request)')
    expect(analysisWords({ ...none, stub: '?', edit: 't1' })).toBe('stubs unknown (no recorded request) · turn 1: first edit')
  })
  it('every kind code loop() emits is spelled out; a path with its own parentheses keeps them', () => {
    expect(EDIT_KINDS).toHaveLength(5)
    const byKind = { identical: 1, zero: 5, many: 4, notRead: 3, other: 2 }
    const a = (loopFile: string): TraceAnalysis => ({ stubs: [], edits: { [loopFile]: { calls: 15, failed: 15, byKind } }, loopFile, rereads: [] })
    const c = analysisCells(a('src/a.js'))
    expect(c.loop).toBe('src/a.js ×15 (zero 5, many 4, notRead 3, other 2, identical 1)')
    const words = '(old text not found ×5, old text found more than once ×4, file not read first ×3, other error ×2, old and new identical ×1)'
    expect(analysisWords(c)).toBe(`loop on src/a.js: 15 edits ${words}`)
    for (const k of EDIT_KINDS) expect(analysisWords(c)).not.toMatch(new RegExp(`\\b${k} \\d`))
    expect(analysisWords(analysisCells(a('b (zero 2).js')))).toBe(`loop on b (zero 2).js: 15 edits ${words}`)
  })
  it('full says what did not happen and the unanswered seconds; a card does not', () => {
    expect(analysisWords(none, { full: true })).toBe('no stub · no edit · no edit loop')
    expect(analysisWords(none, { full: true, unanswered: 1710 })).toBe('no stub · no edit · no edit loop · last request unanswered for 28 min 30 s')
    expect(analysisWords(none, { unanswered: 5 })).toBe('last request unanswered for 5 s')
  })
  it('a loop code "constructor" stays as written; an unreadable loop cell is shown, escaped', () => {
    expect(analysisWords({ ...none, loop: 'a.js ×2 (constructor 2, __proto__ 1)' })).toBe('loop on a.js: 2 edits (constructor 2, __proto__ 1)')
    expect(analysisWords({ ...none, loop: 'odd\u202e' })).toBe('odd\\u202e')
  })
  it('a turn cell the model could shape is escaped too', () => {
    expect(analysisWords({ ...none, edit: 't\u202e4' })).toBe('turn \\u202e4: first edit')
    expect(analysisWords({ ...none, stub: 't\u202e3', ate: 'x' })).toBe('turn \\u202e3: first tool result stubbed (x)')
  })
  it('under uk the words are Ukrainian, with the right plural of edits', () => {
    lang.value = 'uk'
    try {
      expect(analysisWords({ ...none, edit: 't4', loop: 'a.js ×5 (zero 5)' }, { full: true })).toBe(`${uk['an.noStub']} · ${t('an.edit', { turn: 4 })} · ${tn('an.loop', 5, { path: 'a.js', kinds: `${uk['an.kind.zero']} ×5` })}`)
      expect(analysisWords({ ...none, loop: 'a.js ×1 (zero 1)' })).toBe(uk['an.loop.one'].replace('{path}', 'a.js').replace('{n}', '1').replace('{kinds}', `${uk['an.kind.zero']} ×1`))
    } finally { lang.value = 'en' }
  })
})

describe('verdictLine', () => {
  const say = (hs: BenchHarness[], p: string[]) => verdictLine(hs, vsBase(hs, p), hs.map(h => h.name))
  it('says per side who passes more or less often than the base, with p, and who is not told apart', () => {
    const hs = [hb('tuned', 5, 5), hb('guard', 0, 5), hb('rule', 4, 5), hb('none', 3, 5)]
    expect(say(hs, ['-', '0.008 (252)', '1.000 (252)', '0.4 (252)'])).toBe('guard (p 0.008) passes less often than tuned. rule and none are not told apart from tuned.')
    expect(say([hb('a', 0, 5), hb('b', 5, 5), hb('c', 5, 5)], ['-', '0.008 (252)', '-'])).toBe('b (p 0.008) and c pass more often than a.')
  })
  it('one sentence group per model, each against its own base; nothing when nothing is compared', () => {
    expect(say([hb('a', 5, 5, 'A'), hb('b', 0, 5, 'B'), hb('c', 4, 5, 'A'), hb('d', 4, 5, 'B')], ['-', '-', '-', '-'])).toBe('c is not told apart from a. d is not told apart from b.')
    expect(say([hb('a', 5, 5, 'A'), hb('b', 0, 5, 'B')], ['-', '-'])).toBe('')
    expect(say([hb('a', 5, 5), hb('b', 0, 0)], ['-', '-'])).toBe('')
  })
  it('a base that never finished says so instead of comparing', () => {
    const never = hb('bare', 0, 3)
    never.runs.forEach(r => (r.reason = 'aborted'))
    expect(say([never, hb('b', 2, 3), hb('c', 0, 3)], ['-', '-', '-'])).toBe(t('bench.verdict.baseNever', { base: 'bare' }))
  })
  it('in Ukrainian the verb follows the count of names', () => {
    lang.value = 'uk'
    try {
      const fill = (k: keyof typeof uk, names: string) => uk[k]!.replace('{names}', names).replace('{base}', 'a')
      expect(say([hb('a', 5, 5), hb('b', 4, 5)], ['-', '-'])).toBe(fill('bench.verdict.same.one', 'b'))
      expect(say([hb('a', 5, 5), hb('b', 4, 5), hb('c', 4, 5)], ['-', '-', '-'])).toBe(fill('bench.verdict.same.few', new Intl.ListFormat('uk', { type: 'conjunction' }).format(['b', 'c'])))
      expect(uk['bench.verdict.same.one']).not.toBe(uk['bench.verdict.same.few'])
    } finally { lang.value = 'en' }
  })
})
