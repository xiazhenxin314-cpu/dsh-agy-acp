import { AGY_PROVIDER_ID } from './constants.js';
/** Classify any provider string into its runtime family for Turn-1 locking. */
export function familyOfProvider(provider) {
    return provider === AGY_PROVIDER_ID ? 'agy-acp' : 'dsh';
}
/** Check whether two providers belong to the same runtime family. */
export function isSameRuntimeFamily(a, b) {
    return familyOfProvider(a) === familyOfProvider(b);
}
//# sourceMappingURL=family.js.map