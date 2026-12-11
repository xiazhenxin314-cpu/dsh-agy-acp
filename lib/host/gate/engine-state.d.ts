/** Durable engine model, plus a read-only classifier for projection and legacy history. */
import type { Session } from '@deepseek-ai/dsh-session';
import { z } from 'zod';
export declare const ENGINE_RECORD: "plugin:agy-acp/engine";
export declare const engineStateSchema: z.ZodObject<{
    family: z.ZodEnum<{
        "agy-acp": "agy-acp";
        dsh: "dsh";
    }>;
    turnStarted: z.ZodBoolean;
    provider: z.ZodOptional<z.ZodString>;
    model: z.ZodOptional<z.ZodString>;
    reasoningEffort: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export type EngineState = z.infer<typeof engineStateSchema>;
export interface EngineChange {
    readonly engine: EngineState['family'];
    readonly model?: string;
    readonly provider?: string;
    readonly reasoningEffort?: string | null;
}
declare module '@deepseek-ai/dsh-session/types' {
    interface PluginRecordMap {
        'plugin:agy-acp/engine': EngineState;
    }
}
export interface EngineEvent {
    readonly type: string;
    readonly data: unknown;
    readonly ignorable?: true;
}
export type EngineHistory = {
    readonly kind: 'compatible';
    readonly state?: EngineState;
} | {
    readonly kind: 'incompatible-v4' | 'invalid-engine-history';
    readonly state?: never;
};
export declare function readEngineHint(event: EngineEvent): EngineState | undefined;
export declare function publishEngineHint(session: Session, value: EngineState): void;
/**
 * Fold engine events into one view of the session.
 *
 * Evidence is ranked, never "last record wins": an executed `request/header`
 * outranks a started turn, which outranks an unexecuted engine choice. A
 * pending `turnStarted: false` hint (or a durable row built from one) is a
 * desire, so it must never outvote a real turn that ran on the other engine.
 * Only the legacy required session event refuses the log; an ignorable hint the
 * owner cannot read degrades to "no hint" so a damaged record never closes the
 * session itself.
 */
export declare function classifyEngineHistory(events: Iterable<EngineEvent>, warn?: (message: string) => void): EngineHistory;
