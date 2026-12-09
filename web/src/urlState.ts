// web/src/urlState.ts — the tab, the open run and the open bench (with its base rows), kept in the page's query so a reload or a link comes back
// to them. The query is untrusted: an id read from it is only a shape, used once the server's own list has it.

export type UrlState = { tab?: 'workbench' | 'bench' | 'evolve' | 'proxy'; run?: string; bench?: string; trace?: string; base?: string }
type Patch = Partial<Record<keyof UrlState, string | undefined>> & { film?: '1' | undefined }

const TABS = ['workbench', 'bench', 'evolve', 'proxy'] as const
const ID = /^[\w.-]{1,64}$/, BENCH = /^[\w.-]{1,64}\.json$/, BASE = /^\d{1,2}(-\d{1,2}){0,7}$/

/** What `search` asks for, each value well-formed; anything else is left out. */
export function readUrlState(search: string): UrlState {
  const q = new URLSearchParams(search), out: UrlState = {}, tab = TABS.find(t => t === q.get('tab'))
  if (tab) out.tab = tab
  for (const [k, re] of [['run', ID], ['trace', ID], ['bench', BENCH], ['base', BASE]] as const) {
    const v = q.get(k)
    if (v !== null && re.test(v) && !v.includes('..')) out[k] = v
  }
  return out
}

/** `search` with `patch` applied: a value is set, undefined deletes the key, every other key stays. No leading '?'. */
export function writeUrlState(patch: Patch, search: string): string {
  const q = new URLSearchParams(search)
  for (const [k, v] of Object.entries(patch)) v === undefined ? q.delete(k) : q.set(k, v)
  return q.toString()
}

/** Applies `patch` to the address bar without a history entry; nothing where there is no browser (the tests' renderer). */
export const patchUrl = (patch: Patch) => globalThis.history?.replaceState(null, '', '?' + writeUrlState(patch, globalThis.location?.search ?? ''))
