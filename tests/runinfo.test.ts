import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { outcome, endCause, kindLabel, nearBottom, reasonTone, runModel, runWindow, summaryCause } from '../web/src/runInfo'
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
  it('reasonTone: final is neutral, errors red, the rest amber', () => {
    expect(reasonTone('final')).toBe('')
    expect(reasonTone('backend_error')).toBe('err')
    expect(reasonTone('max_turns')).toBe('warn')
    expect(reasonTone('aborted')).toBe('warn')
  })
  it('summaryCause: the four reasons a summary can explain, nothing for the rest', () => {
    expect(summaryCause('max_turns', 8)).toEqual({ k: 'end.maxTurns', p: { turns: 8 } })
    expect(summaryCause('repeat_loop')).toEqual({ k: 'end.repeat' })
    expect(summaryCause('parse_failed')).toEqual({ k: 'end.parse' })
    expect(summaryCause('proxy_stopped')).toEqual({ k: 'end.proxyStopped' })
    for (const r of ['final', 'aborted', 'backend_error', 'mcp_error', undefined]) expect(summaryCause(r, 3)).toBeUndefined()
  })
  it('kindLabel: a known kind as the form names it; anything else (a bench JSON is untrusted) as it came, printable', () => {
    expect(['openai', 'ollama', 'anthropic'].map(kindLabel)).toEqual(['openai-compatible', 'ollama (native)', 'anthropic (native)'])
    expect(kindLabel('toString')).toBe('toString')
    expect(kindLabel('__proto__')).toBe('__proto__')
    expect(kindLabel('x\u001b[2J')).not.toContain('\u001b')
    expect(kindLabel(undefined)).toBe('undefined')
  })
  it("outcome takes done.text's first line, else the last reply, cut at 160 code points and an ellipsis; final only when the run ended final; the last final_check; a \u202e in answer and command shows escaped", () => {
    expect(outcome(ev({ type: 'done', reason: 'final', text: '\n  first line\nsecond' })).answer).toBe('first line')
    expect(outcome(ev({ type: 'llm_response', content: 'old' }, { type: 'llm_response', content: 'last reply\nx' }, { type: 'done', reason: 'max_turns' })).answer).toBe('last reply')
    expect(outcome(ev({ type: 'done', reason: 'aborted' })).answer).toBeUndefined()
    expect([...outcome(ev({ type: 'done', text: '😀'.repeat(200) })).answer!]).toEqual([...'😀'.repeat(160), '…'])
    expect([...outcome(ev({ type: 'done', text: '😀'.repeat(160) })).answer!]).toHaveLength(160)
    expect([true, false, false].map((_, i) => outcome(ev({ type: 'llm_response', content: 'x' }, { type: 'done', reason: ['final', 'max_turns', 'aborted'][i] })).final)).toEqual([true, false, false])
    expect(outcome(ev({ type: 'final_check', command: 'a', passed: false }, { type: 'final_check', command: 'b', passed: true })).check).toEqual({ passed: true, command: 'b' })
    const o = outcome(ev({ type: 'done', text: 'x\u202ey' }, { type: 'final_check', command: 'c\u202ed', passed: true }))
    expect(o.answer).toBe('x\\u202ey')
    expect(o.check!.command).toBe('c\\u202ed')
  })
  it('outcome does not throw on a hostile trace whose command is not a string', () => {
    expect(outcome(ev({ type: 'final_check', command: 7, passed: true })).check).toEqual({ passed: true, command: '7' })
    expect(outcome(ev({ type: 'final_check', passed: true })).check).toEqual({ passed: true, command: '' })
  })
})
