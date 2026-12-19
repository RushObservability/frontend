import type { LocationQueryRaw } from 'vue-router'
import { containsSensitiveMaterial } from '../composables/storageScope'

export function canShareQuery(params: LocationQueryRaw): boolean {
  return !containsSensitiveMaterial(params)
}

/** Keep safe navigation preferences while leaving credential-bearing state in memory. */
export function publicQueryParams(params: LocationQueryRaw): LocationQueryRaw {
  return Object.fromEntries(Object.entries(params).filter(([key, value]) =>
    !containsSensitiveMaterial({ [key]: value }),
  ))
}
