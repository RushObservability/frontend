<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useApi, type PasswordPolicySettings } from '../../composables/useApi'
import { passwordChecks } from './passwordPolicy'

const props = defineProps<{ password: string }>()
const api = useApi()
const settings = ref<PasswordPolicySettings | null>(null)
const failed = ref(false)
const checks = computed(() => settings.value ? passwordChecks(props.password, settings.value) : [])
const valid = computed(() => !!settings.value && checks.value.every(check => check.met))

async function load() {
  failed.value = false
  settings.value = null
  try {
    settings.value = await api.getPasswordPolicy()
  } catch {
    failed.value = true
  }
}

onMounted(load)
defineExpose({ valid, load })
</script>

<template>
  <div class="password-requirements text-secondary">
    <template v-if="settings">
      <ul>
        <li v-for="check in checks" :key="check.label" :class="{ met: password && check.met }">
          <span aria-hidden="true">{{ password && check.met ? '✓' : '○' }}</span>
          <span v-if="password" class="sr-only">{{ check.met ? 'Met' : 'Required' }}</span>
          {{ check.label }}
        </li>
      </ul>
      Common passwords are not allowed.
    </template>
    <template v-else-if="failed">
      <span role="alert">Could not load password requirements.</span>
      <button type="button" class="btn btn-secondary" @click="load">Retry</button>
    </template>
    <span v-else role="status">Loading password requirements…</span>
  </div>
</template>

<style scoped>
.password-requirements { font-size: 12px; line-height: 1.5; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
ul { list-style: none; padding: 0; margin: 0 0 var(--sp-1); }
li { display: flex; gap: var(--sp-2); align-items: baseline; }
li > [aria-hidden] { width: 1em; text-align: center; }
.met > [aria-hidden] { color: var(--ok); font-weight: 700; }
</style>
