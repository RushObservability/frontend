<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import DataTable from '../components/DataTable.vue'
import DeleteConfirmationModal from '../components/DeleteConfirmationModal.vue'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import { useApi } from '../composables/useApi'
import { useTenant } from '../composables/useTenant'
import type { RumRemoteConfig, RumSourceMap } from '../types'
import { parseUtcTimestamp } from '../lib/utcTimestamp'

const props = defineProps<{ appName: string }>()
const api = useApi()
const { activeTenant } = useTenant()

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// ── Remote config: every field may be left unset so the SDK's own option applies ──

const form = reactive({ enabled: '', sample_rate: '', replay_enabled: '', replay_sample_rate: '', replay_mode: '', replay_privacy: '' })
const configState = ref<'loading' | 'ready' | 'error'>('loading')
const configMessage = ref('')
const configSaving = ref(false)

function fromConfig(config: RumRemoteConfig) {
  const text = (value: unknown) => value == null ? '' : String(value)
  Object.assign(form, {
    enabled: text(config.enabled),
    sample_rate: text(config.sample_rate),
    replay_enabled: text(config.replay_enabled),
    replay_sample_rate: text(config.replay_sample_rate),
    replay_mode: text(config.replay_mode),
    replay_privacy: text(config.replay_privacy),
  })
}

