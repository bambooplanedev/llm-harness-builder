import { describe, expect, it } from 'vitest'
import { benchState, vsBase, cardCells } from '../web/src/benchInfo'
import { pPass, type BenchHarness } from '../src/core/bench'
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
    expect(vsBase([hb('a', 3, 5), hb('b', 2, 5)], ['-', '1.000 (252)'])).toEqual([{ k: 'bench.vs.base' }, { k: 'bench.vs.same' }])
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
  it('overlapping intervals read not told apart though p < 0.05, as the hint says: 8/8 against 3/8', () => {
    // Wilson 0.68–1.00 and 0.14–0.69 overlap; the permutation test, exact at 12870 labellings, says 0.026
    const hs = [hb('a', 8, 8), hb('b', 3, 8)]
    expect(pPass(hs)).toEqual(['-', '0.026 (12870)'])
    expect(vsBase(hs, pPass(hs))[1]).toEqual({ k: 'bench.vs.same' })
  })
})

describe('cardCells', () => {
  const none = { stub: '—', ate: '—', edit: '—', loop: '—', reread: '—' }
  it('every cell —: nothing to say', () => expect(cardCells(none)).toBe(''))
  it('each cell in the trace summary\'s words, joined with ·', () => {
    expect(cardCells({ stub: 't3', ate: 'read_file src/a.js', edit: 't4', loop: 'src/a.js ×3 (zero 2, notRead 1)', reread: 't6 src/a.js +1' }))
      .toBe('first stub t3 (ate: read_file src/a.js) · first edit t4 · loop on src/a.js ×3 (old text not found ×2, file not read first ×1) · reread t6 src/a.js +1')
  })
  it('only the cells that say something', () => {
    expect(cardCells({ ...none, edit: 't4' })).toBe('first edit t4')
    expect(cardCells({ ...none, stub: 't2', ate: '120 chars, unmatched', reread: 't5 a.js' })).toBe('first stub t2 (ate: 120 chars, unmatched) · reread t5 a.js')
  })
  it('? reads stubs unknown', () => {
    expect(cardCells({ ...none, stub: '?' })).toBe('stubs unknown')
    expect(cardCells({ ...none, stub: '?', edit: 't1' })).toBe('stubs unknown · first edit t1')
  })
  it('every kind code loop() emits is spelled out; a path with its own parentheses keeps them', () => {
    expect(EDIT_KINDS).toHaveLength(5)
    const byKind = { identical: 1, zero: 5, many: 4, notRead: 3, other: 2 }
    const a = (loopFile: string): TraceAnalysis => ({ stubs: [], edits: { [loopFile]: { calls: 15, failed: 15, byKind } }, loopFile, rereads: [] })
    const c = analysisCells(a('src/a.js'))
    expect(c.loop).toBe('src/a.js ×15 (zero 5, many 4, notRead 3, other 2, identical 1)')
    const words = '(old text not found ×5, old text found more than once ×4, file not read first ×3, other error ×2, old and new identical ×1)'
    expect(cardCells(c)).toBe(`loop on src/a.js ×15 ${words}`)
    for (const k of EDIT_KINDS) expect(cardCells(c)).not.toMatch(new RegExp(`\\b${k} \\d`))
    expect(cardCells(analysisCells(a('b (zero 2).js')))).toBe(`loop on b (zero 2).js ×15 ${words}`)
  })
})
