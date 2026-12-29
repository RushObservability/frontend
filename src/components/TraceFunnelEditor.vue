<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useApi } from '../composables/useApi'
import type { Funnel, FunnelStep } from '../types'
import DetailDrawer from './DetailDrawer.vue'

const props = defineProps<{ defaultService?: string }>()
const emit = defineEmits<{ created: [id: string]; updated: [funnel: Funnel] }>()
const api = useApi()
const visible = ref(false)
const id = ref('')
const name = ref('')
const steps = ref<(FunnelStep & { key: number })[]>([])
const services = ref<string[]>([])
const saving = ref(false)
const error = ref('')
const errorMessage = ref<HTMLElement | null>(null)
let nextKey = 0

function open(funnel?: Funnel) {
  id.value = funnel?.id ?? ''
  name.value = funnel?.name ?? (props.defaultService ? props.defaultService + ' funnel' : '')
  const initial = funnel?.steps ?? [
    { label: props.defaultService || 'Step 1', service_name: props.defaultService },
    { label: 'Step 2' },
  ]
  steps.value = initial.map(step => ({ ...step, key: nextKey++ }))
  error.value = ''
  visible.value = true
  api.suggestValues('service_name').then(values => {
    services.value = values.filter(Boolean).sort()
  }).catch(() => { services.value = [] })
}

defineExpose({ open })

function close() {
  if (!saving.value) visible.value = false
}

async function focusStep(index: number) {
  await nextTick()
  document.getElementById('funnel-label-' + steps.value[index]?.key)?.focus()
}

function addStep() {
  const key = nextKey++
  steps.value.push({ key, label: 'Step ' + (steps.value.length + 1) })
  focusStep(steps.value.length - 1)
}

function removeStep(index: number) {
  steps.value.splice(index, 1)
  focusStep(Math.min(index, steps.value.length - 1))
}

function move(index: number, offset: number) {
  const [step] = steps.value.splice(index, 1)
  steps.value.splice(index + offset, 0, step!)
  focusStep(index + offset)
}

async function save() {
  if (saving.value) return
  error.value = ''
  if (!name.value.trim()) {
    error.value = 'Enter a funnel name.'
    return
  }
  const data = {
    name: name.value.trim(),
    steps: steps.value.map((step, i) => ({
      label: step.label.trim() || 'Step ' + (i + 1),
      service_name: step.service_name || undefined,
      http_path_prefix: step.http_path_prefix || undefined,
      min_status_code: typeof step.min_status_code === 'number' ? step.min_status_code : undefined,
      max_status_code: typeof step.max_status_code === 'number' ? step.max_status_code : undefined,
    })),
  }
  const invalid = data.steps.findIndex(s => s.min_status_code != null && s.max_status_code != null && s.min_status_code > s.max_status_code)
  if (invalid !== -1) {
    error.value = 'Step ' + (invalid + 1) + ' has a minimum status higher than its maximum.'
    return
  }
  saving.value = true
  try {
    if (id.value) emit('updated', await api.updateFunnel(id.value, data))
    else emit('created', (await api.createFunnel(data)).id)
    visible.value = false
  } catch (e) {
    error.value = (e as Error).message || 'Could not save the funnel. Try again.'
    await nextTick()
    errorMessage.value?.focus()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <DetailDrawer :open="visible" :label="id ? 'Edit funnel' : 'New funnel'" size="medium" @close="close">
    <form @submit.prevent="save">
      <header>
        <h2>{{ id ? 'Edit funnel' : 'New funnel' }}</h2>
        <button type="button" aria-label="Close" :disabled="saving" @click="close">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
        </button>
      </header>
      <div class="body">
        <fieldset :disabled="saving">
          <label>Funnel name
            <input v-model="name" maxlength="255" placeholder="e.g. Checkout flow" required />
          </label>
          <p>Each trace must match these steps in order. Leave a filter blank to match any value.</p>
          <datalist id="funnel-services">
            <option v-for="service in services" :key="service" :value="service" />
          </datalist>
          <section v-for="(step, i) in steps" :key="step.key" :aria-label="'Step ' + (i + 1)">
            <div class="step-head">
              <h3>Step {{ i + 1 }}</h3>
              <button type="button" :aria-label="'Move step ' + (i + 1) + ' up'" title="Move up"
                :disabled="i === 0" @click="move(i, -1)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 11 6-6 6 6M12 5v14"/></svg>
              </button>
              <button type="button" :aria-label="'Move step ' + (i + 1) + ' down'" title="Move down"
                :disabled="i === steps.length - 1" @click="move(i, 1)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 13 6 6 6-6M12 5v14"/></svg>
              </button>
              <button type="button" class="remove" :aria-label="'Remove step ' + (i + 1)" title="Remove step"
                :disabled="steps.length <= 2" @click="removeStep(i)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>
              </button>
            </div>
            <div class="fields">
              <label>Label<input :id="'funnel-label-' + step.key" v-model="step.label" :placeholder="'Step ' + (i + 1)" /></label>
              <label>Service<input v-model="step.service_name" placeholder="Any service" list="funnel-services" autocomplete="off" /></label>
              <label>Path prefix<input v-model="step.http_path_prefix" placeholder="Any path" spellcheck="false" /></label>
              <label>Min status<input v-model.number="step.min_status_code" type="number" min="0" max="65535" placeholder="Any" /></label>
              <label>Max status<input v-model.number="step.max_status_code" type="number" min="0" max="65535" placeholder="Any" /></label>
            </div>
          </section>
          <button type="button" class="add" :disabled="steps.length >= 10" @click="addStep">+ Add step</button>
        </fieldset>
      </div>
      <footer>
        <p v-if="error" ref="errorMessage" role="alert" tabindex="-1">{{ error }}</p>
        <span>{{ steps.length }} / 10 steps</span>
        <button type="button" :disabled="saving" @click="close">Cancel</button>
        <button type="submit" :disabled="saving">{{ saving ? 'Saving…' : id ? 'Save changes' : 'Create' }}</button>
      </footer>
    </form>
  </DetailDrawer>
</template>

<style scoped src="../styles/components/TraceFunnelEditor.css"></style>
