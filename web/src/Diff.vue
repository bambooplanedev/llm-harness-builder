<script setup lang="ts">
import { computed, ref } from 'vue'
import { configDiff, lineDiff, skeleton, text, turnsOf, type DiffSide } from '../../src/core/diff'
import { mmss } from '../../src/core/bench'
import { FIELD_LABEL } from '../../src/core/evolve-labels'
import Trace from './Trace.vue'
import { t, tn, T } from './i18n'
import { namesIn, shown } from './film'

const props = defineProps<{ a: DiffSide; b: DiffSide }>()
defineEmits<{ close: [] }>()

const rows = computed(() => configDiff(props.a.config, props.b.config))
/** Film mode hides both sides' models and servers, and every model their traces name. */
const names = computed(() => {
  const ev = [namesIn(props.a.events), namesIn(props.b.events)], be = [props.a.config.backend, props.b.config.backend]
  return { models: [...be.map(b => b.model), ...ev.flatMap(n => n.models)], urls: be.map(b => b.baseUrl) }
})
/** Leaves are JSON text, so a multi-line string shows up as a literal \n escape inside it. */
const lines = (r: { a: string; b: string }) => r.a.includes('\\n') || r.b.includes('\\n')
const onlyIn = (r: { a: string; b: string }) => lineDiff(text(r.a), text(r.b))
const sides = computed(() => [{ tag: 'A', s: props.a }, { tag: 'B', s: props.b }])
/** Evolve's label says what an edit may do to the prompt; here both sides are whole prompts. */
const DIFF_LABEL: Record<string, string> = { ...FIELD_LABEL, systemPrompt: 'system prompt' }
/** A path's label, '' for none. The path is a key of the bench JSON's config: only an own key of the labels counts, never `constructor`. */
const label = (path: string) => Object.hasOwn(DIFF_LABEL, path) ? DIFF_LABEL[path] : ''
/** A scalar leaf as shown: a key missing on one side is the default, not the word undefined. */
const value = (v: string) => v === 'undefined' ? t('diff.unset') : shown(v, names.value)

const sa = computed(() => skeleton(props.a.events))
const sb = computed(() => skeleton(props.b.events))
const rowsN = computed(() => Math.max(sa.value.length, sb.value.length))
/** First turn whose shape differs; -1 when the two ran the same path all the way. */
const diverged = computed(() => {
  for (let i = 0; i < rowsN.value; i++) if (sa.value[i]?.sig !== sb.value[i]?.sig) return i
  return -1
})
const open = ref(-1)
/** Once one side has ended, the other side's remaining turns fold into one row until it is opened. */
const tailFrom = computed(() => Math.min(sa.value.length, sb.value.length))
const tail = computed(() => tailFrom.value > 0 && tailFrom.value < rowsN.value)
const tailOpen = ref(false)
const tailText = computed(() => {
  const aEnded = sa.value.length === tailFrom.value
  return t('diff.tail', { side: aEnded ? 'A' : 'B', n: tailFrom.value, other: aEnded ? 'B' : 'A', total: rowsN.value })
})
const groups = computed(() => [turnsOf(props.a.events), turnsOf(props.b.events)])
/** The path is drawn from events, not the bench JSON: without both sides' events it would either
 *  mark a fake divergence at turn 0 (side B still streaming, or its trace file gone for good) or
 *  claim "same path" against no data at all. */
const hasEvents = computed(() => props.a.events.length > 0 && props.b.events.length > 0)
</script>

