<script setup lang="ts">
// The first request a run of the form would send, and what it changes against the harness as loaded or saved.
// The server computes both (the same code a run uses); nothing is started and no key is read for it.
import { ref, computed, watch } from 'vue'
import { api, type HarnessConfig, type ServerInfo } from './api'
import type { Preview } from '../../src/core/run'
import { asksInfo } from '../../src/core/config'
import { showable, showableText } from '../../src/core/events'
import { requestDiff, isNoChange, stable } from '../../src/core/diff'
import { t, tn } from './i18n'
import { film, filmDeep, shown } from './film'
import { MAX_SOURCE_CHARS } from './reqDiffs'
import { outbound } from './advanced'
import ReqDiff from './ReqDiff.vue'

const props = defineProps<{ config: HarnessConfig; base: HarnessConfig; task: string; info?: ServerInfo; mcpError: string; quiet?: boolean }>()
type Answer = Preview | { error: string }
const now = ref<Answer>(), was = ref<Answer>()
/** Why nothing is asked: the form holds something a request cannot be made of. */
const idle = computed(() => props.mcpError ? t('preview.badJson') : !props.config.backend.model ? t('app.pickModel') : '')
/** The harness as loaded or saved, on the form's backend: loading a harness keeps the page's model too. */
const baseSent = computed(() => {
  const { apiKeyEnv: _, ...rest } = props.base.backend, b = props.config.backend
  return { ...props.base, backend: { ...rest, kind: b.kind, baseUrl: b.baseUrl, model: b.model, ...(b.apiKeyEnv ? { apiKeyEnv: b.apiKeyEnv } : {}) } }
})
let asks = 0
async function ask() {
  const my = ++asks
  if (idle.value) { now.value = was.value = undefined; return }
  const info = props.info && { takes: props.info.takes, maxOutput: props.info.maxOutput }
  const one = (c: HarnessConfig): Promise<Answer> => api.preview(outbound(c), props.task, info).catch(e => ({ error: (e as Error).message }))
  const [a, b] = await Promise.all([one(props.config), one(baseSent.value)])
  // an answer to a form that has changed since is not this form's request
  if (my === asks) { now.value = a; was.value = b }
}
watch(() => [props.config, props.base, props.task, props.info, props.mcpError], ask, { deep: true, immediate: true })

const names = computed(() => ({ models: [props.config.backend.model, props.base.backend.model], urls: [props.config.backend.baseUrl, props.base.backend.baseUrl] }))
/** Text that came from a harness file, as the block shows it: film names replaced, then nothing invisible left in it. */
const fromFile = (s: string) => showableText(shown(s, names.value))
const strings = (x: unknown): unknown => typeof x === 'string' ? showableText(x) : Array.isArray(x) ? x.map(strings)
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [showableText(k), strings(v)])) : x
const safe = (payload: unknown) => strings(film.value ? filmDeep(payload, names.value) : payload)

const unknown = computed(() => asksInfo(props.config.backend) && !props.info)
/** The page's own lines. They stand above everything that holds text from the file, each in its own element. */
const own = computed(() => {
  if (idle.value) return props.quiet && !props.mcpError ? [] : [idle.value]
  const c = props.config, n = now.value, out = [t('preview.firstOnly')]
  for (const name of Object.keys(c.mcpServers ?? {})) out.push(t(c.toolCalls.mode === 'prompted' ? 'preview.laterMcpPrompted' : 'preview.laterMcp', { name: showable(shown(name, names.value)) }))
  if (c.hooks?.userPrompt) out.push(t('preview.laterHook'))
  if (c.notes?.enabled) out.push(t('preview.laterNotes'))
  if (unknown.value) out.push(t('preview.unknownInfo'))
  if (!n) return out
  // Without the server's word a refusal is not known either: the line above says so.
  if ('refuse' in n && !unknown.value) out.push(t(`refuse.${n.refuse}`, { model: showable(shown(c.backend.model, names.value)), from: props.info?.takesFrom ? ` (${showable(props.info.takesFrom)})` : '' }))
  if ('tooLarge' in n) out.push(t('preview.tooLarge', { n: n.tooLarge }))
  if ('payload' in n) {
    const p = n.payload as { tools?: unknown[]; messages?: unknown[]; system?: unknown }
    out.unshift(`${tn('count.tools', p.tools?.length ?? 0)} · ${tn('count.messages', (p.messages?.length ?? 0) + (p.system ? 1 : 0))}`)
    if (!was.value || !('payload' in was.value)) out.push(t('preview.noBase'))
    else if (stable(n.payload) === stable(was.value.payload)) out.push(t('preview.noChange'))
    else if (!diff.value) out.push(t('preview.orderOnly'))
    if (whole.value.length > MAX_SOURCE_CHARS) out.push(t('preview.cut', { n: whole.value.length - MAX_SOURCE_CHARS }))
  }
  return out
})
/** Only a diff that has something in it: "no change" is the page's line to say, and it says it above. */
const diff = computed(() => {
  const n = now.value, w = was.value
  const d = n && w && 'payload' in n && 'payload' in w ? requestDiff(safe(w.payload), safe(n.payload)) : undefined
  return d && !isNoChange(d) ? d : undefined
})
const whole = computed(() => now.value && 'payload' in now.value ? JSON.stringify(safe(now.value.payload), null, 2) : '')
/** Why a call was refused: the form's, or else the base's (the loaded harness may not fit the form's backend). Its text names keys of the file. */
const failed = computed(() => { const e = [now.value, was.value].find(a => a && 'error' in a) as { error: string } | undefined; return e ? fromFile(e.error) : '' })
</script>
<template>
  <div class="preview">
    <h2 class="head">Request preview</h2>
    <div class="preview-own"><div v-for="(l, i) in own" :key="i" class="hint">{{ l }}</div></div>
    <div v-if="!idle" class="preview-file">
      <div v-if="failed" class="err">{{ failed }}</div>
      <ReqDiff v-if="diff" :diff="diff" :title="t('preview.title')" :hint="t('preview.hint')" />
      <details v-if="whole"><summary>JSON</summary><pre>{{ whole.slice(0, MAX_SOURCE_CHARS) }}</pre></details>
    </div>
  </div>
</template>
