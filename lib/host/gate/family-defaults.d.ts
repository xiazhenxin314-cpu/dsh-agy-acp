/**
 * Per-family memory of the last selected model. Pure and durable-strategy free:
 * the host owns persistence through the `persistSelection` callback.
 * @module host/gate/family-defaults
 */
import type { AgyPersistedModelSelection, ModelRouteRef } from '../../shared/contracts.js';
export interface FamilyDefaultTrackerOptions {
    readonly initialDsh?: AgyPersistedModelSelection | null;
    readonly initialAgy?: AgyPersistedModelSelection | null;
    readonly persistSelection?: (family: 'dsh' | 'agy', selection: AgyPersistedModelSelection) => void;
}
export declare class FamilyDefaultTracker {
    private lastDsh;
    private lastAgy;
    private readonly persistSelection?;
    constructor(options?: FamilyDefaultTrackerOptions);
    record(selection: {
        provider: string;
        model: string;
        reasoningEffort?: unknown;
    } | undefined): void;
    getDshDefault(): ModelRouteRef | null;
    getAgyDefault(): ModelRouteRef | null;
}
