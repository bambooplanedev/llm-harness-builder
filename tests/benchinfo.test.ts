import { describe, expect, it } from 'vitest'
import { benchState } from '../web/src/benchInfo'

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
