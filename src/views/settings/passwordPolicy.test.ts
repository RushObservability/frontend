import { expect, it } from 'vitest'
import { passwordChecks } from './passwordPolicy'

const settings = {
  min_length_floor: 12, min_length_ceiling: 256, max_bytes: 1024,
  policy: { min_length: 12, require_uppercase: false, require_lowercase: false, require_digit: false, require_symbol: false },
}

it('counts Unicode characters separately from the UTF-8 byte limit and rejects blank passwords', () => {
  const valid = (value: string) => passwordChecks(value, settings).every(rule => rule.met)
  expect(valid('🔒'.repeat(11))).toBe(false)
  expect(valid('🔒'.repeat(12))).toBe(true)
  expect(valid('🔒'.repeat(256))).toBe(true)
  expect(valid('🔒'.repeat(257))).toBe(false)
  expect(valid(' '.repeat(12))).toBe(false)
})

it('checks only the enabled character requirements', () => {
  const policy = { ...settings.policy, require_uppercase: true, require_digit: true, require_symbol: true }
  const valid = (value: string) => passwordChecks(value, { ...settings, policy }).every(rule => rule.met)
  expect(valid('Ä PASS PHRASE 1!')).toBe(true)
  expect(valid('ä pass phrase 1!')).toBe(false)
  expect(valid('Ä PASS PHRASE  !')).toBe(false)
  expect(valid('Ä PASS PHRASE 1 ')).toBe(false)
})
