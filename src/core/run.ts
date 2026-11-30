import { NO_THINK_LINE, asksInfo, type HarnessConfig, type RunParams } from './config.js'
import { mcpApprovalName, UNTIL_BASH, PROMPT_HOOK, type Ev, type HarnessEvent, type ToolCall, type DoneReason } from './events.js'
import { createBackend, payloadBuilder, sendRetrying, isStop, BackendError, type Backend, type ChatMessage, type ChatRequest, type Delta, type NormalizedResponse, type ServerInfo, type ToolSchema, type Usage } from './backends/index.js'
import { TOOL_SCHEMAS, READ_FILE_RANGES, runTool } from './tools/index.js'
import { GUARD_BLOCKED } from './tools/errors.js'
import { cutLines } from './tools/fs.js'
import { bash } from './tools/bash.js'
import { renderTools, PROMPTED_SCHEMA } from './prompts.js'
import { parsePrompted, parseHermes } from './parse.js'
import { applyBudget } from './tokens.js'
import { normPath } from './analyze.js'
import { startServers, type McpSession } from './mcp.js'
import { keyRedactor } from './redact.js'
import { costOf } from './cost.js'
import { notesBlock } from './notes.js'
import { knobsOff } from './knobs.js'
import { runPromptHook, HOOK_TIMEOUT_MS } from './hooks.js'

export type RunOpts = {
  signal?: AbortSignal
  approve?: (call: ToolCall) => Promise<boolean>
  backend?: Backend
  onDelta?: (d: Delta) => void
  /** The wait before a 429 is tried again, in ms; absent = Retry-After, else 60 s. */
  retryMs?: number
  /** Seam for tests; defaults to the real stdio client. */
  mcp?: typeof startServers
  /** Seam for tests; defaults to the real child process. */
  promptHook?: typeof runPromptHook
  /** hooks.userPrompt's timeout, for tests; absent = HOOK_TIMEOUT_MS. */
  hookTimeoutMs?: number
}

// Claude Code's cap on a hook's context.
const HOOK_CONTEXT_CAP = 10_000

// loop.freshContext. Appended to the task, not sent as a second user message: no chat template sees two user turns in a row.
// It does not name the call that looped: that would put the loop back into the new history.
const FRESH_NOTE = 'Note: an earlier attempt at this task was cleared from this conversation. Files in the project may already have been changed. Look at their current state before editing.'

/** Whether a run of this harness can stop at an approval: exactly the places below that call opts.approve —
 *  an mcp server to start, loop.untilBash and hooks.userPrompt before the run, bash under approveBash. The CLI asks this before a
 *  trace exists or a request goes out, so a run nobody can answer is refused instead of left waiting. */
export const mayAsk = (c: HarnessConfig): boolean =>
  (c.tools.approveBash && c.tools.enabled.includes('bash')) || c.loop.untilBash !== undefined || c.hooks?.userPrompt !== undefined || Object.keys(c.mcpServers ?? {}).length > 0

type Takes = NonNullable<ServerInfo['takes']>

/** Anthropic needs a max_tokens: absent from the harness, it is the model's own cap (knobsOff refused when neither is known). */
const maxTokensOf = (config: HarnessConfig, info: ServerInfo | undefined) =>
  config.backend.kind === 'anthropic' ? config.backend.maxTokens ?? info?.maxOutput : config.backend.maxTokens

// Depends on the '30s' in TOOL_SCHEMAS.bash.description (tools/index.ts).
const builtinSchemas = (config: HarnessConfig): ToolSchema[] =>
  config.tools.enabled.map(n => n === 'read_file' && config.tools.readRanges ? READ_FILE_RANGES : n === 'bash' && config.tools.bashTimeoutS ? { ...TOOL_SCHEMAS[n], description: TOOL_SCHEMAS[n].description.replace('30s', `${config.tools.bashTimeoutS}s`) } : TOOL_SCHEMAS[n])

/** What a run opens with: the tools, the system message and the first history. `task` is the one that goes out: notes and
 *  the prompt hook's context are on it already. `redact` cleans the MCP servers' instructions; nothing here reads a key. */
