import type { ServiceOverview, ServiceSignals } from '../../src/types'

export function serviceDetail() {
  const signals: ServiceSignals = {
    monitors: { total: 2, alerting: 0, warning: 0 },
    slos: { total: 1, breaching: 0 },
    anomaly_rules: { total: 3, firing: 0 },
  }
  const overview: ServiceOverview = {
    latency_histogram: { buckets: [{ exp: 6, count: 120 }], total: 120, p50_ms: 70, p95_ms: 80, p99_ms: 100 },
    time_breakdown: {
      service_name: 'payments', minutes: 60, request_count: 120, wall_time_ms: 8400,
      application_time_ms: 7200, database_time_ms: 1200, database_call_time_ms: 1200, database_calls: 42, databases: [],
    },
    time_breakdown_timeseries: {
      service_name: 'payments', minutes: 60, interval: '1m',
      buckets: [{
        bucket: new Date(Date.now() - 60_000).toISOString(), request_count: 120, wall_time_ms: 70,
        application_time_ms: 60, database_time_ms: 10, database_calls: 42,
      }],
    },
    endpoints: { mode: 'server', endpoints: [
      { endpoint: 'POST /pay', method: 'POST', path: '/pay', req: 120, errors: 6, p50_ms: 70, p95_ms: 80, p99_ms: 100 },
    ] },
    endpoint_errors: { mode: 'endpoint', groups: [
      { key: '503 POST /pay', status_code: 503, path: '/pay', method: 'POST', severity: '', example: '', count: 6, last_seen: new Date().toISOString() },
    ] },
    meta: { partial: false },
  }
  return { signals, overview }
}
