<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useAuth } from '../composables/useAuth'

defineProps<{ appName: string }>()

const route = useRoute()
const { isAdmin } = useAuth()

// `t` is the lookback in minutes on tab pages but a replay offset on the session page.
const tabQuery = computed(() => route.name === 'rum-session' ? {} : { t: route.query.t })
const tabs = computed(() => [
  { name: 'rum-detail', label: 'Overview' },
  { name: 'rum-sessions', label: 'Sessions', children: ['rum-session'] },
  { name: 'rum-errors', label: 'Errors', children: ['rum-error'] },
  { name: 'rum-analytics', label: 'Analytics' },
  { name: 'rum-heatmaps', label: 'Heatmaps' },
  { name: 'rum-cohorts', label: 'Returning users' },
  ...(isAdmin.value ? [{ name: 'rum-settings', label: 'Settings' }] : []),
])
</script>

<template>
  <div class="rum">
    <header class="rum-header">
      <div class="rum-header-left">
        <RouterLink class="back-btn" :to="{ name: 'rum' }">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9 3L5 7l4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          RUM
        </RouterLink>
        <div class="rum-title-block">
          <span class="rum-kicker">Real user monitoring</span>
          <h1 class="page-title">{{ appName }}</h1>
        </div>
      </div>
      <div v-if="$slots.controls" class="rum-header-controls">
        <slot name="controls" />
      </div>
    </header>
    <nav class="rum-page-nav" aria-label="RUM application">
      <RouterLink
        v-for="tab in tabs"
        :key="tab.name"
        :to="{ name: tab.name, params: { appName }, query: tabQuery }"
        :class="{ 'is-current': tab.children?.includes(String(route.name)) }"
      >{{ tab.label }}</RouterLink>
    </nav>
    <slot />
  </div>
</template>

<style scoped src="../styles/components/RumAppLayout.css"></style>
