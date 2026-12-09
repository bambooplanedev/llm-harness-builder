import http from 'node:http'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile, mkdir, mkdtemp, rm, stat, realpath } from 'node:fs/promises'
import type { ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RunStore, WorkdirBusyError } from './runs.js'
import { refusal } from '../core/origin.js'
import { proxies as proxyRunner } from './proxies.js'
import { validateConfig, backendErrors, keyProblem, safeName, type HarnessConfig, type RunParams } from '../core/config.js'
import { validateWorkdir } from '../core/tools/sandbox.js'
import { createBackend, type Backend } from '../core/backends/index.js'
import { keyRedactor } from '../core/redact.js'
import { unreachable } from '../core/preflight.js'
import type { HarnessEvent } from '../core/events.js'
import { benchFileName, BENCH_MAX_HARNESSES, BENCH_TASKS, isRuns, benchConsent, unaskedLines, backendLines } from '../core/bench.js'
import { TASKS, checkSlug } from '../core/tasks.js'
import { childEnv } from '../core/tools/env.js'
import { loadRepoTasks, consentText, consentHash, hasConsent, saveConsent } from '../core/repo-tasks.js'
import { readNotes, removeNotes, notesPath, notesKey } from '../core/notes.js'
import { splitSets, splitOf, runCount, MODES, neededFlips, referenceLabel, ALLOWED } from '../core/evolve.js'
import { previewRequest } from '../core/run.js'
import type { Knob } from '../core/backends/types.js'

/** `cli` starts `llm-harness-builder <args>` (args[0] is `bench`, `evolve` or `proxy`) with stdout and stderr piped; without it the page cannot start a job.
 *  `proxyKillMs`: how long Stop waits after SIGINT before SIGKILL (5000).
 *  `examplesDir`: recorded runs the three GET routes read with `?example=1`; nothing ever writes there. */
export type ServerOpts = { port: number; runsDir: string; harnessesDir: string; examplesDir?: string; staticDir?: string; backendFactory?: (b: HarnessConfig['backend']) => Backend; cli?: (args: string[]) => ChildProcess; proxyKillMs?: number }

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' }
const MAX_BODY_BYTES = 5e6

/** Why a runs per harness outside isRuns, or a harness name outside safeName, is refused. */
const RUNS_ERROR = 'n must be an integer from 1 to 50'
const HARNESS_NAME_ERROR = 'a harness name is 1 to 64 Latin letters, digits, _ . or -'
/** A bench JSON the page may name: one plain segment ending in .json. */
const benchName = (f: unknown): f is string => typeof f === 'string' && safeName(f) && f.endsWith('.json')
/** The words for a key the environment of serve does not hold, or undefined. */
const keyMissing = (b: HarnessConfig['backend']) => {
  const problem = keyProblem(b, process.env)
  return problem && `backend.apiKeyEnv: ${problem} in the environment serve was started from`
}

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body))
}
const readBody = (req: http.IncomingMessage) => new Promise<any>((resolve, reject) => {
  const chunks: Buffer[] = []
  let bytes = 0
  let settled = false
  const fail = (err: Error) => { if (settled) return; settled = true; chunks.length = 0; reject(err) }
  req.on('data', (c: Buffer) => {
    if (settled) return
    bytes += c.length
    if (bytes > MAX_BODY_BYTES) { req.destroy(); fail(new Error('body too large')); return }
    chunks.push(c)
  })
  req.on('end', () => {
    if (settled) return
    settled = true
    try { const s = Buffer.concat(chunks).toString('utf8'); resolve(s ? JSON.parse(s) : {}) } catch (e) { reject(e) }
  })
  req.on('error', fail)
})

const KNOBS = Object.keys({ temperature: 1, maxTokens: 1, think: 1, reasoningEffort: 1, tools: 1, responseSchema: 1 } satisfies Record<Knob, 1>)
const plainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
/** What the page says the server said of the model, for a preview. It comes from the page, so only the two fields a
 *  request depends on are taken, and only in the form the server gives them. */
