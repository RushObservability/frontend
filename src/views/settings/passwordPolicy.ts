import type { PasswordPolicySettings } from '../../composables/useApi'

export const characterRules = [
  { key: 'require_uppercase', label: 'Uppercase letter', pattern: /\p{Uppercase}/u },
  { key: 'require_lowercase', label: 'Lowercase letter', pattern: /\p{Lowercase}/u },
  { key: 'require_digit', label: 'Digit (0–9)', pattern: /[0-9]/ },
  { key: 'require_symbol', label: 'ASCII symbol such as !, # or @', pattern: /[!-/:-@\x5b-\x60{-~]/ },
] as const

export function passwordChecks(value: string, settings: PasswordPolicySettings) {
  const { policy, max_bytes } = settings
  return [
    { label: `At least ${policy.min_length} characters`, met: [...value].length >= policy.min_length },
    ...characterRules.filter(rule => policy[rule.key]).map(rule => ({
      label: rule.label, met: rule.pattern.test(value),
    })),
    { label: 'At least one non-space character', met: /\P{White_Space}/u.test(value) },
    { label: `At most ${max_bytes.toLocaleString('en-US')} UTF-8 bytes`, met: new TextEncoder().encode(value).length <= max_bytes },
  ]
}
