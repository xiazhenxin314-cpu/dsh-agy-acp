import { AGY_PROVIDER_ID } from './constants.js'

export type RuntimeFamily = 'dsh' | 'agy-acp'

/** Classify any provider string into its runtime family for Turn-1 locking. */
export function familyOfProvider(provider: string | undefined | null): RuntimeFamily {
  return provider === AGY_PROVIDER_ID ? 'agy-acp' : 'dsh'
}

/** Check whether two providers belong to the same runtime family. */
export function isSameRuntimeFamily(a: string | undefined | null, b: string | undefined | null): boolean {
  return familyOfProvider(a) === familyOfProvider(b)
}
