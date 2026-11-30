import { test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { runAgent, previewRequest } from '../src/core/run.js'
import { payloadBuilder } from '../src/core/backends/index.js'
import { asksInfo, type HarnessConfig } from '../src/core/config.js'
import type { ServerInfo } from '../src/core/backends/types.js'
import { fakeBackend, harness, tmp } from './helpers.js'

const wire = (v: unknown) => JSON.parse(JSON.stringify(v))
const PROMPTED = { mode: 'prompted' as const, enforceSchema: true, promptedTemplate: 'T:{{tools}}', parseErrorHint: 'HINT' }
const OLLAMA = { kind: 'ollama' as const, baseUrl: 'http://x', model: 'm', temperature: 0.2 }

/** The body the run itself sends first: the real class builds it, a fake sends it. */
async function sentFirst(config: HarnessConfig, task: string, info?: ServerInfo) {
  const be = Object.assign(fakeBackend([{ content: 'done' }], payloadBuilder(config.backend)), { async serverInfo() { return info } })
  for await (const e of runAgent({ config, task, workdir: await tmp('lhb-preview-') }, { backend: be })) if (e.type === 'llm_request') return e.payload
  throw new Error('no request')
}

const TABLE: [string, HarnessConfig, ServerInfo?][] = [
  ['keyless openai', harness()],
  ['openrouter with a reasoning effort', harness({ backend: { kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'a/b', temperature: 0, reasoningEffort: 'low', apiKeyEnv: 'LHB_PREVIEW_UNSET_API_KEY' } })],
  ['anthropic with maxTokens', harness({ backend: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'm', temperature: 0, maxTokens: 2048, apiKeyEnv: 'LHB_PREVIEW_UNSET_API_KEY' } })],
  ['ollama, hermes', harness({ backend: { ...OLLAMA, think: false, numCtx: 4096 }, toolCalls: { ...PROMPTED, format: 'hermes' } })],
  ['ollama, prompted json with a schema', harness({ backend: OLLAMA, toolCalls: PROMPTED })],
  ['readRanges with bashTimeoutS', harness({ backend: OLLAMA, tools: { enabled: ['read_file', 'bash'], approveBash: false, readRanges: true, bashTimeoutS: 60 } })],
  ['a model that takes no temperature', harness({ backend: { ...OLLAMA, maxTokens: 512 } }), { takes: { temperature: false } }],
  ['anthropic, the cap from the model', harness({ backend: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'm', temperature: 0, apiKeyEnv: 'LHB_PREVIEW_UNSET_API_KEY' } }), { maxOutput: 4096 }],
]
test.each(TABLE)('preview equals the run\'s first request: %s', async (_, config, info) => {
  const sent = await sentFirst(config, 'do the thing', info)
  expect(wire(previewRequest(config, 'do the thing', info))).toEqual({ payload: wire(sent) })
})

test('preview equals the recorded example runs', () => {
  const dir = join(import.meta.dirname, '..', 'example-runs')
  const bench = JSON.parse(readFileSync(join(dir, 'bench-example.json'), 'utf8')) as { harnesses: { name: string; config: HarnessConfig }[] }
  const traces = readdirSync(dir).filter(f => f.endsWith('.jsonl'))
  expect(traces).toHaveLength(4)
  for (const f of traces) {
    const lines = readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    const { harness: name, task } = lines[0].meta
    const config = bench.harnesses.find(h => h.name === name)!.config
    expect(wire(previewRequest(config, task)), f).toEqual({ payload: lines.find(l => l.type === 'llm_request').payload })
  }
})

test('a template of many {{tools}} is too large in prompted mode, and not used in native', () => {
  const promptedTemplate = '{{tools}}'.repeat(5000)
  const r = previewRequest(harness({ toolCalls: { ...PROMPTED, promptedTemplate } }), 'do')
  expect(r).toEqual({ tooLarge: expect.any(Number) })
  expect((r as { tooLarge: number }).tooLarge).toBeGreaterThan(1_000_000)
  expect(previewRequest(harness({ toolCalls: { ...PROMPTED, mode: 'native', promptedTemplate } }), 'do')).toHaveProperty('payload')
})