<template>
  <div class="diff" tabindex="-1" role="region" aria-label="Comparison">
    <div class="sides">
      <span></span>
      <div v-for="x in sides" :key="x.tag">
        <div class="who"><span :class="['chip', 'solid', x.s.run.verdict === 'PASS' ? 'ok' : 'err']">{{ x.s.run.verdict }}</span><b>{{ x.tag }} · {{ shown(x.s.name, names) }} #{{ x.s.run.round }}</b></div>
        <div class="muted mono">{{ x.s.run.reason }} · {{ tn('count.turns', x.s.run.turns) }} · {{ tn('count.calls', x.s.run.toolCalls) }} · {{ mmss(x.s.run.ms) }}</div>
      </div>
      <button @click="$emit('close')" :title="t('diff.closeTitle')" aria-label="Close comparison">×</button>
    </div>

    <template v-if="hasEvents">
      <div class="path table-wrap">
        <div v-if="diverged === -1" class="split-label same">{{ t('diff.samePath') }}</div>
        <template v-for="(_, i) in rowsN" :key="i">
          <div v-if="i === diverged" class="split-label"><T k="diff.split"><template #at><b>{{ t('diff.splitAt', { n: i + 1 }) }}</b></template></T></div>
          <button v-if="tail && i === tailFrom" class="turnrow tail" :aria-expanded="tailOpen" @click="tailOpen = !tailOpen"><span>{{ tailText }}</span></button>
          <template v-if="!tail || i < tailFrom || tailOpen">
            <button class="turnrow" :class="{ same: diverged === -1 || i < diverged, split: i === diverged, on: open === i }" :aria-expanded="open === i" @click="open = open === i ? -1 : i">
              <span class="tn">t{{ i + 1 }}</span>
              <span v-for="(side, k) in [sa[i], sb[i]]" :key="k" class="cell">
                <template v-if="side">
                  <span v-for="(c, j) in side.chips" :key="j" :class="['chip', { err: c.bad }]" :title="c.truncated ? t('diff.truncated') : undefined"><template v-if="c.bad"><span aria-hidden="true">✗ </span><span class="sr-only">failed </span></template>{{ c.label }}{{ c.detail ? ` ${shown(c.detail, names)}` : '' }}{{ c.truncated ? ' ↯' : '' }}</span>
                  <small class="muted">{{ mmss(side.ms) }} · {{ side.tokens }} tok ctx</small>
                </template>
                <span v-else class="muted">{{ t('diff.ended') }}</span>
              </span>
            </button>
            <div v-if="open === i" class="pair">
              <div><Trace v-if="groups[0][i]" :events="groups[0][i]" :approvable="false" :bars="false" :names="names" /></div>
              <div><Trace v-if="groups[1][i]" :events="groups[1][i]" :approvable="false" :bars="false" :names="names" /></div>
            </div>
          </template>
        </template>
      </div>
    </template>
    <div v-else class="hint">{{ t('diff.noEvents') }}</div>

    <details v-if="rows.length" class="cfg-fold" :open="rows.length <= 3">
      <summary class="muted mono">{{ tn('diff.knobs', rows.length) }}</summary>
      <div class="table-wrap">
      <table class="cfg">
        <tr v-for="r in rows" :key="r.path">
          <td>
            <template v-if="label(r.path)">{{ label(r.path) }}<br><small class="muted"><code>{{ r.path }}</code></small></template>
            <code v-else>{{ r.path }}</code>
          </td>
          <template v-if="lines(r)">
            <td colspan="2">
              <div v-for="l in onlyIn(r).onlyA" :key="'a' + l" class="onlyA">− {{ shown(l, names) }}</div>
              <div v-for="l in onlyIn(r).onlyB" :key="'b' + l" class="onlyB">+ {{ shown(l, names) }}</div>
              <details><summary>full text</summary>
                <pre>{{ shown(text(r.a), names) }}</pre>
                <pre>{{ shown(text(r.b), names) }}</pre>
              </details>
            </td>
          </template>
          <template v-else>
            <td class="onlyA"><span class="chip">A</span> {{ value(r.a) }}</td>
            <td class="onlyB"><span class="chip">B</span> {{ value(r.b) }}</td>
          </template>
        </tr>
      </table>
      </div>
    </details>
    <div v-else class="muted mono summary">{{ tn('diff.knobs', 0) }} {{ t('diff.same') }}</div>
  </div>
</template>