export function openingParts(config: HarnessConfig, task: string, o: { mcp?: Pick<McpSession, 'tools' | 'servers'>; redact?: (s: string) => string } = {}): { schemas: ToolSchema[]; system: string; messages: ChatMessage[] } {
  const schemas = [...builtinSchemas(config), ...(o.mcp?.tools ?? [])]
  // mcpServers.<name>.useInstructions: each server's instructions after the prompt, under its name, redacted like its tool results.
  const base = config.systemPrompt + (o.mcp?.servers ?? []).map(s => s.instructions ? `\n\nInstructions from MCP server "${s.server}":\n${o.redact ? o.redact(s.instructions) : s.instructions}` : '').join('')
  const system = config.toolCalls.mode === 'prompted'
    ? base + '\n\n' + config.toolCalls.promptedTemplate.split('{{tools}}').join(renderTools(schemas, config.toolCalls.format))
    : base
  return { schemas, system, messages: [{ role: 'system', content: system }, { role: 'user', content: task }] }
}

/** The request of one turn. `hot`: the turn after a repeat, for loop.repeatTemperature and loop.repeatThinkTokens;
 *  `systemThinking`: the system message such a thinking turn carries instead of the history's own. */
export function turnRequest(config: HarnessConfig, p: { messages: ChatMessage[]; schemas: ToolSchema[]; systemThinking: string },
  o: { takes: Takes; maxTokens?: number; answerSchema?: ChatRequest['responseSchema']; hot: boolean }): ChatRequest {
  const { takes } = o, prompted = config.toolCalls.mode === 'prompted', hermes = prompted && config.toolCalls.format === 'hermes'
  const thinkTokens = config.loop.repeatThinkTokens, think = o.hot && thinkTokens !== undefined
  return {
    model: config.backend.model, messages: think ? [{ role: 'system', content: p.systemThinking }, ...p.messages.slice(1)] : p.messages,
    temperature: takes.temperature === false ? undefined : o.hot && config.loop.repeatTemperature !== undefined ? config.loop.repeatTemperature : config.backend.temperature,
    numCtx: config.backend.numCtx, maxTokens: takes.maxTokens === false ? undefined : think ? thinkTokens : o.maxTokens,
    // A thinking turn needs the template's switch on as well: with it off, the /think line would be overruled.
    think: config.backend.think === undefined || takes.think === false ? undefined : think || config.backend.think,
    ...(config.backend.reasoningEffort === undefined || takes.reasoningEffort === false ? {} : { reasoningEffort: config.backend.reasoningEffort }),
    tools: prompted || !p.schemas.length ? undefined : p.schemas,
    // The schema is the form of the final answer, not of the turns before it, so it goes out only where no call can be made.
    // Such a run is one request: nothing in it can loop, run a script or write a file.
    responseSchema: prompted ? (!hermes && config.toolCalls.enforceSchema ? PROMPTED_SCHEMA : undefined)
      : !p.schemas.length && config.toolCalls.enforceSchema ? o.answerSchema : undefined,
  }
}

/** A system prompt and tools longer than this, together, are not built for a preview. */
export const PREVIEW_MAX_SYSTEM = 1_000_000
export type Preview = { payload: unknown } | { refuse: 'tools' | 'schema' | 'maxTokens' } | { tooLarge: number }

/**
 * The first request a run of this harness would send, without a run: no backend is asked, no MCP server or hook is
 * started, no key, environment or file is read. What only a run knows is not in it: the tools and instructions of MCP
 * servers, the prompt hook's context, the folder's notes. `info`: what the server said of the model, when the caller has it;
 * it is dropped where a run would not ask. The config is validated by the caller.
 */
export function previewRequest(config: HarnessConfig, task: string, info?: ServerInfo): Preview {
  if (!asksInfo(config.backend)) info = undefined
  const { refuseKind } = knobsOff(config, info)
  if (refuseKind) return { refuse: refuseKind }
  // Sized before it is built. Prompted: the template may hold {{tools}} any number of times. Native: the tools go as they
  // are, and a harness may name one any number of times.
  const schemas = builtinSchemas(config), t = config.toolCalls.promptedTemplate
  const len: Record<string, number> = {} // one tool name is one schema within a harness
  const size = config.systemPrompt.length + (config.toolCalls.mode === 'prompted'
    ? 2 + t.length + (t.split('{{tools}}').length - 1) * (renderTools(schemas, config.toolCalls.format).length - '{{tools}}'.length)
    : schemas.reduce((n, x) => n + (len[x.name] ??= JSON.stringify(x).length), 0))
  if (size > PREVIEW_MAX_SYSTEM) return { tooLarge: size }
  const { system, messages } = openingParts(config, task)
  const req = turnRequest(config, { messages, schemas, systemThinking: system }, { takes: info?.takes ?? {}, maxTokens: maxTokensOf(config, info), hot: false })
  return { payload: payloadBuilder(config.backend)(req) }
}

