<script setup lang="ts">
import { computed } from 'vue'
import { statusTone } from '../lib/gitOps'

const props = defineProps<{ status: string; tone?: string }>()
const color = computed(() => props.tone ?? statusTone(props.status))
</script>

<template>
  <span class="git-status" :data-tone="color">
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      <path v-if="status === 'Suspended'" d="M6.4 6v4m3.2-4v4" />
      <path v-else-if="status === 'Reconciling' || status === 'Progressing'" d="M8 4.5V8l2 1.5"/>
      <path v-else-if="color === 'ok'" d="m5 8 2 2 4-4" />
      <path v-else-if="color === 'neutral'" d="M6 8h4" />
      <path v-else d="M8 5v3.5m0 2.5h.01" />
    </svg>
    {{ status === 'OutOfSync' ? 'Out of sync' : status || 'Unknown' }}
  </span>
</template>

<style scoped>
.git-status {
  --tone: var(--text-secondary);
  display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px;
  font-size: 12px; font-weight: 650; line-height: 17px; white-space: nowrap; border-radius: 4px;
  color: color-mix(in srgb, var(--tone) 75%, var(--text-primary));
  background: color-mix(in srgb, var(--tone) 10%, transparent);
}
[data-tone="warning"] { --tone: var(--warning); color: color-mix(in srgb, var(--warning) 55%, var(--text-primary)); }
[data-tone="ok"] { --tone: var(--ok); }
[data-tone="error"] { --tone: var(--error); }
svg { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.55; }
</style>
