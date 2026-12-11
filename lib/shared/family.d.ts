export type RuntimeFamily = 'dsh' | 'agy-acp';
/** Classify any provider string into its runtime family for Turn-1 locking. */
export declare function familyOfProvider(provider: string | undefined | null): RuntimeFamily;
/** Check whether two providers belong to the same runtime family. */
export declare function isSameRuntimeFamily(a: string | undefined | null, b: string | undefined | null): boolean;
