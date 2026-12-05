<script setup lang="ts">
import { computed } from 'vue'
import type { HarnessEvent } from './api'
import { t, tn } from './i18n'
const props = defineProps<{ events: HarnessEvent[]; numCtx?: number }>()
const stats = computed(() => [...props.events].reverse().find(e => e.type === 'context_stats') as Extract<HarnessEvent, { type: 'context_stats' }> | undefined)
const ceiling = computed(() => props.numCtx ?? stats.value?.budgetTokens ?? 0)
const used = computed(() => stats.value?.exactTokens ?? stats.value?.estimatedTokens ?? 0)
const pct = computed(() => ceiling.value ? Math.min(100, used.value / ceiling.value * 100) : 0)
const over = computed(() => ceiling.value > 0 && used.value > ceiling.value)
const near = computed(() => ceiling.value > 0 && !over.value && used.value >= ceiling.value * 0.9)
</script>
<template>
  <div v-if="stats">
    <div :class="['bar', { near, over }]"><div :style="{ width: pct + '%' }"></div></div>
    <small>
      <template v-if="stats.exactTokens !== undefined">{{ t('ctx.exact', { n: stats.exactTokens, est: stats.estimatedTokens }) }}</template>
      <template v-else>{{ t('ctx.history', { n: stats.estimatedTokens }) }}</template>
      <span v-if="stats.usage"> · {{ t('ctx.last', { in: stats.usage.promptTokens, out: stats.usage.completionTokens }) }}</span>
      <span v-if="stats.budgetTokens"> · {{ t('ctx.budget', { n: stats.budgetTokens }) }}</span>
      <span v-if="numCtx"> · num_ctx {{ numCtx }}</span>
      <span v-if="over" class="err"> · {{ t('ctx.over', { n: used - ceiling }) }}</span>
      <span v-if="stats.droppedChars" class="warn"> · {{ tn('ctx.dropped', stats.droppedChars) }}</span>
      <span v-if="numCtx && stats.budgetTokens && stats.budgetTokens > numCtx" class="warn"> · {{ t('ctx.exceeds') }}</span>
    </small>
  </div>
</template>
