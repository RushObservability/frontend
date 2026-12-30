<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { completionPrefix, searchTokenAt } from '../lib/logAutocomplete'
import { parseSearchComparison, comparisonOperators } from '../lib/searchComparison'

const props = defineProps<{
  label: string
  placeholder: string
  fields: readonly string[]
  scope: string
  operators?: (field: string) => readonly string[]
  localValues?: (field: string, prefix: string) => string[]
  suggestValues?: (field: string, prefix: string) => Promise<string[]>
  offerFields?: boolean
  wrap?: boolean
  extended?: boolean
  prompt?: string
}>()
const text = defineModel<string>({ required: true })
const emit = defineEmits<{ run: [] }>()
const input = ref<HTMLInputElement | HTMLTextAreaElement>()
const dropdown = ref<HTMLElement>()
const id = useId()
type Item = { label: string; insert: string; kind: 'field' | 'op' | 'value' }
const items = ref<Item[]>([])
const index = ref(0)
let timer: ReturnType<typeof setTimeout> | undefined
let generation = 0

function close() {
  generation++
  clearTimeout(timer)
  items.value = []
  index.value = 0
}
watch(() => props.scope, close)
watch(() => props.fields, () => {
  if (props.offerFields && input.value === document.activeElement) schedule()
})
onBeforeUnmount(close)
defineExpose({ focus: () => input.value?.focus() })

function onInput(event: Event) {
  text.value = (event.target as HTMLInputElement | HTMLTextAreaElement).value
  schedule()
}

function schedule() {
  close()
  timer = setTimeout(complete, 120)
}

async function complete() {
  const el = input.value
  if (!el || el !== document.activeElement) return
  const current = generation
  const query = text.value
  const cursor = el.selectionStart ?? query.length
  const { token } = searchTokenAt(query, cursor)
  if (!token && !props.offerFields) return
  const comparison = parseSearchComparison(token, props.extended)
  if (comparison) {
    const { field, operator, value } = comparison
    if (props.operators && !props.operators(field).includes(operator)) return
    const prefix = completionPrefix(value)
    const local = props.localValues?.(field, prefix) ?? []
    const show = (values: string[]) => {
      if (generation !== current || query !== text.value || cursor !== el.selectionStart) return
      items.value = [...new Set(values)].slice(0, 12).map(v => ({
        label: v, insert: `${field}${operator}${JSON.stringify(v)}`, kind: 'value',
      }))
      index.value = 0
    }
    show(local)
    if (props.suggestValues && operator !== '=~') {
      try {
        show([...local, ...await props.suggestValues(field, prefix)])
      } catch { /* Local matches remain available offline. */ }
    }
    return
  }
  if (token && props.fields.includes(token)) {
    items.value = (props.operators?.(token) ?? comparisonOperators).map(op => ({
      label: token + op, insert: token + op, kind: 'op',
    }))
    return
  }
  const lower = token.toLowerCase()
  items.value = props.fields.filter(field => field.toLowerCase().includes(lower))
    .slice(0, 12).map(field => ({ label: field, insert: field, kind: 'field' }))
}

function select(item: Item) {
  close()
  const { start, end } = searchTokenAt(text.value, input.value?.selectionStart ?? text.value.length)
  const after = text.value.slice(end)
  const insert = item.insert + (item.kind === 'value' && !/^\s/.test(after) ? ' ' : '')
  text.value = text.value.slice(0, start) + insert + after
  nextTick(() => {
    input.value?.focus()
    input.value?.setSelectionRange(start + insert.length, start + insert.length)
    if (props.offerFields && item.kind !== 'value') schedule()
  })
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing) return
  const key = event.key
  if (key === 'Tab' && !text.value.trim()) return
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End') {
    schedule()
    return
  }
  if (!items.value.length) {
    if (key === 'Enter') {
      event.preventDefault()
      close()
      emit('run')
    }
    return
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    index.value = Math.max(0, Math.min(items.value.length - 1, index.value + (key === 'ArrowDown' ? 1 : -1)))
    nextTick(() => dropdown.value?.children[index.value]?.scrollIntoView({ block: 'nearest' }))
  } else if (key === 'Enter' || (key === 'Tab' && !event.shiftKey)) {
    event.preventDefault()
    select(items.value[index.value]!)
  } else if (key === 'Escape') {
    event.stopPropagation()
    close()
  }
}
</script>

<template>
  <div class="search-bar">
    <span class="search-prompt mono" aria-hidden="true">{{ prompt ?? '$' }}</span>
    <slot name="input">
      <component :is="wrap ? 'textarea' : 'input'" ref="input" :value="text" :rows="wrap ? 1 : undefined"
        class="search-input" :aria-label="label" :placeholder="placeholder"
        autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-haspopup="listbox"
        :aria-controls="items.length ? id : undefined" :aria-activedescendant="items.length ? `${id}-${index}` : undefined"
        @input="onInput" @focus="schedule" @click="schedule" @keydown="keydown" @blur="close" />
    </slot>
    <slot />
    <div v-if="items.length" :id="id" ref="dropdown" class="ac-dropdown" role="listbox" :aria-label="label">
      <div v-for="(item, i) in items" :id="`${id}-${i}`" :key="i" role="option"
        class="ac-item" :class="{ 'ac-active': index === i, ['ac-kind-' + item.kind]: true }"
        :aria-label="item.label" :aria-selected="index === i"
        @pointerdown.prevent @click="select(item)" @mouseenter="index = i">
        <span class="ac-kind-badge mono">{{ item.kind === 'value' ? 'val' : item.kind }}</span>
        <span class="ac-label mono">{{ item.label }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.search-bar {
  display: flex;
  align-items: center;
  position: relative;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--r-md);
  padding: 0 var(--sp-3);
  transition: border-color 140ms ease, box-shadow 140ms ease, background 140ms ease;
}
.search-bar:hover,
.search-bar:focus-within {
  background: var(--bg-raised);
  border-color: var(--accent-muted);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.search-prompt {
  color: var(--amber-muted);
  font-size: 11px;
  margin-right: var(--sp-2);
  user-select: none;
}
.search-input, :slotted(.search-input) {
  min-width: 0;
  flex: 1;
  padding: 10px 0;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
}
.search-input::placeholder { color: var(--text-muted); }
/* The search bar owns the input's focus indicator; buttons keep their own. */
.search-input:focus-visible, :slotted(.search-input:focus-visible) { outline: none; }
@media (forced-colors: active) {
  .search-bar:focus-within { outline: 2px solid Highlight; outline-offset: 2px; }
}
textarea.search-input {
  field-sizing: content;
  resize: vertical;
  max-height: 10lh;
  line-height: 1.5;
  font-variant-ligatures: none;
  background: transparent;
  border: 0;
}
.ac-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  margin-top: 2px;
  background: var(--bg-raised);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
  z-index: 50;
  max-height: 240px;
  overflow-y: auto;
  padding: 3px;
}
.ac-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 5px var(--sp-3);
  border-radius: var(--r-sm);
  cursor: pointer;
  font-size: 11px;
  transition: background 0.06s;
}
.ac-item:hover,
.ac-active {
  background: var(--bg-active);
}
.ac-kind-badge {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 1px 5px;
  border-radius: 2px;
  min-width: 28px;
  text-align: center;
}
.ac-kind-field .ac-kind-badge {
  background: var(--amber-dim);
  color: var(--amber);
}
.ac-kind-op .ac-kind-badge {
  background: rgba(91, 141, 217, 0.12);
  color: #5b8dd9;
}
.ac-kind-value .ac-kind-badge {
  background: var(--ok-dim);
  color: var(--ok);
}
.ac-label {
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
