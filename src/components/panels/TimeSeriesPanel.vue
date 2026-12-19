<script setup lang="ts">
import PanelCard from '../PanelCard.vue'
import TimeseriesWidget from '../widgets/TimeseriesWidget.vue'
import type { TimeDomain } from '../../types'
import type { TimeSeriesPanelProps } from './types'

defineEmits<{ rangeSelect: [range: TimeDomain] }>()

const props = withDefaults(defineProps<TimeSeriesPanelProps>(), {
  buckets: () => [],
  series: undefined,
  fill: null,
  deploys: () => [],
  thresholds: () => [],
  showChartWhenEmpty: false,
  unit: '',
  seriesName: 'value',
  description: '',
  caption: '',
  sourceLabel: '',
  rangeLabel: '',
  loading: false,
  error: null,
  emptyTitle: 'No time-series data',
  emptyMessage: "Try a wider time range or adjust this panel's query.",
})

const hasData = () => Boolean(
  props.showChartWhenEmpty
  || props.thresholds.length
  || props.series?.some(series => series.points.length)
  || props.buckets.length,
)
</script>

<template>
  <PanelCard
    :title="title"
    :description="description"
    :caption="caption"
    :source-label="sourceLabel"
    :range-label="rangeLabel"
    :loading="loading"
    :error="error"
    :empty="!loading && !error && !hasData()"
    :empty-title="emptyTitle"
    :empty-message="emptyMessage"
    variant="chart"
  >
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.summary" #summary><slot name="summary" /></template>
    <slot v-if="$slots.default" />
    <TimeseriesWidget
      v-else
      :buckets="buckets"
      :series="series"
      :zoomable="zoomable"
      @range-select="$emit('rangeSelect', $event)"
      :legend-mode="legendMode"
      :display-mode="displayMode"
      :fill="fill"
      :bucket-seconds="bucketSeconds"
      :time-domain="timeDomain"
      :deploys="deploys"
      :thresholds="thresholds"
      :unit="unit"
      :series-name="seriesName"
      :linked-readout="linkedReadout"
      :truncated="truncated"
    />
    <slot name="details" />
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </PanelCard>
</template>
