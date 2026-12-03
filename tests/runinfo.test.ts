import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { endCause, nearBottom, runModel, runWindow } from '../web/src/runInfo'
import type { HarnessEvent } from '../web/src/api'

const ev = (...e: object[]) => e as unknown as HarnessEvent[]

describe('run facts', () => {
  it('runModel reads the first request', () => {
    expect(runModel(ev({ type: 'llm_request', payload: { model: 'qwen' } }))).toBe('qwen')
    expect(runModel([])).toBeUndefined()
  })
  it('runWindow reads num_ctx of the last request', () => {
    expect(runWindow(ev({ type: 'llm_request', payload: { options: { num_ctx: 4096 } } }))).toBe(4096)
    expect(runWindow(ev({ type: 'llm_request', payload: { model: 'x' } }))).toBeUndefined()
  })
  it('endCause names the wait in the example trace', () => {
    const lines = readFileSync('example-runs/d63e9548.jsonl', 'utf8').trim().split('\n').slice(1)
    expect(endCause(lines.map((l) => JSON.parse(l)))).toEqual({ k: 'end.waitModel', p: { turn: 6 } })
  })
  it('endCause covers the other endings', () => {
    expect(endCause(ev({ type: 'error', message: 'HTTP 500' }, { type: 'done', reason: 'backend_error' }))).toEqual({ k: 'end.error', p: { message: 'HTTP 500' } })
    expect(endCause(ev({ type: 'done', reason: 'final' }))).toBeUndefined()
    expect(endCause(ev({ type: 'done', reason: 'max_turns', turns: 9 }))).toEqual({ k: 'end.maxTurns', p: { turns: 9 } })
    expect(endCause(ev({ type: 'tool_call', call: { name: 'bash' } }, { type: 'done', reason: 'aborted' }))).toEqual({ k: 'end.waitTool', p: { tool: 'bash' } })
    expect(endCause(ev({ type: 'approval_required', call: {} }, { type: 'done', reason: 'aborted' }))).toEqual({ k: 'end.waitApproval' })
    expect(endCause(ev({ type: 'tool_result' }, { type: 'done', reason: 'aborted' }))).toBeUndefined()
    expect(endCause(ev({ type: 'llm_request' }))).toBeUndefined()
  })
  it('nearBottom', () => {
    expect(nearBottom({ scrollHeight: 1000, scrollTop: 830, clientHeight: 100 })).toBe(true)
    expect(nearBottom({ scrollHeight: 1000, scrollTop: 800, clientHeight: 100 })).toBe(false)
  })
})
