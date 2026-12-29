<script setup lang="ts">
import { ref, onMounted } from 'vue'
import FunnelTraceList from '../components/FunnelTraceList.vue'
import TraceFunnelEditor from '../components/TraceFunnelEditor.vue'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import type { Funnel, FunnelResult } from '../types'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'

const api = useApi()
const { canWrite } = useAuth()

// ── State ──
const funnels = ref<Funnel[]>([])
const selectedFunnel = ref<Funnel | null>(null)
const result = ref<FunnelResult | null>(null)
const running = ref(false)
const resultError = ref<string | null>(null)

// The analysis window follows the same preference as Explore and dashboards.
const rangeMinutes = useTimeRangePreference()
function setRange(v: number) {
  rangeMinutes.value = v
}
const rangeOptions = [
  { label: '1h', value: 60 },
  { label: '6h', value: 360 },
  { label: '24h', value: 1440 },
  { label: '7d', value: 10080 },
]

const editor = ref<InstanceType<typeof TraceFunnelEditor> | null>(null)
const deleteConfirm = ref<string | null>(null)

onMounted(loadFunnels)

async function loadFunnels(id?: string) {
  try {
    const res = await api.listFunnels()
    funnels.value = res.funnels
    if (funnels.value.length > 0) selectFunnel(funnels.value.find(f => f.id === id) ?? funnels.value[0]!)
  } catch { /* error in api.error */ }
}

function selectFunnel(f: Funnel) {
  selectedFunnel.value = f
  result.value = null
  resultError.value = null
  runFunnel()
}

async function runFunnel() {
  const selected = selectedFunnel.value
  if (!selected || !canWrite.value) return
  running.value = true
  resultError.value = null
  result.value = null
  try {
    const to = new Date().toISOString()
    const from = new Date(Date.now() - rangeMinutes.value * 60_000).toISOString()
    const data = await api.runFunnel(selected.id, from, to)
    if (selected === selectedFunnel.value) result.value = data
  } catch (e: any) {
    if (selected === selectedFunnel.value) resultError.value = e.message || 'Failed to run funnel'
  } finally {
    if (selected === selectedFunnel.value) running.value = false
  }
}

function applyEdit(saved: Funnel) {
  funnels.value = funnels.value.map(f => f.id === saved.id ? saved : f)
  selectFunnel(saved)
}

async function deleteFunnel(id: string) {
  try {
    await api.deleteFunnel(id)
    funnels.value = funnels.value.filter(f => f.id !== id)
    if (selectedFunnel.value?.id === id) {
      selectedFunnel.value = null
      result.value = null
    }
    deleteConfirm.value = null
  } catch { /* error in api.error */ }
}


</script>