function infoErrors(info: unknown): string[] {
  if (info === undefined) return []
  if (!plainObject(info)) return ['info must be an object']
  const e = Object.keys(info).filter(k => k !== 'takes' && k !== 'maxOutput').map(() => 'info takes only takes and maxOutput')
  const { takes, maxOutput } = info
  if (takes !== undefined && !(plainObject(takes) && Object.keys(takes).every(k => KNOBS.includes(k) && takes[k] === false))) e.push('info.takes must map knob names to false')
  if (maxOutput !== undefined && !(Number.isSafeInteger(maxOutput) && (maxOutput as number) > 0)) e.push('info.maxOutput must be a positive integer')
  return e
}

export async function startServer(opts: ServerOpts) {
  const store = new RunStore(opts.runsDir)
  const examples = opts.examplesDir ? new RunStore(opts.examplesDir) : undefined
  const backendFactory = opts.backendFactory ?? createBackend
  await mkdir(opts.harnessesDir, { recursive: true })
  /** The one bench or evolve this server started: one at a time, both would share one model server. `err` is an evolve's stderr tail. */
  let job: { kind: 'bench' | 'evolve'; child: ChildProcess; harness?: string; err: string } | undefined
  /** How the last evolve ended; its stdout and stderr tails keep filling in until the pipes close. */
  let lastEvolve: { harness: string; code: number | null; signal: string | null; err: string; out: string } | undefined
  /** Stop bench reached `benching` before its JSON existed: the start that waits says so, not a raw 502. */
  let stopping = false
  /** The JSON `benching` writes: GET /api/bench names it while it runs, so a reloaded page still offers Stop. */
  let benchingFile = ''
  const runningKind = () => job && job.child.exitCode === null && job.child.signalCode === null ? job.kind : undefined
  const busy = () => { const k = runningKind(); return k && `${k === 'bench' ? 'a' : 'an'} ${k} started from this page is still running` }
  /** Realpaths of the demo projects this server created: Check runs only in one of them, never in a folder the page names. */
  const demoDirs = new Set<string>()

  const proxies = opts.cli && proxyRunner(opts.cli, opts.proxyKillMs)

  const exists = (f: string) => stat(f).then(() => true, () => false)
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
  /** A bench's task and size as the CLI wants them: a known task; one with sizes needs one in range, one without takes none. */
  const sizeErrors = (task: unknown, size: unknown): string[] => {
    const max = typeof task === 'string' && Object.hasOwn(BENCH_TASKS, task) ? BENCH_TASKS[task] : undefined
    if (max === undefined) return [`task must be one of ${Object.keys(BENCH_TASKS).join('|')}`]
    if (max ? Number.isInteger(size) && (size as number) >= 1 && (size as number) <= max : size === undefined) return []
    return [max ? `size must be an integer from 1 to ${max} for ${task}` : `size: ${task} has no sizes`]
  }
  /** The one bench start: 409 while one runs, else spawns `opts.cli([bench, --out, ...args])`; 201 once its JSON exists (past preflight), else 502 with its stderr. */
  async function startBench(args: string[], cleanup?: () => void): Promise<{ status: 201 | 409 | 502; body: { file?: string; error?: string } }> {
    if (busy()) return { status: 409, body: { error: busy() } }
    const first = benchFileName(new Date())
    let out = first
    for (let i = 2; await exists(path.join(opts.runsDir, out)); i++) out = first.replace(/\.json$/, `-${i}.json`) // two in one second must not share a JSON
    const outPath = path.join(opts.runsDir, out)
    if (busy()) return { status: 409, body: { error: busy() } } // the awaits above let another start in
    stopping = false; benchingFile = out
    const child = opts.cli!(['bench', `--out=${outPath}`, ...args])
    job = { kind: 'bench', child, err: '' }
    child.stdout?.resume() // nothing reads a bench's stdout: a full pipe would stall it
    let tail = ''
    child.stderr?.on('data', (c: Buffer) => { tail = (tail + c).slice(-2000) }) // read to the end, or a full pipe stalls the bench
    if (cleanup) child.once('exit', cleanup)
    // Answered once the JSON exists, that is past preflight; a bench that dies before it (server down, no such model) is its stderr.
    const started = await new Promise<boolean>(resolve => {
      const done = (y: boolean) => { clearInterval(t); resolve(y) }
      const t = setInterval(() => void exists(outPath).then(y => y && done(true)), 200)
      child.once('exit', () => void exists(outPath).then(done))
      child.once('error', () => done(false))
    })
    return started ? { status: 201, body: { file: out } } : { status: 502, body: { error: stopping ? 'stopped before it started' : tail.trim() || 'bench exited before it wrote its JSON' } }
  }

  const server = http.createServer(async (req, res) => {
    try {
      // DNS rebinding (a foreign Host) and CSRF (a page of another origin, other localhost ports included): refused.
      // No Origin is a client that is not a browser (curl, tests) or a browser GET (this page's own, or a simple one from
      // elsewhere that cannot read the answer), and is allowed. A POST or PUT from a page always carries Origin, so a GET
      // route must never send a key, and writes only housekeeping: the runs directory, a missing `done` on a trace.
      const no = refusal(req)
      if (no) return json(res, 403, { error: no })
      const url = new URL(req.url ?? '/', 'http://localhost')
      const m = (method: string, re: RegExp) => req.method === method ? re.exec(url.pathname) : null
      let mm: RegExpExecArray | null

      const info = m('POST', /^\/api\/model-info$/)
      if (info || m('POST', /^\/api\/models$/)) {
        // POST, not GET: a GET from another page carries no Origin, and this request may send a key.
        const body = await readBody(req) as Record<string, unknown>
        const b = { kind: body.kind, baseUrl: body.baseUrl, model: info ? body.model : '', temperature: 0, ...(body.apiKeyEnv !== undefined ? { apiKeyEnv: body.apiKeyEnv } : {}) }
        const errors = backendErrors(b)
        if (info && (typeof b.model !== 'string' || !b.model)) errors.push('backend.model is required')
        // Past backendErrors the fields are what a backend config holds; only model-info asks for a model.
        const backend = b as unknown as HarnessConfig['backend']
        const missing = errors.length ? undefined : keyMissing(backend)
        if (missing) errors.push(missing)
        if (errors.length) return json(res, 400, { errors })
        const redact = keyRedactor(backend)
        try {
          if (!info) return json(res, 200, await backendFactory(backend).listModels())
          // Only what the form shows: undefined fields drop out of the JSON.
          const { nCtx, maxOutput, takes, takesFrom } = await backendFactory(backend).serverInfo?.(backend.model) ?? {}
          return json(res, 200, { nCtx, maxOutput, takes, takesFrom })
        }
        catch (e) {
          const text = (e as { body?: string }).body
          // No body = no HTTP answer at all: say what to start, not just "fetch failed".
          return json(res, 502, { error: redact.text(text === undefined ? unreachable(backend, e) : (e as Error).message), body: text === undefined ? undefined : redact.text(text) })
        }
      }
      if (m('GET', /^\/api\/harnesses$/)) {
        const files = (await readdir(opts.harnessesDir)).filter(f => f.endsWith('.json'))
        // An unreadable file is still listed, by name only.
        const list = await Promise.all(files.map(async f => {
          const name = f.slice(0, -5)
          try { const d = JSON.parse(await readFile(path.join(opts.harnessesDir, f), 'utf8')).description; return typeof d === 'string' ? { name, description: d } : { name } } catch { return { name } }
        }))
        return json(res, 200, list.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      }
      if ((mm = m('GET', /^\/api\/harnesses\/([^/]+)$/))) {
        if (!safeName(mm[1])) return json(res, 400, { error: HARNESS_NAME_ERROR })
        try { return json(res, 200, JSON.parse(await readFile(path.join(opts.harnessesDir, `${mm[1]}.json`), 'utf8'))) }
        catch { return json(res, 404, { error: 'not found' }) }
      }
      if ((mm = m('PUT', /^\/api\/harnesses\/([^/]+)$/))) {
        if (!safeName(mm[1])) return json(res, 400, { error: HARNESS_NAME_ERROR })
        const body = await readBody(req); const errs = validateConfig(body)
        if (errs.length) return json(res, 400, { errors: errs })
        await writeFile(path.join(opts.harnessesDir, `${mm[1]}.json`), JSON.stringify(body, null, 2) + '\n')
        return json(res, 200, { ok: true })
      }
      if (m('GET', /^\/api\/dirs$/)) {
        // The page's folder picker: names of subfolders only, never file contents. A browser cannot hand a page an absolute path.
        const dir = path.resolve(url.searchParams.get('path') || process.cwd())
        let entries
        try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) { return json(res, 400, { error: (e as Error).message }) }
        const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => ({ name: e.name, path: path.join(dir, e.name) })).sort((a, b) => a.name.localeCompare(b.name))
        return json(res, 200, { path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), dirs })
      }
      // `?example=1` on the three GET routes below reads the shipped examples; no POST route looks at it.
      const example = url.searchParams.get('example') === '1'
      const reads = example ? examples : store
      if (!reads && (m('GET', /^\/api\/runs$/) || m('GET', /^\/api\/bench$/) || m('GET', /^\/api\/runs\/[^/]+\/events$/))) return json(res, 404, { error: 'no examples here' })
      if (m('GET', /^\/api\/runs$/)) return json(res, 200, await reads!.list())
      if (m('GET', /^\/api\/bench$/)) {
        const file = url.searchParams.get('file')
        const own = !example && runningKind() === 'bench' ? benchingFile : undefined
        if (file === null) return json(res, 200, { files: await reads!.benchList(), own })
        if (!benchName(file)) return json(res, 400, { error: 'bad name' })
        const opened = await reads!.benchOpen(file)
        if (!opened) return json(res, 404, { error: 'not a bench file' })
        return json(res, 200, { files: await reads!.benchList(), own, ...opened, analysis: await reads!.benchAnalysis(opened.result) })
      }
      if (opts.cli && m('POST', /^\/api\/bench\/again$/)) {
        // The same bench once more, from its own JSON: the harnesses as recorded, the task, size, n and timeout. A new JSON, the old one stays.
        const { file, accept, n: asked } = await readBody(req)
        if (!benchName(file)) return json(res, 400, { error: 'bad name' })
        if (asked !== undefined && !isRuns(asked)) return json(res, 400, { errors: [RUNS_ERROR] })
        if (busy()) return json(res, 409, { error: busy() }) // before the consent question: nobody accepts while the slot is taken
        const opened = await store.benchOpen(file)
        if (!opened) return json(res, 404, { error: 'not a bench file' })
        const r = opened.result
        if (r.taskName === 'tasks') return json(res, 400, { error: 'a bench on your own tasks runs again from the CLI: bench --tasks <repo>' })
        // The file is somebody's text until checked: what the question shows and what argv carries are the same checked values.
        const task: unknown = r.taskName ?? 'slug', pos = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 1
        const errors = [...sizeErrors(task, r.size),
          ...pos(r.n) ? [] : ['n must be a positive integer'], ...pos(r.timeoutS) ? [] : ['timeoutS must be a positive integer'],
          // By place, never by the name in the file: that name is what has not been checked.
          ...r.harnesses.flatMap((h, i) => validateConfig(h?.config).map(e => `harness ${i + 1}: ${e}`))]
        if (errors.length) return json(res, 400, { errors })
        const n = asked ?? r.n
        const text = benchConsent({ task: task as string, size: r.size, n, timeoutS: r.timeoutS }, r.harnesses.map(h => ({ name: h.config.name, config: h.config })), true)
        if (accept !== sha256(text)) return json(res, 409, { consent: { text, hash: sha256(text) } })
        const dir = await mkdtemp(path.join(tmpdir(), 'lhb-again-'))
        const harnesses = await Promise.all(r.harnesses.map(async (h, i) => { const f = path.join(dir, `${i}.json`); await writeFile(f, JSON.stringify(h.config)); return f }))
        const cleanup = () => void rm(dir, { recursive: true, force: true })
        // `--x=value`: a value from the file that starts with `-` stays a value. The CLI checks every one of them.
        const { status, body } = await startBench([`--task=${task}`, ...r.size ? [`--size=${r.size}`] : [], `--n=${n}`, `--timeout=${r.timeoutS}`, ...harnesses], cleanup)
        if (status === 409) cleanup() // no child, so no exit to clean up on
        return json(res, status, body)
      }
      if (opts.cli && m('POST', /^\/api\/bench\/new$/)) {
        // The bench approves everything it runs: only fields checked here reach its argv, each as `--x=value`.
        const body = await readBody(req) as Record<string, unknown>
        if (busy()) return json(res, 409, { error: busy() }) // before the consent question: nobody accepts while the slot is taken
        const errors: string[] = []
        const names = Array.isArray(body.harnesses) ? [...new Set(body.harnesses)] : []
        if (names.length < 1 || names.length > BENCH_MAX_HARNESSES) errors.push('harnesses: pick 1 to 8')
        const { size, n } = body
        errors.push(...sizeErrors(body.task, size))
        if (!isRuns(n)) errors.push(RUNS_ERROR)
        const f = (body.backend ?? {}) as Record<string, unknown>
        const b = { kind: f.kind, baseUrl: f.baseUrl, model: f.model, temperature: 0, ...(f.apiKeyEnv !== undefined ? { apiKeyEnv: f.apiKeyEnv } : {}) }
        const backErrs = backendErrors(b)
        // An empty --model= would silently keep each harness file's own model.
        if (typeof b.model !== 'string' || !b.model) backErrs.push('backend.model is required')
        const backend = b as unknown as HarnessConfig['backend']
        const missing = backErrs.length ? undefined : keyMissing(backend)
        errors.push(...backErrs, ...missing ? [missing] : [])
        const files: string[] = [], picked: { name: string; config: HarnessConfig }[] = []
        for (const name of names) {
          if (typeof name !== 'string' || !safeName(name) || name.includes('..')) { errors.push('harnesses: a name is not a plain file name'); continue }
          const file = path.resolve(opts.harnessesDir, `${name}.json`)
          let cfg: { name?: unknown; backend?: { apiKeyEnv?: unknown } }
          try { cfg = JSON.parse(await readFile(file, 'utf8')) } catch { errors.push(`${name}: no readable harness file of that name`); continue }
          // loadHarness keeps a file's own apiKeyEnv unless --api-key-env overrides it: with no form key, the file's key would go to the form's URL.
          if (!backend.apiKeyEnv && cfg?.backend?.apiKeyEnv !== undefined) errors.push(`${name}: its backend.apiKeyEnv differs from the form's`)
          // The config the child will build from the file and the four flags below: checked here, so the question is about what runs.
          const config = { ...cfg, backend: { ...cfg?.backend, kind: b.kind, baseUrl: b.baseUrl, model: b.model, ...backend.apiKeyEnv ? { apiKeyEnv: backend.apiKeyEnv } : {} } } as unknown as HarnessConfig
          const bad = backErrs.length ? [] : validateConfig(cfg === null ? null : config)
          errors.push(...bad.map(e => `${name}: ${e}`))
          files.push(file)
          // The file the user ticked first; the name it gives itself beside it when that is another.
          if (!bad.length) picked.push({ name: config.name === name ? name : `${name} (${config.name})`, config })
        }
        if (errors.length) return json(res, 400, { errors })
        // A model and an address the user chose need no yes; what a harness file starts or hands over besides them does.
        if (picked.some(h => unaskedLines(h.config).length)) {
          const text = benchConsent({ task: body.task as string, size: size as number | undefined, n: n as number }, picked, false)
          if (body.accept !== sha256(text)) return json(res, 409, { consent: { text, hash: sha256(text) } })
        }
        const { status, body: out } = await startBench([`--task=${body.task}`, ...size !== undefined ? [`--size=${size}`] : [], `--n=${n}`,
          `--model=${backend.model}`, `--base-url=${backend.baseUrl}`, `--kind=${backend.kind}`, ...backend.apiKeyEnv ? [`--api-key-env=${backend.apiKeyEnv}`] : [], ...files])
        return json(res, status, out)
      }
      if (opts.cli && (mm = m('POST', /^\/api\/(bench|evolve)\/stop$/))) {
        // Only the child this server holds: no pid or name from the page. SIGINT = Ctrl-C, the finished runs stay in its JSON.
        if (runningKind() !== mm[1]) return json(res, 409, { error: `no ${mm[1]} started from this page is running` })
        if (mm[1] === 'bench') stopping = true // read only by a bench's startBench
        job!.child.kill('SIGINT')
        return json(res, 200, { ok: true })
      }
      if (opts.cli && m('POST', /^\/api\/evolve\/(start|check)$/)) {
        // A harness name and a repo, never a flag: argv is built here. Nothing runs before the repo's tasks are accepted (hash of what will run).
        // `check` is the same validation up to the run count and starts or saves nothing: the tab asks it before every Start.
        const check = url.pathname.endsWith('/check')
        const body = await readBody(req) as { harness?: unknown; repo?: unknown; accept?: unknown; mode?: unknown; maxUsd?: unknown }
        const bad = (...errors: string[]) => json(res, 400, { errors })
        if (!check && busy()) return json(res, 409, { error: busy() }) // before the consent question: nobody accepts while the slot is taken
        if (typeof body.harness !== 'string' || !safeName(body.harness) || body.harness.includes('..')) return bad('harness: not a plain file name')
        const file = path.resolve(opts.harnessesDir, `${body.harness}.json`)
        let config: HarnessConfig
        try { config = JSON.parse(await readFile(file, 'utf8')) } catch { return bad(`${body.harness}: no readable harness file of that name`) }
        const errs = validateConfig(config)
        if (errs.length) return bad(...errs)
        const missing = keyMissing(config.backend)
        if (missing) return bad(missing)
        const w = typeof body.repo === 'string' ? await validateWorkdir(body.repo) : 'repo is required'
        if (w) return bad(w)
        let t
        try { t = await loadRepoTasks(body.repo as string) } catch (e) { return bad((e as Error).message) }
        // Both are the page's to choose and argv's to carry: a mode from the table, a ceiling only where there is a price to count against.
        const mode = body.mode
        if (typeof mode !== 'string' || !Object.hasOwn(MODES, mode)) return bad(`mode: one of ${Object.keys(MODES).join(', ')}`)
        const priced = !!config.backend.pricePerMTok, usd = body.maxUsd
        if (!check) {
          if (usd !== undefined && !(typeof usd === 'number' && Number.isFinite(usd) && usd > 0)) return bad('maxUsd: a positive number')
          if (usd !== undefined && !priced) return bad('maxUsd: this harness has no backend.pricePerMTok to count against')
          if (usd === undefined && priced) return bad('maxUsd: this harness is priced; say the most it may spend')
        }
        const sets = splitSets(t.tasks), split = splitOf(sets, false, mode as keyof typeof MODES)
        if (typeof split === 'string') return bad(split)
        const lim = MODES[mode as keyof typeof MODES], runs = runCount(sets, lim.repeats, lim.rounds).all
        // The harness is a file: what it starts unasked and where its key goes are part of what the yes is given to.
        const ev = { proposer: config.backend.baseUrl, fields: ALLOWED, mode, runs, harness: [...unaskedLines(config), ...backendLines(config)] }
        const setSizes = { train: sets.train.length, gate: sets.gate.length, test: sets.test.length }
        const facts = { sets: setSizes, declarable: split.declarable, runs, priced, ...split.declarable ? { needed: neededFlips() } : { reference: referenceLabel(split) } }
        if (check) return json(res, 200, { mode, ...facts })
        if (!(await hasConsent(t, ev))) {
          if (body.accept !== consentHash(t, ev)) return json(res, 409, {
            consent: { text: consentText(t, ev), hash: consentHash(t, ev) }, ...facts, uncommitted: t.uncommitted })
          await saveConsent(t, ev)
        }
        if (busy()) return json(res, 409, { error: busy() })
        const child = opts.cli(['evolve', file, `--tasks=${t.repo}`, `--mode=${mode}`, ...usd !== undefined ? [`--max-usd=${usd}`] : []])
        const j = job = { kind: 'evolve' as const, child, harness: body.harness, err: '' }
        let out = ''
        let ended: typeof lastEvolve
        const done = () => { if (ended) { ended.err = j.err; ended.out = out } } // data after exit still lands in the result
        child.stderr?.on('data', (c: Buffer) => { j.err = (j.err + c).slice(-8000); done() })
        child.stdout?.on('data', (c: Buffer) => { out = (out + c).slice(-65536); done() })
        child.once('exit', (code, signal) => { ended = lastEvolve = { harness: j.harness!, code, signal, err: j.err, out } })
        // A spawn that fails emits 'error', never 'exit': free the slot and say why.
        child.once('error', e => { if (job === j) job = undefined; lastEvolve = { harness: j.harness!, code: null, signal: null, err: String(e), out: '' } })
        return json(res, 201, {})
      }
      if (proxies && m('GET', /^\/api\/proxies$/)) return json(res, 200, proxies.list())
      if (proxies && m('POST', /^\/api\/proxies$/)) {
        // Starting one runs the own files it names: only this page may, never a local client without Origin (curl, any process).
        if (req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'forbidden origin' })
        const { status, body } = await proxies.start(await readBody(req) ?? {})
        return json(res, status, body)
      }
      if (proxies && (mm = m('POST', /^\/api\/proxies\/([^/]+)\/stop$/))) {
        const { status, body } = await proxies.stop(mm[1])
        return json(res, status, body)
      }
      if (opts.cli && m('GET', /^\/api\/evolve$/)) {
        // No keys, no notes: the stderr of a child that gets the environment of serve, which redacts its own.
        const round = runningKind() === 'evolve' ? [...job!.err.matchAll(/^--- round (\d+)\/(\d+)$/gm)].pop() : undefined
        return json(res, 200, { ...runningKind() === 'bench' ? { bench: true } : {}, running: runningKind() === 'evolve' ? { harness: job!.harness, err: job!.err, ...round ? { round: [Number(round[1]), Number(round[2])] } : {} } : undefined, last: lastEvolve })
      }
      if (m('POST', /^\/api\/notes$/)) {
        // POST for all of it: the page lists and deletes through the one refusal(), a GET would answer any page that guesses the folder.
        const body = await readBody(req) as { repo?: unknown; delete?: unknown }
        const w = typeof body.repo === 'string' ? await validateWorkdir(body.repo) : 'repo is required'
        if (w) return json(res, 400, { errors: [w] })
        const del = body.delete
        if (del !== undefined && typeof del !== 'string') return json(res, 400, { errors: ['delete: an id or "all"'] })
        const file = notesPath(await notesKey(body.repo as string))
        const removed = del === undefined ? undefined : await removeNotes(file, del === 'all' ? 'all' : [del])
        return json(res, 200, { notes: await readNotes(file), ...removed === undefined ? {} : { removed } })
      }
      if (m('POST', /^\/api\/demo$/)) {
        const dir = await realpath(await TASKS.slug.prepare())
        demoDirs.add(dir)
        return json(res, 201, { workdir: dir })
      }
      if (m('POST', /^\/api\/demo\/check$/)) {
        const body = await readBody(req) as { workdir?: unknown; config?: unknown }
        const errs = validateConfig(body.config)
        if (errs.length) return json(res, 400, { errors: errs })
        const dir = typeof body.workdir === 'string' ? await realpath(body.workdir).catch(() => '') : ''
        if (!demoDirs.has(dir)) return json(res, 404, { error: 'not a demo project this server created' })
        // The model's code runs here: the environment the harness names, never serve's own (keys live there).
        const ok = await checkSlug(dir, childEnv((body.config as HarnessConfig).tools.bashEnv))
        return json(res, 200, { verdict: ok ? 'PASS' : 'FAIL' })
      }
      if (m('POST', /^\/api\/runs$/)) {
        const body = await readBody(req) as Partial<RunParams>
        const errs = validateConfig(body.config)
        const missing = errs.length ? undefined : keyMissing((body.config as HarnessConfig).backend)
        if (missing) errs.push(missing)
        if (typeof body.task !== 'string' || !body.task.trim()) errs.push('task is required')
        if (typeof body.workdir !== 'string') errs.push('workdir is required')
        else { const w = await validateWorkdir(body.workdir); if (w) errs.push(w) }
        if (errs.length) return json(res, 400, { errors: errs })
        const params = body as RunParams
        try {
          const runId = await store.start(params, backendFactory(params.config.backend))
          return json(res, 201, { runId })
        } catch (e) {
          if (e instanceof WorkdirBusyError) return json(res, 409, { error: e.message })
          throw e
        }
      }
      if ((mm = m('GET', /^\/api\/runs\/([^/]+)\/events$/))) {
        const id = mm[1]
        if (example && !safeName(id)) return json(res, 404, { error: 'not found' })
        const rawLastId = Number(req.headers['last-event-id'])
        let sent = Number.isInteger(rawLastId) ? rawLastId : -1
        let ended = false
        const endOnce = () => { if (!ended) { ended = true; res.end() } }
        const emit = (e: HarnessEvent) => {
          if (e.seq <= sent) return
          sent = e.seq
          res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`)
          if (e.type === 'done') endOnce()
        }
        // Subscribe to live events BEFORE reading the on-disk snapshot: any event notified to a
        // listener has already been appended to the file (append happens first, then notify), so
        // subscribing first guarantees the snapshot below can't miss anything. Events are buffered
        // (not emitted) until the snapshot has been fully replayed, so replay order stays intact;
        // duplicates between the snapshot and the buffer are harmless since emit() dedupes on `sent`.
        const buffered: HarnessEvent[] = []
        let replaying = true
        const unsub = reads!.subscribe(id, e => {
          // Deltas are live-only: no id (Last-Event-ID stays on real events), dropped while replaying (headers not sent yet).
          if (e.type === 'delta') { if (!replaying && !ended) res.write(`event: delta\ndata: ${JSON.stringify(e)}\n\n`) }
          else if (replaying) buffered.push(e); else emit(e)
        })
        req.on('close', unsub) // before the first await: a client that drops mid-read must not leave a listener behind
        let past: HarnessEvent[]
        try { past = await reads!.read(id) } catch { return json(res, 404, { error: 'not found' }) }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        for (const e of past) emit(e)
        for (const e of buffered) emit(e)
        replaying = false
        if (example) endOnce() // a shipped trace already ends with done: never ensureDone, nothing is written there
        else if (!store.isActive(id) && !ended) {
          const synthetic = await store.ensureDone(id)
          if (synthetic) emit(synthetic)
          else endOnce()
        }
        return
      }
      if ((mm = m('POST', /^\/api\/runs\/([^/]+)\/approve$/))) {
        const { callId, ok } = await readBody(req)
        return store.approve(mm[1], String(callId), ok === true) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'no pending approval' })
      }
      if ((mm = m('POST', /^\/api\/runs\/([^/]+)\/abort$/))) return store.abort(mm[1]) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not active' })

      if (m('POST', /^\/api\/preview$/)) {
        // The first request a run of this config would send. Nothing is started, asked or read on the way: no backend,
        // no child, no key, no environment. The body is not logged.
        const { config, task, info } = (await readBody(req)) ?? {}
        const errors = [...validateConfig(config), ...(typeof task === 'string' ? [] : ['task must be a string']), ...infoErrors(info)]
        if (errors.length) return json(res, 400, { errors })
        return json(res, 200, previewRequest(config, task, info))
      }

      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' })
      if (opts.staticDir) {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
        const file = path.join(opts.staticDir, path.normalize(rel))
        if (!file.startsWith(path.join(opts.staticDir, path.sep))) return json(res, 403, { error: 'forbidden' })
        // no other site may frame the page: a click there would land on Run or Start here
        res.setHeader('x-frame-options', 'DENY'); res.setHeader('content-security-policy', "frame-ancestors 'none'")
        try { const data = await readFile(file); res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }); return res.end(data) }
        catch { const index = await readFile(path.join(opts.staticDir, 'index.html')); res.writeHead(200, { 'content-type': 'text/html' }); return res.end(index) }
      }
      json(res, 404, { error: 'not found' })
    } catch (e) {
      if (res.headersSent) { res.end(); return }
      if (e instanceof SyntaxError) return json(res, 400, { error: 'invalid JSON body' })
      json(res, 500, { error: (e as Error).message })
    }
  })

  await new Promise<void>(r => server.listen(opts.port, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { port, close: () => new Promise<void>(r => { job?.child.kill(); proxies?.close(); server.close(() => r()); server.closeAllConnections() }) }
}
