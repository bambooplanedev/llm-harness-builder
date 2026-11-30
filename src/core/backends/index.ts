import { apiKey, isHttpUrl, keyErrors, keyProblem, type HarnessConfig } from '../config.js'
import { defaultFetch, type Backend, type ChatRequest } from './types.js'
import { OpenAIBackend } from './openai.js'
import { OllamaBackend } from './ollama.js'
import { AnthropicBackend } from './anthropic.js'
export * from './types.js'

/** `env`: where the variable `backend.apiKeyEnv` names is read. Every caller asks keyProblem first and refuses with its
 *  own words, so a missing value here is a bug, not a user's mistake. */
export function createBackend(b: HarnessConfig['backend'], env: NodeJS.ProcessEnv = process.env): Backend {
  if (b.kind === 'ollama') return new OllamaBackend(b.baseUrl)
  if (b.kind === 'anthropic' && b.apiKeyEnv === undefined) throw new Error('backend.kind anthropic needs backend.apiKeyEnv')
  if (b.apiKeyEnv === undefined) return new OpenAIBackend(b.baseUrl)
  // A safety net: every caller validates first, but a key must never go out over a URL the rules refuse.
  const refused = isHttpUrl(b.baseUrl) ? keyErrors(b) : ['backend.baseUrl must be an http(s) URL']
  if (refused.length) throw new Error(refused[0])
  const key = apiKey(b, env)
  if (!key) throw new Error(`backend.apiKeyEnv: ${keyProblem(b, env)}`)
  if (b.kind === 'anthropic') return new AnthropicBackend(b.baseUrl, defaultFetch, key, b.apiKeyEnv)
  return new OpenAIBackend(b.baseUrl, defaultFetch, key)
}

/** The body a backend of this kind makes of a request, with no backend to send it: no key is read, and its fetch throws.
 *  baseUrl is the real one (OpenRouter's body differs) and must be valid: the caller validates first. */
export function payloadBuilder(b: HarnessConfig['backend']): (req: ChatRequest) => unknown {
  const never = (() => { throw new Error('a payload builder sends nothing') }) as unknown as typeof defaultFetch
  const be = b.kind === 'ollama' ? new OllamaBackend(b.baseUrl, never) : b.kind === 'anthropic' ? new AnthropicBackend(b.baseUrl, never, '', '') : new OpenAIBackend(b.baseUrl, never)
  return req => be.buildPayload(req)
}
