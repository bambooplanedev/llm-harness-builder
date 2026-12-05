import type { HarnessConfig } from './api'
import { KEY_ENV, MCP_SERVER_KEYS, HOOK_KEYS } from '../../src/core/config'
import { NEW_HARNESS } from './advanced'

/** What a reload gives back: the form, the harness it is compared with, the harness it came from, and the composer.
 *  Kept in sessionStorage, so it lasts as long as the tab. `stripped`: the form lost a secret on its way into the draft, so
 *  a restored form is not the file it came from; `loadedFile` is then '', and Save as asks. Absent in a stored draft: false. */
export type Draft = { v: 1; config: HarnessConfig; base: HarnessConfig; loaded: string; loadedFile: string; workdir: string; task: string; stripped: boolean }
export const DRAFT_KEY = 'lhb.draft'
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown) => Array.isArray(v) && v.every(s => typeof s === 'string')
/** The sections the form cannot draw without. Not `context`: absent, both its limits are off. */
const REQUIRED = ['backend', 'tools', 'toolCalls', 'loop'] as const

/** A copy holding no secret the validator refuses: a key pasted in place of its variable's name, an MCP server's or the
 *  hook's other keys (`env`, `headers`), the user and password of a URL, and any own `__proto__` key, which a spread keeps. */
function clean(c: HarnessConfig): HarnessConfig {
  const o = JSON.parse(JSON.stringify(c), (k, v) => k === '__proto__' ? undefined : v)
  const only = (x: unknown, keys: string[]) => { if (isObj(x)) for (const k of Object.keys(x)) if (!keys.includes(k)) delete x[k] }
  const b = o.backend
  if (isObj(b)) {
    if (!(typeof b.apiKeyEnv === 'string' && KEY_ENV.test(b.apiKeyEnv))) delete b.apiKeyEnv
    let u: URL | undefined
    try { u = new URL(String(b.baseUrl)) } catch { /* not a URL */ }
    if (u && /^https?:$/.test(u.protocol)) {
      if (u.username || u.password) { u.username = ''; u.password = ''; b.baseUrl = u.href }
    } else if (typeof b.baseUrl === 'string') b.baseUrl = b.baseUrl.replace(/^([a-z][\w+.-]*:\/\/)?[^/?#@]*@/i, '$1') // `userinfo@` before any path
  }
  if (isObj(o.mcpServers)) for (const [k, s] of Object.entries(o.mcpServers)) { if (isObj(s)) only(s, MCP_SERVER_KEYS); else delete o.mcpServers[k] }
  if (isObj(o.hooks)) { if (isObj(o.hooks.userPrompt)) only(o.hooks.userPrompt, HOOK_KEYS); else delete o.hooks.userPrompt }
  return o
}
/** Whether `clean` took anything out of `c`: what a reload of the form would lose. */
const lost = (c: HarnessConfig, cleaned: HarnessConfig) => JSON.stringify(cleaned) !== JSON.stringify(c)

/** Each leaf of `def` that holds a string, number or boolean is of that type in `o`, or absent. A number box the
 *  user emptied holds ''. */
const leavesOk = (o: Obj, def: object) => Object.entries(def).every(([k, d]) =>
  !Object.hasOwn(o, k) || typeof d === 'object' || typeof o[k] === typeof d || (typeof d === 'number' && o[k] === ''))

/** A config the form can draw, with any missing required section filled from a new harness; otherwise undefined.
 *  Not validateConfig: a form mid-edit may be invalid, and dropping it would lose the very work a draft keeps.
 *  A section that is present stays as it is: filling it would add back a limit or a format the form left out on purpose. */
function shaped(c: unknown): HarnessConfig | undefined {
  if (!isObj(c) || typeof c.name !== 'string' || typeof c.systemPrompt !== 'string' || !leavesOk(c, NEW_HARNESS)) return
  for (const [k, d] of Object.entries(NEW_HARNESS)) if (isObj(d) && Object.hasOwn(c, k) && !(isObj(c[k]) && leavesOk(c[k], d))) return
  const out: Obj = { ...c }
  for (const k of REQUIRED) if (!Object.hasOwn(c, k)) out[k] = structuredClone(NEW_HARNESS[k])
  const t = out.tools as Obj
  if (!strings(t.enabled) || (t.bashEnv !== undefined && !strings(t.bashEnv))) return
  for (const k of ['mcpServers', 'hooks']) if (c[k] !== undefined && !isObj(c[k])) return
  return out as HarnessConfig
}

/** The draft in `raw`, or null for anything this page could not show as it was. */
function parse(raw: string): Draft | null {
  let d: unknown
  try { d = JSON.parse(raw) } catch { return null }
  if (!isObj(d) || d.v !== 1 || typeof d.workdir !== 'string' || typeof d.task !== 'string' || typeof d.loadedFile !== 'string'
    || !(d.stripped === undefined || typeof d.stripped === 'boolean')) return null
  // RegExp.test would take the number 5 as "5": the type is checked first.
  if (!(d.loaded === '' || (typeof d.loaded === 'string' && /^[\w.-]{1,64}$/.test(d.loaded) && !d.loaded.includes('..')))) return null
  const config = shaped(d.config), base = shaped(d.base)
  if (!config || !base) return null
  const kept = clean(config), stripped = d.stripped === true || lost(config, kept)
  return { v: 1, config: kept, base: clean(base), loaded: d.loaded, loadedFile: stripped ? '' : d.loadedFile, workdir: d.workdir, task: d.task, stripped }
}

/** The tab's draft. One that is not of this page's shape is removed, so the next reload does not meet it again; one
 *  that held something `clean` took out is written back cleaned at once, so the storage keeps no secret either. */
export function readDraft(s?: Store): Draft | null {
  let raw: string | null
  try { raw = (s ?? globalThis.sessionStorage).getItem(DRAFT_KEY) } catch { return null }
  if (raw === null) return null
  const d = parse(raw)
  if (!d) clearDraft(s)
  else if (JSON.stringify(d) !== raw) writeDraft(d, s) // a write that fails removes the item
  return d
}

export function writeDraft(d: Draft, s?: Store): void {
  try {
    const config = clean(d.config), stripped = !!d.stripped || lost(d.config, config) // once lost, lost until App says otherwise
    ;(s ?? globalThis.sessionStorage).setItem(DRAFT_KEY, JSON.stringify({ ...d, config, base: clean(d.base), ...stripped ? { loadedFile: '' } : {}, stripped }))
  }
  catch { clearDraft(s) } // full or refused: an older draft must not come back in place of this one
}

export function clearDraft(s?: Store): void {
  try { (s ?? globalThis.sessionStorage).removeItem(DRAFT_KEY) } catch { /* nothing could be kept, so nothing is left */ }
}
