import { describe, expect, it } from 'vitest'
import { encodePathSegment, parseAllowedOrigins, setupTokenFromFragment, withoutQueryParameter } from './url'

describe('setupTokenFromFragment', () => {
  it('accepts setup tokens from a URL fragment', () => {
    expect(setupTokenFromFragment('#token=one-time-secret')).toBe('one-time-secret')
  })

  it('never accepts a query-string token', () => {
    expect(setupTokenFromFragment('?token=legacy-secret')).toBe('')
    expect(setupTokenFromFragment('token=legacy-secret')).toBe('')
    expect(setupTokenFromFragment('')).toBe('')
  })
})

describe('withoutQueryParameter', () => {
  it('removes only the requested parameter', () => {
    const query = { token: 'one-time-secret', provider: 'okta', keep: ['a', 'b'] }
    expect(withoutQueryParameter(query, 'token')).toEqual({ provider: 'okta', keep: ['a', 'b'] })
    expect(query).toEqual({ token: 'one-time-secret', provider: 'okta', keep: ['a', 'b'] })
  })

  it('is safe when the parameter is absent', () => {
    expect(withoutQueryParameter({ provider: 'okta' }, 'token')).toEqual({ provider: 'okta' })
  })
})

describe('encodePathSegment', () => {
  it.each([
    ['request/with spaces', 'request%2Fwith%20spaces'],
    ['rule?active=true', 'rule%3Factive%3Dtrue'],
    ['trace#span', 'trace%23span'],
    ['café', 'caf%C3%A9'],
    [42, '42'],
  ])('encodes %s as one path segment', (input, expected) => {
    expect(encodePathSegment(input)).toBe(expected)
  })

  it.each(['.', '..'])('rejects the relative segment %s', segment => {
    expect(() => encodePathSegment(segment)).toThrow('Relative URL path segments')
  })
})

describe('parseAllowedOrigins', () => {
  it('normalizes exact origins and drops duplicates', () => {
    expect(parseAllowedOrigins('https://shop.example.com/, http://localhost:5173\nhttps://shop.example.com')).toEqual({
      origins: ['https://shop.example.com', 'http://localhost:5173'],
      invalid: null,
    })
    expect(parseAllowedOrigins('  ')).toEqual({ origins: [], invalid: null })
  })

  it('rejects entries that are not a bare origin', () => {
    for (const entry of ['shop.example.com', 'https://shop.example.com/app', 'https://a.example.com?x=1', 'ftp://files.example.com', 'https://user@example.com']) {
      expect(parseAllowedOrigins(`https://ok.example.com, ${entry}`)).toEqual({ origins: [], invalid: entry })
    }
  })
})
