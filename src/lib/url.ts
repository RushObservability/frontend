import type { LocationQuery } from 'vue-router'

/**
 * Read a one-time SSO setup token exclusively from a URL fragment.
 * Fragments are not included in browser HTTP requests, proxy logs, or Referer
 * headers. Requiring the leading `#` also prevents callers from accidentally
 * passing a query string to this credential parser.
 */
export function setupTokenFromFragment(hash: string): string {
  if (!hash.startsWith('#')) return ''
  return new URLSearchParams(hash.slice(1)).get('token') || ''
}

/** Return a query object without mutating the router's current query state. */
export function withoutQueryParameter(query: LocationQuery, parameter: string): LocationQuery {
  const next = { ...query }
  delete next[parameter]
  return next
}

/** Encode an untrusted value for one URL path segment. */
export function encodePathSegment(value: string | number): string {
  const segment = String(value)
  if (segment === '.' || segment === '..') {
    throw new TypeError('Relative URL path segments are not allowed.')
  }
  return encodeURIComponent(segment)
}

/**
 * Parse a comma- or newline-separated list of browser origins
 * (`scheme://host[:port]`). Returns the normalized origins, or the first entry
 * that is not an origin so the form can point at it.
 */
export function parseAllowedOrigins(raw: string): { origins: string[]; invalid: string | null } {
  const origins: string[] = []
  for (const entry of raw.split(/[\n,]/).map(value => value.trim()).filter(Boolean)) {
    let origin = ''
    try {
      const url = new URL(entry)
      // An origin has no path, query or fragment; a single trailing slash is tolerated.
      if (/^https?:$/.test(url.protocol) && url.pathname === '/' && !url.search && !url.hash && !url.username) origin = url.origin
    } catch { /* invalid below */ }
    if (!origin) return { origins: [], invalid: entry }
    if (!origins.includes(origin)) origins.push(origin)
  }
  return { origins, invalid: null }
}
