<script setup lang="ts">
import { useAuth } from '../composables/useAuth'
import { useExploreDefault } from '../composables/useExploreDefault'

const { isGuest } = useAuth()
const { apmEnabled, rumEnabled } = useExploreDefault()

defineProps<{
  viewMode: 'spans' | 'logs' | 'rum'
  live: boolean
  shareCopied: boolean
  shareDisabled?: boolean
}>()

const emit = defineEmits<{
  setMode: [mode: 'spans' | 'logs' | 'rum']
  toggleLive: []
  export: []
  share: []
  showShortcuts: []
}>()
</script>

<template>
  <div class="explore-toolbar">
    <div class="explore-toolbar-mode">
      <div v-if="apmEnabled || rumEnabled" class="explore-mode-toggle" role="group" aria-label="Signal type">
        <button v-if="apmEnabled" type="button" :class="{ active: viewMode === 'spans' }" :aria-pressed="viewMode === 'spans'" @click="emit('setMode', 'spans')">APM</button>
        <button type="button" :class="{ active: viewMode === 'logs' }" :aria-pressed="viewMode === 'logs'" @click="emit('setMode', 'logs')">Logs</button>
        <button v-if="rumEnabled" type="button" :class="{ active: viewMode === 'rum' }" :aria-pressed="viewMode === 'rum'" @click="emit('setMode', 'rum')">RUM</button>
      </div>
      <slot name="view" />
    </div>
    <div class="explore-toolbar-actions">
      <slot name="time" />
      <button v-if="viewMode !== 'rum'" type="button" class="explore-live-button" :class="{ active: live }" :aria-pressed="live" @click="emit('toggleLive')">
        <span aria-hidden="true"></span> Live
      </button>
      <div class="explore-icons" role="group" aria-label="Query actions">
        <button v-if="viewMode !== 'rum' && !isGuest" type="button" class="query-action" aria-label="Export" title="Export" @click="emit('export')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M12 3v12m-5-5 5 5 5-5"/></svg>
        </button>
        <slot v-if="!isGuest" name="saved" />
        <button type="button" class="query-action" :class="{ copied: shareCopied && !shareDisabled }" :disabled="shareDisabled"
          aria-label="Share" :title="shareDisabled ? 'Queries containing credentials cannot be shared' : shareCopied ? 'Link copied' : 'Copy shareable link'"
          @click="emit('share')">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="shareCopied && !shareDisabled" d="m5 12 4 4L19 6"/>
            <template v-else>
              <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
              <path d="m8.6 10.5 6.8-4m-6.8 7 6.8 4"/>
            </template>
          </svg>
        </button>
        <span class="sr-only" role="status">{{ shareCopied && !shareDisabled ? 'Link copied' : '' }}</span>
        <slot v-if="!isGuest" name="history" />
        <button v-if="viewMode !== 'rum'" type="button" class="query-action" aria-label="View keyboard shortcuts" title="Keyboard shortcuts (?)" @click="emit('showShortcuts')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8"/></svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.explore-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
.explore-toolbar-mode, .explore-toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.explore-toolbar-actions { margin-left: auto; }
.explore-mode-toggle { display: flex; gap: 2px; padding: 2px; background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: 5px; }
.explore-mode-toggle button { min-height: 28px; padding: 0 12px; color: var(--text-secondary); background: transparent; border: 0; border-radius: 3px; font-size: 11px; font-weight: 650; }
.explore-mode-toggle button:hover { color: var(--text-primary); background: var(--bg-hover); }
.explore-mode-toggle button.active { color: var(--accent); background: var(--accent-soft); }
.explore-live-button { display: inline-flex; min-height: 30px; align-items: center; justify-content: center; gap: 6px; padding: 0 10px; color: var(--text-secondary); background: var(--bg-raised); border: 1px solid var(--border-subtle); border-radius: 5px; font-size: 11px; font-weight: 600; white-space: nowrap; }
.explore-live-button:hover { color: var(--accent); border-color: var(--accent-muted); }
.explore-live-button > span { width: 6px; height: 6px; background: var(--text-muted); border-radius: 50%; }
.explore-live-button.active { color: var(--ok); background: var(--ok-dim); border-color: color-mix(in srgb, var(--ok) 55%, transparent); }
.explore-live-button.active > span { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-dim); }
.explore-icons {
  position: relative; display: inline-flex; align-items: center; flex: none;
  gap: 2px; padding: 2px; background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: 6px;
}
.explore-icons :deep(.query-action) {
  display: grid; place-items: center; width: 32px; height: 28px;
  padding: 0; border: 0; border-radius: 4px; color: var(--text-secondary); background: transparent;
}
.explore-icons :deep(.query-action svg) {
  width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8;
  stroke-linecap: round; stroke-linejoin: round;
}
.explore-icons :deep(.query-action:enabled:hover), .explore-icons :deep(.query-action[aria-expanded=true]) {
  color: var(--accent-hover); background: var(--bg-hover);
}
.explore-icons :deep(.query-action:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.explore-icons :deep(.query-action:disabled) { opacity: .45; cursor: not-allowed; }
.explore-icons :deep(.query-action.saved) { color: var(--accent); background: var(--accent-soft); }
.explore-icons :deep(.query-action.saved svg) { fill: currentColor; }
.explore-icons .query-action.copied { color: var(--ok); background: var(--ok-dim); }
@media (max-width: 1160px) {
  .explore-toolbar-mode, .explore-toolbar-actions { flex-grow: 1; }
  .explore-icons { margin-left: auto; }
}
@media (max-width: 520px) {
  .explore-icons :deep(.query-action) { width: 36px; height: 34px; }
}

@media (max-width: 450px) {
  .explore-live-button + .explore-icons { width: 100%; justify-content: space-around; }
}
@media (prefers-reduced-motion: reduce) {
  .explore-live-button.active > span { box-shadow: none; }
}
</style>
