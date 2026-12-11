import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection';
import { AGY_PROJECTION_KEY } from '../../shared/constants.js';
import type { AgyRuntimeProjectionView } from '../../shared/contracts.js';
import { type RuntimeFamily } from '../../shared/family.js';
export interface AgyRuntimeProjectionState {
    readonly sessionId?: string;
    readonly locked: boolean;
    readonly turnStarted: boolean;
    readonly family: RuntimeFamily | null;
    readonly lockedProvider: string | null;
    readonly lockedModel: string | null;
    readonly lockedReasoningEffort: string | null;
    readonly pendingProvider: string | null;
    readonly pendingModel: string | null;
    readonly pendingReasoningEffort: string | null;
}
declare module '@deepseek-ai/dsh-session-projection/types' {
    interface SessionProjectionMap {
        [AGY_PROJECTION_KEY]: AgyRuntimeProjectionView;
    }
}
/**
 * UI-only fold over DSH SessionEvents (typed engine hints plus
 * `model/selection`, `turn/start`, `request/header`, `user/message`).
 * Once Turn 1 begins, `locked` becomes `true` and `family` permanently binds
 * to `'dsh'` or `'agy-acp'` for the lifetime of the session.
 */
export declare function createAgyRuntimeProjectionDefinition(getStrictSingleModelLock: () => boolean, getCordisDefault?: () => boolean, onAgySessionObserved?: (sessionId: string) => void): Required<ProjectionDefinition<typeof AGY_PROJECTION_KEY, AgyRuntimeProjectionState>>;