function rate(value: string): number | null | undefined {
  if (value.trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : undefined
}

async function saveConfig() {
  const sampleRate = rate(form.sample_rate)
  const replayRate = rate(form.replay_sample_rate)
  if (sampleRate === undefined || replayRate === undefined) {
    configMessage.value = 'Sample rates must be between 0 and 1.'
    return
  }
  const flag = (value: string) => value === '' ? null : value === 'true'
  configSaving.value = true
  configMessage.value = ''
  try {
    const saved = await api.setRumConfig(props.appName, {
      enabled: flag(form.enabled),
      sample_rate: sampleRate,
      replay_enabled: flag(form.replay_enabled),
      replay_sample_rate: replayRate,
      replay_mode: (form.replay_mode || null) as RumRemoteConfig['replay_mode'],
      replay_privacy: (form.replay_privacy || null) as RumRemoteConfig['replay_privacy'],
    })
    if (saved) fromConfig(saved)
    configMessage.value = 'Saved. Browsers pick it up on their next session.'
  } catch {
    configMessage.value = 'The configuration could not be saved.'
  } finally {
    configSaving.value = false
  }
}

// ── Source maps ──

const maps = ref<RumSourceMap[]>([])
const mapsState = ref<'loading' | 'ready' | 'error'>('loading')
const pendingDelete = ref<RumSourceMap | null>(null)
const deleting = ref(false)
const deleteError = ref<string | null>(null)

async function deleteMap() {
  const map = pendingDelete.value
  if (!map) return
  deleting.value = true
  deleteError.value = null
  try {
    await api.deleteRumSourceMap(props.appName, map)
    maps.value = maps.value.filter(entry => entry !== map)
    pendingDelete.value = null
  } catch {
    deleteError.value = 'The source map could not be deleted.'
  } finally {
    deleting.value = false
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function uploaded(value: string): string {
  const ms = parseUtcTimestamp(value || '')
  return Number.isFinite(ms) ? dateFormat.format(ms) : '—'
}

// ── Replay retention (global, stored with the other retention caps) ──

const retentionDays = ref<number | null>(null)
const retentionState = ref<'loading' | 'ready' | 'error' | 'unsupported'>('loading')
const retentionMessage = ref('')
const retentionSaving = ref(false)

async function saveRetention() {
  const days = Number(retentionDays.value)
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    retentionMessage.value = 'Enter a whole number of days between 1 and 3650.'
    return
  }
  retentionSaving.value = true
  retentionMessage.value = ''
  try {
    // The global retention endpoint replaces every cap, so send the current values back unchanged.
    const current = await api.getGlobalRetention()
    const saved = await api.setGlobalRetention({
      default_days: current.default_days,
      logs_days: current.logs_days,
      metrics_days: current.metrics_days,
      apm_days: current.apm_days,
      rum_replay_retention_days: days,
    })
    retentionDays.value = saved.rum_replay_retention_days ?? days
    retentionMessage.value = 'Saved.'
  } catch {
    retentionMessage.value = 'Replay retention could not be saved.'
  } finally {
    retentionSaving.value = false
  }
}

watch([() => props.appName, activeTenant], async (_value, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  configState.value = 'loading'
  mapsState.value = 'loading'
  retentionState.value = 'loading'
  configMessage.value = ''
  retentionMessage.value = ''
  const [config, sourceMaps, retention] = await Promise.allSettled([
    api.getRumConfig(props.appName),
    api.listRumSourceMaps(props.appName),
    api.getGlobalRetention(),
  ])
  if (!current) return
  if (config.status === 'fulfilled') fromConfig(config.value)
  configState.value = config.status === 'fulfilled' ? 'ready' : 'error'
  maps.value = sourceMaps.status === 'fulfilled' ? sourceMaps.value.sourcemaps ?? [] : []
  mapsState.value = sourceMaps.status === 'fulfilled' ? 'ready' : 'error'
  if (retention.status === 'fulfilled') {
    retentionDays.value = retention.value.rum_replay_retention_days ?? null
    retentionState.value = retention.value.rum_replay_retention_days == null ? 'unsupported' : 'ready'
  } else {
    retentionState.value = 'error'
  }
}, { immediate: true })
</script>

<template>
  <RumAppLayout :app-name="appName">
    <section class="rum-section" aria-labelledby="rum-settings-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-settings-title">Settings</h2>
          <p>Remote SDK configuration, source maps and replay retention for {{ appName }}.</p>
        </div>
      </header>

      <div class="rum-panel">
        <div class="rum-panel-head">
          <div>
            <h3 class="rum-panel-title">Remote configuration</h3>
            <p class="rum-panel-sub">Overrides the SDK options below without a redeploy, for apps that set <code>remoteConfig: true</code>. Unset fields keep the app's own value.</p>
          </div>
        </div>
        <EmptyState v-if="configState === 'loading'" title="Loading configuration…" tone="loading" compact />
        <EmptyState v-else-if="configState === 'error'" title="Could not load the remote configuration" tone="error" compact />
        <form v-else class="rum-panel-body rum-form" @submit.prevent="saveConfig">
          <div class="rum-form-row">
            <label class="rum-field">
              <span>Collection</span>
              <select v-model="form.enabled" class="rum-input">
                <option value="">Not set</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </label>
            <label class="rum-field">
              <span>Session sample rate (0–1)</span>
              <input v-model="form.sample_rate" class="rum-input" inputmode="decimal" placeholder="Not set" />
            </label>
          </div>
          <div class="rum-form-row">
            <label class="rum-field">
              <span>Session replay</span>
              <select v-model="form.replay_enabled" class="rum-input">
                <option value="">Not set</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </label>
            <label class="rum-field">
              <span>Replay sample rate (0–1)</span>
              <input v-model="form.replay_sample_rate" class="rum-input" inputmode="decimal" placeholder="Not set" />
            </label>
            <label class="rum-field">
              <span>Replay mode</span>
              <select v-model="form.replay_mode" class="rum-input">
                <option value="">Not set</option>
                <option value="always">Always</option>
                <option value="on-error">Only after an error</option>
              </select>
            </label>
            <label class="rum-field">
              <span>Replay privacy</span>
              <select v-model="form.replay_privacy" class="rum-input">
                <option value="">Not set</option>
                <option value="mask">Mask all text and inputs</option>
                <option value="mask-user-input">Mask inputs only</option>
                <option value="allow">No masking</option>
              </select>
            </label>
          </div>
          <div class="rum-form-row">
            <button type="submit" class="rum-btn rum-btn-primary" :disabled="configSaving">Save configuration</button>
            <span v-if="configMessage" class="rum-note" role="status">{{ configMessage }}</span>
          </div>
        </form>
      </div>

      <div class="rum-panel">
        <div class="rum-panel-head">
          <div>
            <h3 class="rum-panel-title">Source maps</h3>
            <p class="rum-panel-sub">Upload from CI with <code>POST /api/v1/rum/sourcemaps</code> and an editor key: <code>{ app_name, app_version, file_url_suffix, map }</code>. Error stacks for a matching release are shown with original files and lines.</p>
          </div>
        </div>
        <EmptyState v-if="mapsState === 'loading'" title="Loading source maps…" tone="loading" compact />
        <EmptyState v-else-if="mapsState === 'error'" title="Could not load source maps" tone="error" compact />
        <template v-else>
          <DataTable v-if="maps.length" class="rum-list" bare>
            <thead>
              <tr>
                <th scope="col">Release</th>
                <th scope="col">File</th>
                <th scope="col">Uploaded</th>
                <th scope="col" class="rum-num">Size</th>
                <th scope="col"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="map in maps" :key="map.app_version + map.file_url_suffix">
                <td class="rum-mono">{{ map.app_version }}</td>
                <td class="rum-mono rum-ellipsis" :title="map.file_url_suffix">{{ map.file_url_suffix }}</td>
                <td>{{ uploaded(map.uploaded_at) }}</td>
                <td class="rum-num">{{ formatBytes(map.bytes) }}</td>
                <td class="rum-num"><button type="button" class="rum-btn rum-btn-danger" @click="pendingDelete = map">Delete</button></td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else title="No source maps uploaded" compact />
        </template>
      </div>

      <div class="rum-panel">
        <div class="rum-panel-head">
          <div>
            <h3 class="rum-panel-title">Replay retention</h3>
            <p class="rum-panel-sub">How long session recordings are kept, separate from trace retention. Applies to every RUM app.</p>
          </div>
        </div>
        <EmptyState v-if="retentionState === 'loading'" title="Loading retention…" tone="loading" compact />
        <EmptyState v-else-if="retentionState === 'error'" title="Could not load retention" tone="error" compact />
        <EmptyState v-else-if="retentionState === 'unsupported'" title="This API version keeps replays with trace retention" compact />
        <form v-else class="rum-panel-body rum-form-row" @submit.prevent="saveRetention">
          <label class="rum-field">
            <span>Days</span>
            <input v-model.number="retentionDays" class="rum-input" type="number" min="1" max="3650" step="1" />
          </label>
          <button type="submit" class="rum-btn rum-btn-primary" :disabled="retentionSaving">Save retention</button>
          <span v-if="retentionMessage" class="rum-note" role="status">{{ retentionMessage }}</span>
        </form>
      </div>
    </section>

    <DeleteConfirmationModal
      :open="!!pendingDelete"
      title="Delete this source map?"
      :description="pendingDelete ? `Errors from ${pendingDelete.app_version} (${pendingDelete.file_url_suffix}) will show minified stacks again.` : ''"
      :busy="deleting"
      :error="deleteError"
      @cancel="pendingDelete = null"
      @confirm="deleteMap"
    />
  </RumAppLayout>
</template>

<style scoped src="../styles/views/RumPages.css"></style>
