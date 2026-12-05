import type { HarnessEvent } from './api'
import type { Key } from './i18n'
import type { BackendKind } from '../../src/core/config'
import { showable, showableText, endedOnCheck } from '../../src/core/events'

/** A backend kind as the form's picker names it. */
export const KIND_LABEL: Record<BackendKind, string> = { openai: 'openai-compatible', ollama: 'ollama (native)', anthropic: 'anthropic (native)' }
/** `KIND_LABEL` for a kind read from a file (a bench JSON is untrusted): anything else as it came, printable. */
export const kindLabel = (k: unknown): string => Object.hasOwn(KIND_LABEL, k as PropertyKey) ? KIND_LABEL[k as BackendKind] : showable(String(k))

const lastIndex = (events: HarnessEvent[], type: string): number => {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === type) return i
  return -1
}

const payload = (e: HarnessEvent | undefined): Record<string, any> | undefined =>
  e?.type === 'llm_request' && e.payload && typeof e.payload === 'object' ? (e.payload as Record<string, any>) : undefined

/** The model of the first request, as sent. */
export function runModel(events: HarnessEvent[]): string | undefined {
  const m = payload(events.find((e) => e.type === 'llm_request'))?.model
  return typeof m === 'string' ? m : undefined
}

/** The window the last request asked for (Ollama native only). */
export function runWindow(events: HarnessEvent[]): number | undefined {
  const n = payload(events[lastIndex(events, 'llm_request')])?.options?.num_ctx
  return typeof n === 'number' ? n : undefined
}

/** True when the view is at, or within `slack` px of, the end: the follow rule of live views. */
export const nearBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = 80): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= slack

/** The causes a run's summary (reason + turns) can explain without its trace. */
export function summaryCause(reason?: string, turns?: number): { k: Key; p?: Record<string, string | number> } | undefined {
  switch (reason) {
    case 'max_turns': return { k: 'end.maxTurns', p: { turns: turns ?? 0 } }
    case 'repeat_loop': return { k: 'end.repeat' }
    case 'parse_failed': return { k: 'end.parse' }
    case 'proxy_stopped': return { k: 'end.proxyStopped' }
    default: return undefined
  }
}

/** Why the run ended, when the end is not a plain final answer. */
export function endCause(events: HarnessEvent[]): { k: Key; p?: Record<string, string | number> } | undefined {
  const i = lastIndex(events, 'done')
  const done = events[i]
  if (done?.type !== 'done') return undefined
  const prev = events[i - 1]
  switch (done.reason) {
    case 'aborted':
      if (prev?.type === 'llm_request') return { k: 'end.waitModel', p: { turn: prev.turn } }
      if (prev?.type === 'tool_call') return { k: 'end.waitTool', p: { tool: prev.call.name } }
      if (prev?.type === 'approval_required') return { k: 'end.waitApproval' }
      return undefined
    case 'backend_error':
    case 'mcp_error': {
      const err = events[lastIndex(events, 'error')]
      return { k: 'end.error', p: { message: err?.type === 'error' ? err.message : '' } }
    }
    default: return summaryCause(done.reason, done.turns)
  }
}

/** Green is for PASS alone: a final answer is neutral, a run that ran into a wall red, the rest (turns, loop, abort) amber. */
export const reasonTone = (r: string) => r === 'final' ? '' : r.endsWith('error') ? 'err' : 'warn'

/** PASS/FAIL of what checked a run (a summary's `check`), '' when nothing did or it is not known. */
export const checkVerdict = (check?: boolean | null): '' | 'PASS' | 'FAIL' => typeof check === 'boolean' ? (check ? 'PASS' : 'FAIL') : ''
/** The end chip's text: `final` alone reads as success, so a final answer nothing checked says so; not known (null) stays `final`. */
export const reasonLabel = (reason: string | undefined, check?: boolean | null) => reason === 'final' && check === undefined ? 'final · unchecked' : reason ?? 'running'
/** The final check a run's events end on, by the run list's rule; undefined before `done`. */
export const endCheck = (events: HarnessEvent[]) => { const i = lastIndex(events, 'done'); return i < 0 ? undefined : endedOnCheck(events.slice(0, i)) }

/**
 * What a finished run came to: the first line of its answer (`done.text`, else the last reply), cut at 160 characters with
 * an ellipsis; `final` says whether it is an answer at all or only the last reply of a run that stopped; and the last check. All printable.
 */
export function outcome(events: HarnessEvent[]): { answer?: string; final: boolean; check?: { passed: boolean; command: string } } {
  const done = events[lastIndex(events, 'done')]
  const reply = events[lastIndex(events, 'llm_response')]
  const text = (done?.type === 'done' && done.text) || (reply?.type === 'llm_response' && reply.content) || ''
  const line = String(text).split('\n').find(l => l.trim())
  const chars = [...line?.trim() ?? '']
  const fc = events[lastIndex(events, 'final_check')]
  return {
    answer: line === undefined ? undefined : showableText(chars.length > 160 ? `${chars.slice(0, 160).join('')}…` : chars.join('')),
    final: done?.type === 'done' && done.reason === 'final',
    check: fc?.type === 'final_check' ? { passed: fc.passed, command: showableText(String(fc.command ?? '')) } : undefined,
  }
}