<template>
  <div class="funnels-page">
    <div class="funnels-layout">
      <!-- Left panel: funnel list -->
      <div class="funnels-sidebar">
        <div class="sidebar-header">
          <h2 class="sidebar-title">Trace Funnels</h2>
          <button v-if="canWrite" class="btn-create-sm" @click="editor?.open()">+ New</button>
        </div>

        <TraceFunnelEditor v-if="canWrite" ref="editor" @created="loadFunnels" @updated="applyEdit" />

        <!-- Funnel list -->
        <div v-if="funnels.length === 0" class="empty-state card" style="padding:var(--sp-4)">
          <div class="empty-state-icon">&#9654;</div>
          <div>No funnels yet</div>
          <div class="text-secondary" style="font-size:11px">Create a funnel to analyze trace drop-off rates</div>
        </div>

        <div
          v-for="f in funnels"
          :key="f.id"
          class="funnel-item"
          :class="{ selected: selectedFunnel?.id === f.id }"
          @click="selectFunnel(f)"
        >
          <div class="funnel-item-info">
            <div class="funnel-item-name">{{ f.name }}</div>
            <div class="funnel-item-meta text-muted">{{ f.steps.length }} steps</div>
          </div>
          <template v-if="canWrite">
            <button
              v-if="deleteConfirm !== f.id"
              class="action-btn action-btn-danger"
              @click.stop="deleteConfirm = f.id"
              title="Delete"
            >&times;</button>
            <span v-else class="delete-confirm" @click.stop>
              <button class="confirm-yes" @click="deleteFunnel(f.id)">Delete</button>
              <button class="confirm-no" @click="deleteConfirm = null">Cancel</button>
            </span>
          </template>
        </div>
      </div>

      <!-- Right panel: funnel result -->
      <div class="funnels-main">
        <div v-if="!selectedFunnel" class="empty-state card" style="height:200px">
          <div class="empty-state-icon">&#9654;</div>
          <div>Select a funnel to analyze</div>
        </div>

        <template v-else>
          <div class="run-header">
            <h3 class="run-title">{{ selectedFunnel.name }}</h3>
            <div v-if="canWrite" class="run-controls">
              <button class="action-btn" @click="editor?.open(selectedFunnel)">Edit funnel</button>
              <div class="range-picker">
                <button
                  v-for="opt in rangeOptions"
                  :key="opt.value"
                  class="range-btn"
                  :class="{ active: rangeMinutes === opt.value }"
                  @click="setRange(opt.value)"
                >{{ opt.label }}</button>
              </div>
              <button class="btn-run" @click="runFunnel" :disabled="running">
                <span v-if="running">Running...</span>
                <span v-else>&#9654; Run Funnel</span>
              </button>
            </div>
          </div>

          <!-- Steps definition preview -->
          <div class="steps-preview card">
            <div class="steps-preview-title">Steps</div>
            <div class="steps-flow">
              <div v-for="(step, i) in selectedFunnel.steps" :key="i" class="steps-flow-item">
                <div class="step-pill">
                  <div class="step-pill-num">{{ i + 1 }}</div>
                  <div class="step-pill-info">
                    <div class="step-pill-label">{{ step.label }}</div>
                    <div class="step-pill-meta text-muted mono">
                      <span v-if="step.service_name">{{ step.service_name }}</span>
                      <span v-if="step.http_path_prefix"> {{ step.http_path_prefix }}</span>
                      <span v-if="step.min_status_code != null || step.max_status_code != null"> {{ step.min_status_code ?? 0 }}–{{ step.max_status_code ?? '∞' }}</span>
                    </div>
                  </div>
                </div>
                <div v-if="i < selectedFunnel.steps.length - 1" class="step-arrow">→</div>
              </div>
            </div>
          </div>

          <!-- Error -->
          <div v-if="resultError" class="empty-state card">
            <div class="empty-state-icon" style="color:var(--error)">!</div>
            <div>{{ resultError }}</div>
          </div>

          <!-- Results -->
          <div v-if="result" class="funnel-result card">
            <div class="funnel-steps">
              <div v-for="(step, i) in result.steps" :key="i" class="funnel-step">
                <div class="funnel-step-label">{{ step.label }}</div>
                <div class="funnel-bar-wrap">
                  <div
                    class="funnel-bar"
                    :style="{ width: Math.max(step.pct_of_first, 0.5).toFixed(1) + '%' }"
                    :class="i === 0 ? 'funnel-bar-first' : 'funnel-bar-rest'"
                  ></div>
                  <span class="funnel-bar-count mono"><FunnelTraceList :result="result" :step="i + 1" /></span>
                </div>
                <div class="funnel-step-pct text-muted">
                  <span v-if="i === 0">100% (baseline)</span>
                  <span v-else>
                    {{ step.pct_of_prev.toFixed(1) }}% from prev
                    <span v-if="step.drop_off > 0" class="funnel-dropoff">
                      <FunnelTraceList drop-off :result="result" :step="i + 1">−{{ step.drop_off.toLocaleString() }} dropped</FunnelTraceList>
                    </span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.funnels-page { display: flex; flex-direction: column; height: 100%; }

.funnels-layout {
  display: grid;
  grid-template-columns: 280px 1fr;
  gap: var(--sp-4);
  align-items: start;
}

/* ── Sidebar ── */
.funnels-sidebar { display: flex; flex-direction: column; gap: var(--sp-2); }
.sidebar-header { display: flex; align-items: center; justify-content: space-between; }
.sidebar-title { font-size: 14px; font-weight: 600; margin: 0; }

