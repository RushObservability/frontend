import type { CountBucket, DeployMarker, TimeDomain, WidgetQueryConfig } from '../../types'
import type { TableWidgetColumn } from '../widgets/table'
import type { PieData, PieStyle, PieCalculation, PieSort } from '../../lib/pie'

export type PanelVariant = 'chart' | 'stat' | 'bar' | 'table'
export type PanelTone = 'default' | 'positive' | 'warning' | 'danger'

export interface PanelFrameProps {
  title: string
  description?: string
  caption?: string
  sourceLabel?: string
  rangeLabel?: string
  loading?: boolean
  error?: string | null
  emptyTitle?: string
  emptyMessage?: string
}

export interface TimeSeriesPanelSeries {
  name: string
  points: [number, number][]
  color?: string
  ref_id?: string
  axis?: 'left' | 'right'
  /** Draw as a line over the bars in stacked-bar mode. */
  barOverlay?: boolean
  legendValue?: number
  lineStyle?: 'solid' | 'dashed'
  opacity?: number
}

export interface TimeSeriesPanelProps extends PanelFrameProps {
  zoomable?: boolean
  legendMode?: 'list' | 'table'
  displayMode?: 'lines' | 'stacked-lines' | 'stacked-bars'
  /** Shade the area between each line and the zero baseline. */
  fill?: boolean | null
  /** Width of each bar's time bucket, in seconds. */
  bucketSeconds?: number
  buckets?: CountBucket[]
  series?: TimeSeriesPanelSeries[]
  timeDomain?: TimeDomain
  deploys?: DeployMarker[]
  thresholds?: Array<{ value: number; color: string; label: string }>
  /** Keep the chart canvas visible without samples, useful while configuring reference lines. */
  showChartWhenEmpty?: boolean
  unit?: string
  seriesName?: string
  linkedReadout?: boolean
  /** The server kept only its top groups. */
  truncated?: boolean
}

export interface HeatmapPanelProps extends PanelFrameProps {
  series?: TimeSeriesPanelSeries[]
  timeDomain?: TimeDomain
  unit?: string
  /** The server kept only its top groups. */
  truncated?: boolean
}

export interface StatPanelProps extends PanelFrameProps {
  value?: number
  label?: string
  unit?: string
  tone?: PanelTone
  precision?: number
}

export interface BarPanelProps extends PanelFrameProps {
  groups?: Array<{ key: string; count: number }>
}

export interface PiePanelProps extends PanelFrameProps {
  data?: PieData
  pieStyle?: PieStyle
  calculation?: PieCalculation
  sort?: PieSort
  legendPosition?: 'right' | 'bottom'
  unit?: string
}

export interface HistogramPanelProps extends PanelFrameProps {
  bins?: Array<{ key: string; count: number; lower?: number; upper?: number }>
  sampleCount?: number
  markers?: Array<{ position: number; label: string; value?: string; color?: string }>
  minLabel?: string
  maxLabel?: string
  axisUnit?: string
  color?: string
  unit?: string
}

export interface TablePanelProps extends PanelFrameProps {
  rows?: Record<string, unknown>[]
  columns?: TableWidgetColumn[]
}

export type PanelQueryConfig = Pick<WidgetQueryConfig, 'source' | 'queries'>