export async function* runAgent(params: RunParams, opts: RunOpts = {}): AsyncGenerator<HarnessEvent> {
  const { config, workdir, answerSchema } = params
  // Notes ride on the task itself, so a freshContext reset sends them again with it.
  const block = notesBlock(params.notes ?? [])
  let task = block ? params.task + '\n\n' + block : params.task
  const backend = opts.backend ?? createBackend(config.backend)
  // The backend key's value never enters the history from tool or check output, and never reaches an event: that output
  // is cleaned before the history takes it, every event is a cleaned copy, and what goes to the server or to a tool is
  // left as it is.
  const keyName = config.backend.apiKeyEnv
  const redact = keyRedactor(config.backend)
  const prompted = config.toolCalls.mode === 'prompted'
  const hermes = prompted && config.toolCalls.format === 'hermes'

  let seq = 0, turn = 0, toolCallCount = 0, parseFails = 0, callSeq = 0
  let lastUsage: Usage | undefined
  const ev = (e: Ev): HarnessEvent => redact.deep({ seq: seq++, turn, ts: Date.now(), ...e } as HarnessEvent)
  const done = (reason: DoneReason, text?: string) => ev({ type: 'done', reason, text, turns: turn, toolCallCount })

  let mcp: McpSession | undefined
  const mcpNames = Object.keys(config.mcpServers ?? {})
  if (mcpNames.length) {
    let i = 0
    for (const name of mcpNames) {
      const s = config.mcpServers![name]
      const call: ToolCall = {
        callId: `mcp${++i}`, name: mcpApprovalName(name),
        args: { command: [s.command, ...(s.args ?? [])].join(' ') },
      }
      if (opts.signal?.aborted) { yield done('aborted'); return }
      yield ev({ type: 'approval_required', call })
      if (!opts.approve) {
        yield ev({ type: 'error', message: `mcp server "${name}" needs approval but no approval handler is available` })
        yield done('mcp_error'); return
      }
      const ok = await opts.approve(call)
      if (opts.signal?.aborted) { yield done('aborted'); return }
      if (!ok) { yield done('mcp_error'); return }
    }
  }
  // loop.untilBash comes from the harness file like an mcp command does, so it is asked about the same way: before any
  // model time, and before a server is started, so that a refusal leaves no child behind.
  let untilSeq = 0
  async function* approveUntil(): AsyncGenerator<HarnessEvent, boolean> {
    if (opts.signal?.aborted) { yield done('aborted'); return false }
    const call: ToolCall = { callId: `until${untilSeq++}`, name: UNTIL_BASH, args: { command: config.loop.untilBash } }
    yield ev({ type: 'approval_required', call })
    const ok = opts.approve ? await opts.approve(call) : false
    if (opts.signal?.aborted) { yield done('aborted'); return false }
    if (!ok) {
      yield ev({ type: 'error', message: opts.approve ? 'loop.untilBash was not approved' : 'loop.untilBash needs approval but no approval handler is available' })
      yield done('aborted')
    }
    return ok
  }
  if (config.loop.untilBash !== undefined && !(yield* approveUntil())) return
  // hooks.userPrompt: the same question for the same reason, after untilBash and before any server starts.
  const hook = config.hooks?.userPrompt
  if (hook) {
    if (opts.signal?.aborted) { yield done('aborted'); return }
    const call: ToolCall = { callId: 'hook0', name: PROMPT_HOOK, args: { command: JSON.stringify([hook.command, ...(hook.args ?? [])]) } }
    yield ev({ type: 'approval_required', call })
    const ok = opts.approve ? await opts.approve(call) : false
    if (opts.signal?.aborted) { yield done('aborted'); return }
    if (!ok) {
      yield ev({ type: 'error', message: opts.approve ? 'hooks.userPrompt was not approved' : 'hooks.userPrompt needs approval but no approval handler is available' })
      yield done('aborted'); return
    }
  }
  if (mcpNames.length) {
    try {
      mcp = await (opts.mcp ?? startServers)(config.mcpServers!, workdir, {
        signal: opts.signal, taken: new Set(config.tools.enabled), dropEnv: keyName,
      })
    } catch (e) {
      if (opts.signal?.aborted) { yield done('aborted'); return }
      yield ev({ type: 'error', message: (e as Error).message })
      yield done('mcp_error'); return
    }
  }

  // mcp is live from here on (when mcpServers is non-empty); everything that can throw or yield
  // from this point must run inside this try, so a thrown error from a consumer or from
  // renderTools() still reaches the finally and mcp.close() runs — no detached child outlives the run.
  try {
    if (mcp) for (const s of mcp.servers) yield ev({ type: 'mcp_server_start', ...s })
    // Once, before the first request: what the model does not take is not sent, or, when that would change the harness, nothing is.
    // Not for keyless openai (llama-server): its answer holds no `takes`, and a router loads the model it is asked about.
    const info = asksInfo(config.backend) ? await backend.serverInfo?.(config.backend.model) : undefined
    const knobs = knobsOff(config, info, answerSchema), takes = info?.takes ?? {}
    if (knobs.refuse) { yield ev({ type: 'error', message: knobs.refuse }); yield done('backend_error'); return }
    if (knobs.off.length) yield ev({ type: 'knobs_off', off: knobs.off })
    if (hook) {
      // Once per run, on the task without notes. Its context goes on `task`, so a freshContext reset sends it again.
      const r = await (opts.promptHook ?? runPromptHook)(hook, { task: params.task, workdir }, { signal: opts.signal, timeoutMs: opts.hookTimeoutMs ?? HOOK_TIMEOUT_MS })
      // An abort during the drain after the hook exited is not reported by runPromptHook.
      const error = opts.signal?.aborted ? 'aborted' : r.error
      // Redacted first, then cut, so no part of the key is left at the cut. A block or an abort sends nothing.
      const c = error ? '' : redact.text(r.context ?? '')
      const sent = c.length > HOOK_CONTEXT_CAP ? c.slice(0, HOOK_CONTEXT_CAP) + `\n[truncated: ${c.length - HOOK_CONTEXT_CAP} more chars]` : c
      yield ev({
        type: 'prompt_hook', command: hook.command, args: hook.args ?? [], ms: r.ms, exitCode: r.exitCode, error, chars: sent.length,
        ...(sent !== c ? { truncated: true } : {}), ...(r.stderr ? { stderr: r.stderr } : {}),
      })
      if (error === 'aborted') { yield done('aborted'); return }
      if (error === 'blocked') {
        yield ev({ type: 'error', message: `the prompt hook blocked the task${r.reason ? `: ${r.reason}` : ''}` })
        yield done('aborted'); return
      }
      if (sent) task = sent + '\n\n' + task
    }
    const maxTokens = maxTokensOf(config, info)
    const { schemas, system, messages } = openingParts(config, task, { mcp, redact: s => redact.text(s) })
    if (block) yield ev({ type: 'notes_loaded', ids: params.notes!.map(n => n.id), chars: block.length })
    // loop.repeatThinkTokens: the system message of a thinking turn. It is sent for that turn only and never enters the history.
    const thinkTokens = config.loop.repeatThinkTokens
    const systemThinking = system.replace(NO_THINK_LINE, '/think')
    const max = config.context?.maxToolOutputChars
    const cut = (s: string) => max !== undefined && s.length > max ? s.slice(0, max) + `\n[truncated: ${s.length - max} more chars]` : s
    const ctx = {
      workdir,
      // Present only when the harness asked for it; the tools treat "absent" as "guard off".
      reads: config.tools.requireReadBeforeEdit ? new Set<string>() : undefined,
      readRanges: config.tools.readRanges,
      partReads: config.tools.readRanges && config.tools.requireReadBeforeEdit ? new Set<string>() : undefined,
      lastRead: undefined as { file: string; first: number; total: number; capped?: number } | undefined,
      explainEditMiss: config.tools.explainEditMiss,
      // bash and loop.untilBash get the base environment plus these names; see tools/env.ts.
      bashEnv: config.tools.bashEnv,
      readMaxBytes: config.tools.readMaxBytes,
      bashMaxBytes: config.tools.bashMaxBytes,
      bashTimeoutS: config.tools.bashTimeoutS,
    }
    // loop.maxRepeats: how many times each call was made since the files last changed through a tool.
    // An edit that has succeeded is counted over the whole run: it succeeds twice only when it was undone in between.
    const seen = new Map<string, number>()
    const applied = new Set<string>()
    // tools.editMissEscalation: failed edit_file calls per file since that file was last read or changed through a tool.
    const misses = new Map<string, number>()
    // loop.repeatTemperature, loop.repeatThinkTokens: true while the previous turn carried a repeat. Never true without one of them:
    // a harness with maxRepeats alone must send the requests it always sent.
    let hot = false
    let wasReset = false // loop.freshContext fires once; a second loop is for maxRepeats to end

    while (true) {
      if (opts.signal?.aborted) { yield done('aborted'); return }
      if (turn >= config.loop.maxTurns) { yield done('max_turns'); return }
      turn++

      const { dropped: droppedChars, tokens: estimatedTokens } = applyBudget(messages, config.context?.budgetTokens ?? 0)
      const req = turnRequest(config, { messages, schemas, systemThinking }, { takes, maxTokens, answerSchema, hot })
      const payload = backend.buildPayload(req)
      const exactTokens = await backend.countTokens?.(payload, opts.signal)
      yield ev({ type: 'context_stats', estimatedTokens, exactTokens, budgetTokens: config.context?.budgetTokens, droppedChars, usage: lastUsage })
      yield ev({ type: 'llm_request', payload })

      const t0 = Date.now()
      let waited = 0 // 429 pauses are the server's rate limit, not the model's time
      let res: NormalizedResponse
      try {
        res = await sendRetrying(backend, payload, opts.signal, opts.onDelta, opts.retryMs, ms => { waited += ms })
      } catch (e) {
        // A stop thrown back by a wait the timeout cut short is that stop, not an abort.
        if (opts.signal?.aborted && !(e instanceof BackendError && isStop(e))) { yield done('aborted'); return }
        const cause = (e as any)?.cause?.code ?? (e as any)?.cause?.message
        const message = `${(e as Error).message}${cause ? ` (${cause})` : ''}`
        const be = e as { body?: string; status?: number; moderated?: boolean; midReply?: boolean }
        yield ev({ type: 'error', message, body: be.body, ...be.status === undefined ? {} : { status: be.status }, ...be.moderated ? { moderated: true } : {}, ...be.midReply ? { midReply: true } : {} })
        yield done('backend_error'); return
      }
      lastUsage = res.usage
      const cost = costOf(res.usage, config.backend.pricePerMTok)
      yield ev({ type: 'llm_response', raw: res.raw, content: res.content, reasoning: res.reasoning, usage: res.usage, ...cost === undefined ? {} : { costUsd: cost }, latencyMs: Math.max(0, Date.now() - t0 - waited) })

      // ---- parse -------------------------------------------------------------
      let calls: { name: string; args: Record<string, unknown>; backendId?: string; argsError?: string }[] = []
      let final: string | null = null
      let parseError: string | null = null
      if (res.truncated) {
        parseError = 'response truncated by max tokens (finish_reason=length)'
      } else if (prompted) {
        const p = hermes ? parseHermes(res.content) : parsePrompted(res.content)
        if (hermes && res.toolCalls.length && !(p.ok && p.calls.length) && !res.content.includes('<tool_call>')) {
          // llama-server/Ollama (version- and template-dependent) may have lifted the <tool_call>
          // blocks into tool_calls and left content empty or prose-only. Use them; the trace keeps raw.
          // Only when content carries no <tool_call> text at all — if it does, the block is malformed
          // (parseHermes rejected it), and that must surface as a parse_error, not be silently swallowed.
          calls = res.toolCalls
        } else if (p.ok) {
          if (p.calls.length === 0 && (p.final === null || p.final.trim() === ''))
            parseError = 'response has no tool calls and no final answer'
          else { calls = p.calls; final = p.final }
        } else parseError = p.message
      } else {
        calls = res.toolCalls
        if (calls.length === 0) {
          if (res.content.trim() === '') parseError = 'empty response without tool calls'
          else final = res.content
        }
      }

      if (parseError) {
        parseFails++
        hot = false // the retry of a reply that did not parse is not the place for more noise, or for the thinking that may have cut it off
        // A response cut off at the token limit has filled the window, so sent back whole the retry cannot fit.
        // Only the marker goes back: a kept head made the model repeat the form that had just run away.
        const marker = `[response cut off at the token limit: kept 0 of ${res.content.length} chars]`
        const clip = res.truncated && marker.length < res.content.length
        messages.push({ role: 'assistant', content: clip ? marker : res.content })
        messages.push({ role: 'user', content: config.toolCalls.parseErrorHint })
        yield ev({ type: 'parse_error', message: parseError, content: res.content, droppedChars: clip ? res.content.length : undefined })
        if (parseFails >= 2) { yield done('parse_failed'); return }
        continue
      }
      parseFails = 0
      // hermes fallback: put the blocks back into the text so the history shows the call before its <tool_response>
      const assistantText = hermes && calls.length && !res.content.includes('<tool_call>')
        ? [res.content, ...calls.map(c => `<tool_call>\n${JSON.stringify({ name: c.name, arguments: c.args })}\n</tool_call>`)].filter(Boolean).join('\n')
        : res.content
      // native only for a reply that goes back unchanged: a signature covers every block before it
      const native = res.native && assistantText === res.content && calls === res.toolCalls ? res.native : undefined
      messages.push({ role: 'assistant', content: assistantText, toolCalls: prompted ? undefined : res.toolCalls, ...native && { native } })

      if (calls.length === 0) {
        const command = config.loop.untilBash
        if (command === undefined) { yield done('final', final ?? res.content); return }
        // The check runs files the model wrote. Under approveBash nothing of the model's runs unasked, so this does not either.
        if (config.tools.approveBash && !(yield* approveUntil())) return
        const raw = await bash({ command }, ctx)
        if (opts.signal?.aborted) { yield done('aborted'); return }
        // bash() writes the exit tail last, so output cannot forge it; read it before the cut, which takes the tail away.
        const passed = raw.endsWith('\n[exit 0]')
        const out = redact.text(raw)
        yield ev({ type: 'final_check', command, passed, output: cut(out) })
        if (passed) { yield done('final', final ?? res.content); return }
        // loop.maxRepeats: a failed check is counted like a call, under its own key. What the claim said is not compared:
        // with no file change in between, the check had nothing new to find. loop.freshContext does not fire here.
        const key = UNTIL_BASH + command
        const n = config.loop.maxRepeats === undefined ? 1 : (seen.get(key) ?? 0) + 1
        seen.set(key, n)
        hot = n > 1 && (config.loop.repeatTemperature !== undefined || thinkTokens !== undefined)
        messages.push({ role: 'user', content: `not finished: \`${command}\` did not exit 0\n${cut(out)}${n > 1 ? `\nnote: check #${n} with no file change since the last one` : ''}`, isToolResult: true })
        if (n - 1 > (config.loop.maxRepeats ?? Infinity)) { yield done('repeat_loop'); return }
        continue
      }

      // ---- tools -------------------------------------------------------------
      const wrapped: string[] = []
      hot = false
      let reset = false
      for (const c of calls) {
        if (opts.signal?.aborted) { yield done('aborted'); return }
        const call: ToolCall = { callId: `c${++callSeq}`, name: c.name, args: c.args, backendId: c.backendId ?? `c${callSeq}` }
        c.backendId = call.backendId // so the assistant message in history carries the same id as the tool message
        toolCallCount++
        yield ev({ type: 'tool_call', call })

        let result: { output: string; error: boolean } | undefined
        if (c.argsError) {
          result = { output: `tool ${c.name}: invalid arguments: ${c.argsError}`, error: true }
        } else if (c.name === 'bash' && config.tools.approveBash && config.tools.enabled.includes('bash')) {
          yield ev({ type: 'approval_required', call })
          const ok = opts.approve ? await opts.approve(call) : false
          if (!ok) result = { output: 'denied by user', error: true }
        }
        if (!result) {
          result = await runTool(c.name, c.args, ctx, config.tools.enabled, mcp)
        }
        // Before the cut: a key the cut split would leave its first half behind.
        result = { ...result, output: redact.text(result.output) }
        // A ranged read is cut at a line, after the redaction, so a mark cannot push the note out; "truncated" is whether the cut changed the text.
        const lines = ctx.lastRead !== undefined && max !== undefined
        let output = lines ? cutLines(result.output, max, ctx.lastRead!) ?? cut(result.output) : cut(result.output)
        const truncated = lines ? output !== result.output : max !== undefined && result.output.length > max
        // The cut hid lines the model never saw: that read is a part read for the guard, like a range.
        if (lines && truncated) ctx.partReads?.add(ctx.lastRead!.file)
        ctx.lastRead = undefined
        let repeats = 0
        if (config.loop.maxRepeats !== undefined) {
          // tools.readRanges: start/end tell reads apart, as numbers or digit strings; off, the key is what it always was.
          const key = c.name + JSON.stringify(c.name === 'read_file' && config.tools.readRanges ? { path: c.args.path, start: Number(c.args.start) > 1 ? Number(c.args.start) : undefined, end: Number(c.args.end) || undefined } : c.args)
          const n = (seen.get(key) ?? 0) + 1
          repeats = n - 1
          if (!result.error && (c.name === 'edit_file' || c.name === 'write_file')) {
            applied.add(key)
            for (const k of [...seen.keys()]) if (!applied.has(k)) seen.delete(k)
          }
          // A refusal by the guard is not recorded: read_file and then the same edit is the recovery we want.
          if (!(result.error && result.output.includes(GUARD_BLOCKED))) seen.set(key, n)
          if (repeats && (config.loop.repeatTemperature !== undefined || thinkTokens !== undefined)) hot = true
          if (repeats) output += `\nnote: identical call #${n} ${applied.has(key) ? 'in this run' : 'since the last file change'}`
        }
        // From the Nth failed edit of one file on, the error says to read it again. A read or a change of that file
        // starts the count over: reading it is exactly what the note asks for. The guard's refusal has its own text.
        const esc = config.tools.editMissEscalation
        if (esc !== undefined && ['edit_file', 'write_file', 'read_file'].includes(c.name)) {
          const p = normPath(c.args.path)
          if (c.name === 'edit_file' && result.error && !result.output.includes(GUARD_BLOCKED)) {
            const m = (misses.get(p) ?? 0) + 1
            misses.set(p, m)
            if (m >= esc) output += `\nnote: miss #${m} on ${p} — read the file again with read_file before editing it, or rewrite it with write_file`
          } else if (!result.error) misses.delete(p)
        }
        yield ev({ type: 'tool_result', callId: call.callId, name: call.name, output, truncated, error: result.error })
        if (repeats > (config.loop.maxRepeats ?? Infinity)) { yield done('repeat_loop'); return }
        // The rest of this response's calls do not run: no context would ever hold their results.
        if (!wasReset && repeats >= (config.loop.freshContext ?? Infinity)) { reset = true; break }

        if (hermes) wrapped.push(`<tool_response>\n${output}\n</tool_response>`)
        else if (prompted) wrapped.push(`<tool_result id="${call.callId}" name="${call.name}">\n${output}\n</tool_result>`)
        else messages.push({ role: 'tool', content: output, toolCallId: call.backendId!, name: call.name, isToolResult: true, ...result.error && { isError: true } })
      }
      if (reset) {
        wasReset = true
        const chars = messages.slice(2).reduce((n, m) => n + m.content.length, 0)
        messages.splice(0, messages.length, { role: 'system', content: system }, { role: 'user', content: task + '\n\n' + FRESH_NOTE })
        seen.clear(); applied.clear(); misses.clear(); ctx.reads?.clear(); ctx.partReads?.clear(); hot = false
        yield ev({ type: 'context_reset', chars })
        continue
      }
      if (prompted) messages.push({ role: 'user', content: wrapped.join('\n'), isToolResult: true })
    }
  } finally {
    mcp?.close()
  }
}