.funnel-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  cursor: pointer;
  transition: all 0.15s;
}
.funnel-item:hover { background: var(--bg-hover); border-color: var(--border-default); }
.funnel-item.selected { border-color: var(--accent); background: var(--accent-dim, rgba(99,102,241,0.1)); }
.funnel-item-name { font-size: 13px; font-weight: 500; }
.funnel-item-meta { font-size: 11px; }

/* ── Actions ── */
.action-btn {
  padding: 3px 7px;
  font-size: 12px;
  background: var(--bg-raised);
  border: 1px solid var(--border-subtle);
  border-radius: var(--r-sm);
  cursor: pointer;
  color: var(--text-secondary);
}
.action-btn:hover { background: var(--bg-hover); }
.action-btn-danger { color: var(--error); border-color: var(--error-dim); }
.action-btn-danger:hover { background: var(--error-dim); }
.delete-confirm { display: flex; gap: 4px; align-items: center; }
.confirm-yes { padding: 3px 7px; font-size: 11px; background: var(--error); color: #fff; border: none; border-radius: var(--r-sm); cursor: pointer; }
.confirm-no { padding: 3px 7px; font-size: 11px; background: var(--bg-raised); border: 1px solid var(--border-default); border-radius: var(--r-sm); cursor: pointer; color: var(--text-secondary); }

/* ── Main panel ── */
.funnels-main { display: flex; flex-direction: column; gap: var(--sp-4); }
.run-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-3); }
.run-title { font-size: 16px; font-weight: 600; margin: 0; }
.run-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.range-picker { display: flex; gap: 2px; }
.range-btn {
  padding: 4px 10px;
  font-size: 11px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  cursor: pointer;
  color: var(--text-secondary);
}
.range-btn:hover { background: var(--bg-hover); }
.range-btn.active { background: var(--accent-dim, rgba(99,102,241,0.15)); color: var(--accent); border-color: var(--accent); }
.btn-run {
  padding: 5px 14px;
  font-size: 12px;
  font-weight: 600;
  background: var(--accent-dim, rgba(99,102,241,0.15));
  color: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: all 0.15s;
}
.btn-run:hover { background: var(--accent); color: #fff; }
.btn-run:disabled { opacity: 0.5; cursor: not-allowed; }

/* ── Steps preview ── */
.steps-preview { padding: var(--sp-3); }
.steps-preview-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); margin-bottom: var(--sp-2); }
.steps-flow { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-1); }
.steps-flow-item { display: flex; align-items: center; gap: var(--sp-1); }
.step-pill {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 4px 10px 4px 6px;
  background: var(--bg-raised);
  border: 1px solid var(--border-default);
  border-radius: var(--r-pill);
}
.step-pill-num {
  width: 18px; height: 18px;
  border-radius: 50%;
  background: var(--accent-dim, rgba(99,102,241,0.2));
  color: var(--accent);
  font-size: 10px;
  font-weight: 700;
  display: flex; align-items: center; justify-content: center;
}
.step-pill-label { font-size: 12px; font-weight: 500; }
.step-pill-meta { font-size: 10px; }
.step-arrow { color: var(--text-muted); font-size: 14px; }

/* ── Funnel result ── */
.funnel-result { padding: var(--sp-4); }
.funnel-steps { display: flex; flex-direction: column; gap: var(--sp-4); }
.funnel-step { display: flex; flex-direction: column; gap: var(--sp-1); }
.funnel-step-label { font-size: 13px; font-weight: 500; }
.funnel-bar-wrap { display: flex; align-items: center; gap: var(--sp-2); }
.funnel-bar {
  height: 28px;
  border-radius: var(--r-sm);
  min-width: 4px;
  transition: width 0.4s ease;
}
.funnel-bar-first { background: var(--accent, #6366f1); }
.funnel-bar-rest { background: var(--accent-dim, rgba(99,102,241,0.5)); }
.funnel-bar-count { font-size: 12px; color: var(--text-secondary); }
.funnel-step-pct { font-size: 11px; }
.funnel-dropoff { color: var(--error); margin-left: 6px; }

/* ── Shared buttons ── */
.btn-create-sm {
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 500;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--r-sm);
  color: var(--text-secondary);
  cursor: pointer;
}
.btn-create-sm:hover { background: var(--bg-hover); color: var(--text-primary); }
</style>
