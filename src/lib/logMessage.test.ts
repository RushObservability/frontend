import { describe, expect, it } from 'vitest'
import { inspectMessage, jsonTokens } from './logMessage'

describe('log message inspection', () => {
  it('recognizes a collector prefix and keeps payload fields separate from the title and error', () => {
    const line = '2026-12-29T01:42:07.921Z\terror\tinternal/queue_sender.go:57\tExport failed.\t'
    const payload = { error: 'Unauthenticated', dropped: 1503, resource: { 'service.name': 'collector' } }
    expect(inspectMessage(line + JSON.stringify(payload))).toMatchObject({
      title: 'Export failed.', caller: 'internal/queue_sender.go:57', error: 'Unauthenticated',
      fields: { dropped: 1503, resource: payload.resource }, payload: { value: payload },
    })
  })

  it('keeps unrelated text, stack frames, and other message properties intact', () => {
    const text = 'Timeout at worker:19\n  at dispatch (main.js:7)'
    expect(inspectMessage(text).title).toBe(text)
    const { title, fields } = inspectMessage('{"msg":"Payment failed","body":"details","error":{"code":502}}')
    expect(title).toBe('Payment failed')
    expect(fields).toEqual({ body: 'details', error: { code: 502 } })
    expect(inspectMessage('[{"key":false},null,0]').fields).toEqual({ 0: { key: false }, 1: null, 2: 0 })
  })

  it('falls back to readable text for malformed, oversized, and lossy payloads', () => {
    for (const line of ['bad {oops}', '{"id":9007199254740993}', '{"x":1e400}', JSON.stringify(Array(5000).fill(0)), '{"data":"' + 'a'.repeat(270000) + '"}']) {
      const { title, payload } = inspectMessage(line)
      expect(payload).toBeUndefined()
      expect(title).toBe(line)
    }
  })

  it('preserves escaped text and markup as literal tokens', () => {
    const message = JSON.stringify({ text: '<img src=x onerror=alert(1)>', data: ['"quoted"', null, false, -2.3] }, null, 2)
    expect(jsonTokens(message).map(token => token.t).join('')).toBe(message)
  })
})