test('a tool named a hundred thousand times is too large in native mode too', () => {
  const tools = { enabled: Array(100_000).fill('bash'), approveBash: false, bashTimeoutS: 60 }
  expect(previewRequest(harness({ tools }), 'do')).toEqual({ tooLarge: expect.any(Number) })
  expect(previewRequest(harness({ tools, toolCalls: PROMPTED }), 'do')).toEqual({ tooLarge: expect.any(Number) })
  // and a system prompt alone
  expect(previewRequest(harness({ systemPrompt: 'x'.repeat(1_000_001), tools: { enabled: [], approveBash: false } }), 'do')).toEqual({ tooLarge: 1_000_001 })
})

test('the task goes as it is typed', () => {
  expect((previewRequest(harness(), '  do \n') as { payload: { messages: { content: string }[] } }).payload.messages[1].content).toBe('  do \n')
})

test('the size said for a preview that fits the cap is the system prompt\'s own', () => {
  // just under the cap: built, and its real length is what the rule computed
  const config = harness({ toolCalls: { ...PROMPTED, promptedTemplate: 'a{{tools}}b{{tools}}' } })
  const { payload } = previewRequest(config, 'do') as { payload: { messages: { content: string }[] } }
  const again = previewRequest({ ...config, systemPrompt: 'x'.repeat(1_000_001 - payload.messages[0].content.length) + config.systemPrompt }, 'do')
  expect(again).toEqual({ tooLarge: 1_000_001 })
})

test('keyless openai ignores info, as the run never asks for it', () => {
  const r = previewRequest(harness(), 'do', { takes: { temperature: false } }) as { payload: { temperature?: number } }
  expect(r.payload.temperature).toBe(0)
})

test('anthropic without maxTokens: a refusal without info, the model\'s cap with it', () => {
  const config = harness({ backend: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'm', temperature: 0, apiKeyEnv: 'LHB_PREVIEW_UNSET_API_KEY' } })
  expect(previewRequest(config, 'do')).toEqual({ refuse: 'maxTokens' })
  expect(previewRequest(config, 'do', { maxOutput: 4096 })).toMatchObject({ payload: { max_tokens: 4096 } })
})

test('a preview names no tool of an MCP server and runs no hook', () => {
  const config = harness({ backend: OLLAMA, mcpServers: { fs: { command: 'definitely-not-a-command' } }, hooks: { userPrompt: { command: 'definitely-not-a-command' } } })
  const r = previewRequest(config, 'do') as { payload: { tools: unknown[]; messages: { content: string }[] } }
  expect(r.payload.tools).toHaveLength(2)
  expect(r.payload.messages[1].content).toBe('do')
})

test('asksInfo: every backend but a keyless openai one', () => {
  expect(asksInfo({ kind: 'openai' })).toBe(false)
  expect(asksInfo({ kind: 'openai', apiKeyEnv: 'X_API_KEY' })).toBe(true)
  expect(asksInfo({ kind: 'ollama' })).toBe(true)
  expect(asksInfo({ kind: 'anthropic', apiKeyEnv: 'X_API_KEY' })).toBe(true)
})

test('the body is the one of the real address: OpenRouter takes the effort in its own form', () => {
  const at = (baseUrl: string) => (previewRequest(harness({ backend: { kind: 'openai', baseUrl, model: 'a/b', temperature: 0, reasoningEffort: 'low', apiKeyEnv: 'LHB_PREVIEW_UNSET_API_KEY' } }), 'do') as { payload: Record<string, unknown> }).payload
  expect(at('https://openrouter.ai/api/v1')).toMatchObject({ reasoning: { effort: 'low' } })
  expect(at('https://api.example.com/v1')).toMatchObject({ reasoning_effort: 'low' })
})
