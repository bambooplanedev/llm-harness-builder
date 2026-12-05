import { test, expect } from 'vitest'
import { readUrlState, writeUrlState } from '../web/src/urlState'

test('readUrlState keeps a known tab and well-formed ids, drops tab=admin, run=../x, bench=a/b.json, bench=x.js and a 65-char id', () => {
  expect(readUrlState('?tab=bench&run=r1.a-b_c&bench=b1.json&trace=aabbccdd&film=1')).toEqual({ tab: 'bench', run: 'r1.a-b_c', bench: 'b1.json', trace: 'aabbccdd' })
  for (const tab of ['workbench', 'evolve', 'proxy']) expect(readUrlState(`?tab=${tab}`)).toEqual({ tab })
  expect(readUrlState('?tab=admin&run=../x&bench=a/b.json&trace=..')).toEqual({})
  expect(readUrlState('?bench=x.js&run=a..b&trace=a%2Fb')).toEqual({})
  expect(readUrlState('?bench=..json')).toEqual({})
  const id = 'a'.repeat(64)
  expect(readUrlState(`?run=${id}&trace=${id}&bench=${id}.json`)).toEqual({ run: id, trace: id, bench: `${id}.json` })
  expect(readUrlState(`?run=${id}a&trace=${id}a&bench=${id}a.json`)).toEqual({})
  expect(readUrlState('')).toEqual({})
})

test('writeUrlState keeps film=1 and unknown keys, writes and deletes film, deletes undefined', () => {
  expect(writeUrlState({ run: 'r2' }, '?film=1&x=y&run=r1')).toBe('film=1&x=y&run=r2')
  expect(writeUrlState({ tab: 'bench', bench: 'b1.json' }, '')).toBe('tab=bench&bench=b1.json')
  expect(writeUrlState({ film: '1', bench: undefined }, '?bench=b1.json&x=y')).toBe('x=y&film=1')
  expect(writeUrlState({ film: undefined, trace: undefined }, '?film=1&trace=aa&tab=proxy')).toBe('tab=proxy')
  expect(writeUrlState({ run: undefined }, '')).toBe('')
})
