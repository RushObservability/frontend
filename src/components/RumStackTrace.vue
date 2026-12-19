<script setup lang="ts">
import { computed } from 'vue'
import type { RumStackFrame } from '../types'
import { isAppFrame, parseStackTrace, shortFileName } from '../lib/rumStack'

const props = defineProps<{
  type: string
  message: string
  stack: string
  /** Source-mapped frames; the raw stack is parsed when absent. */
  frames?: RumStackFrame[] | null
}>()

const parsed = computed(() => parseStackTrace(props.stack || ''))
const rows = computed(() => props.frames?.length
  ? props.frames.map(frame => ({ fn: frame.function || '(anonymous)', file: frame.file, line: String(frame.line), col: frame.column ? String(frame.column) : '', source: frame.source_line || '' }))
  : parsed.value.frames.map(frame => ({ ...frame, source: '' })))
</script>

<template>
  <div class="st-console">
    <div class="st-header">
      <span class="st-error-badge">{{ type || 'Error' }}</span>
      <span class="st-error-msg">{{ message || parsed.message }}</span>
    </div>
    <div class="st-frames">
      <template v-for="(frame, index) in rows" :key="index">
        <div class="st-frame" :class="{ 'st-frame-app': isAppFrame(frame.file) }">
          <span class="st-frame-at">at</span>
          <span class="st-frame-fn">{{ frame.fn }}</span>
          <span class="st-frame-loc" :title="frame.file">
            <span class="st-frame-file">{{ shortFileName(frame.file) }}</span><span class="st-frame-sep">:</span><span class="st-frame-line">{{ frame.line }}</span><span v-if="frame.col" class="st-frame-sep">:</span><span v-if="frame.col" class="st-frame-col">{{ frame.col }}</span>
          </span>
        </div>
        <pre v-if="frame.source" class="st-source">{{ frame.source.trim() }}</pre>
      </template>
      <pre v-if="!rows.length && stack" class="st-raw">{{ stack }}</pre>
    </div>
  </div>
</template>

<style scoped src="../styles/components/RumStackTrace.css"></style>
