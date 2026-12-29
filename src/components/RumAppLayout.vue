<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useAuth } from '../composables/useAuth'

defineProps<{ appName: string }>()

const route = useRoute()
const { isAdmin } = useAuth()
const overview = computed(() => route.name === 'rum-detail')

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
  <div class="report-page rum">
    <header class="report-header">
      <div class="rum-title">
        <RouterLink :to="{ name: 'rum' }">RUM</RouterLink>
        <span aria-hidden="true">/</span>
        <h1 :title="appName">{{ appName }}</h1>
      </div>
      <div v-if="$slots.controls" class="report-controls">
        <slot name="controls" />
      </div>
    </header>
    <div :class="{ 'report-panel': overview }">
      <div class="report-bar" :class="{ 'report-panel rum-nav-only': !overview }">
        <nav class="report-tabs" aria-label="RUM application">
          <RouterLink
            v-for="tab in tabs"
            :key="tab.name"
            :to="{ name: tab.name, params: { appName }, query: tabQuery }"
            :aria-current="tab.name === route.name ? 'page' : tab.children?.includes(String(route.name)) ? 'location' : undefined"
          >{{ tab.label }}</RouterLink>
          <RouterLink class="rum-explore-link" :to="{ name: 'explore-rum', query: { app: appName } }">
            Explore events <span aria-hidden="true">→</span>
          </RouterLink>
        </nav>
      </div>
      <slot />
    </div>
  </div>
</template>

<style scoped src="../styles/views/TelemetryReport.css"></style>
<style scoped src="../styles/components/RumAppLayout.css"></style>
