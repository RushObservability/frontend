<script setup lang="ts">
import { computed } from 'vue'
import type { TenantRetention } from '../../types'

const props = defineProps<{ run?: TenantRetention['last_run']; ruleCount?: number }>()
defineEmits<{ inspect: [] }>()
const status = computed(() => {
  if (!props.run) return 'No cleanup result available'
  if (!props.run.success) return 'Failed'
  return props.run.dry_run ? 'Dry run' : 'Succeeded'
})
const tone = computed(() => ({ failed: props.run && !props.run.success, success: props.run?.success && !props.run.dry_run }))
const timestamp = computed(() => new Date((props.run?.finished_at ?? 0) * 1000))
const description = computed(() => {
  const run = props.run
  if (!run) return ''
  if (run.dry_run) return 'No data deleted'
  if (run.events_deleted == null) return 'Deletion count unavailable'
  const count = run.events_deleted
  return `${count ? '≈' : ''}${count.toLocaleString()} ${count === 1 ? 'event' : 'events'} deleted`
})
</script>

<template>
  <button
    v-if="ruleCount"
    type="button"
    class="cell-tag rule-badge"
    :class="tone"
    aria-haspopup="dialog"
    :aria-description="`Last cleanup · ${status}. View rules and cleanup details.`"
    :title="`Last cleanup · ${status}. View details`"
    @click="$emit('inspect')"
  >{{ ruleCount }} {{ ruleCount === 1 ? 'rule' : 'rules' }}</button>
  <div v-else-if="run" class="last-cleanup">
    <div>
      <span>Last cleanup</span>
      <strong :class="tone">{{ status }}</strong>
      <time :datetime="timestamp.toISOString()" :title="timestamp.toLocaleString()">
        {{ timestamp.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', year: 'numeric', timeZoneName: 'short' }) }}
      </time>
    </div>
    <span :title="run.dry_run ? undefined : 'Estimated from rows matching completed deletes. Excludes automatic table expiry, rollups and replay chunks.'">{{ description }}</span>
  </div>
  <div v-else class="last-cleanup">No cleanup result available for this tenant.</div>
</template>

<style scoped>
.last-cleanup { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; align-items: center; padding: 12px var(--sp-5); background: var(--bg-raised); color: var(--text-secondary); font-size: 11px; line-height: 1.5; font-variant-numeric: tabular-nums; }
.last-cleanup > div { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; }
.rule-badge { min-height: 24px; cursor: pointer; background: transparent; color: var(--text-secondary); border: 1px solid var(--border-default); }
.rule-badge.success { border-color: var(--ok); }
.rule-badge.failed { border-color: var(--error); }
.rule-badge:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
.rule-badge:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
strong { font-weight: 600; }
strong.failed { color: var(--error); }
strong.success { color: var(--ok); }
</style>
