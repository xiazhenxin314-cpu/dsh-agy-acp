/** Shared HTTP JSON helpers, validators, and response builders for `/api/agy-acp/*` routes. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Context } from '@deepseek-ai/cordis';
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection';
import { type AcpSessionMode } from '../../shared/constants.js';
import type { AgyAuthStatus, AgyCommandsSnapshot, AgyConfigSnapshot, ModelRouteRef } from '../../shared/contracts.js';
import type { AgyTelemetryProjectionState } from '../../shared/telemetry-contracts.js';
import type { AgyWorkbenchSnapshot } from '../../shared/workbench-contracts.js';
import type { AgyAuthManager } from '../acp/auth-manager.js';
import type { AgyProcessPool } from '../acp/process-pool.js';
import type { AcpSessionStore } from '../acp/session-store.js';
import type { AgyAcpPluginConfig } from '../config.js';
import type { FamilyDefaultTracker } from '../gate/family-defaults.js';
import type { AgyBrainReader } from '../workbench/brain-reader.js';
export declare const MAX_ACCOUNT_REMARK_LEN = 200;
/** Longest accepted engine, model, provider, or reasoning-effort token. */
export declare const MAX_ENGINE_FIELD_LEN = 200;
/** Longest accepted `sessionId` value. */
export declare const MAX_SESSION_ID_LEN = 200;
/**
 * Owner-only admission shape of a Host Peer: the caller identity is fixed by
 * the connection layer and no wire field can set it. Structural, so the route
 * reader never depends on the full PeerScope.
 */
export interface WebRoutePeer {
    readonly principal?: {
        readonly kind?: string;
    } | undefined;
}
/** Whether this Peer is the local owner; a missing Peer or any other Principal is denied. */
export declare function isOwnerPeer(peer: WebRoutePeer | undefined): boolean;
/**
 * Public message safe to return to the Client or write to a header: strips
 * control characters, bounds the length, and falls back when unusable.
 */
export declare function sanitizeMessage(value: unknown, fallback: string, maxLen?: number): string;
/** Trimmed, bounded, control-free token; `undefined` for anything else. */
export declare function readBoundedToken(value: unknown): string | undefined;
/** Trimmed, bounded, control-free session id; `undefined` for anything else. */
export declare function readSessionId(value: unknown): string | undefined;
/** Read one JSON object body, answering the public 400 when the shape is wrong. */
export declare function readJsonRecord(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined>;
/**
 * Config flags shared by the status payload and the POST /config response.
 * Theme and Hero copy settings belong to the ./themes entry and never appear here.
 */
export declare function readSharedConfigFields(deps: ApiRouteDeps): {
    cordisDefaultEnabled: boolean;
    forwardWorkspaceInstructions: boolean;
    acpPermissionMode: "default" | "accept-edits" | "plan";
    turboAutoApprove: boolean;
    hideHeroPresetInAgy: boolean;
    filterSidebarByEngine: boolean;
    accountRemark: string;
};
/** The configured snapshot every config-changing route echoes, never a fixed literal. */
export declare function readConfigSnapshot(deps: ApiRouteDeps): AgyConfigSnapshot;
export declare function resolveFallbackDshSelection(ctx: Context): Promise<ModelRouteRef | null>;
export interface ApiRouteDeps {
    readonly ctx: Context;
    readonly config: AgyAcpPluginConfig;
    readonly pool: AgyProcessPool;
    readonly defaultsTracker: FamilyDefaultTracker;
    readonly authManager?: AgyAuthManager;
    readonly sessionStore?: AcpSessionStore;
    readonly brainReader?: AgyBrainReader;
    readonly getTelemetryProjectionHandle?: () => ProjectionHandle<AgyTelemetryProjectionState> | undefined;
    readonly getDesiredModeForSession?: (sessionId: string) => AcpSessionMode;
    readonly getCommandsSnapshot?: (sessionId: string, signal?: AbortSignal) => Promise<AgyCommandsSnapshot>;
    readonly isSessionLocked?: (sessionId: string) => boolean;
    readonly listAgySessionIds?: () => readonly string[];
    /**
     * Authoritative session lookup plus ownership check for this Peer. Absent or
     * throwing means every session-scoped route fails closed.
     */
    readonly authorizeSession?: (sessionId: string) => Promise<boolean>;
    /**
     * Host-owned engine switch: lock gate, sticky defaults, ACP link sync, and
     * persistence all live in the wiring, never in the route.
     */
    readonly changeSessionEngine?: (sessionId: string, input: SessionEngineInput) => Promise<SessionEngineResult>;
}
/** Validated engine change the route hands to the Host wiring. */
export interface SessionEngineInput {
    readonly engine: 'dsh' | 'agy-acp';
    readonly model?: string;
    readonly provider?: string;
    readonly reasoningEffort?: string | null;
}
/** Outcome the Host wiring reports for one engine change. */
export interface SessionEngineResult {
    readonly status: 200 | 400 | 404 | 409 | 503;
    readonly error?: string;
    /** 'live' when the choice reached a live peer, 'deferred' when only recorded. */
    readonly applied?: 'live' | 'deferred';
}
export declare function sendJson(res: ServerResponse, status: number, body: unknown): void;
export declare function readJsonBody(req: IncomingMessage): Promise<unknown>;
export declare function isPlainRecord(val: unknown): val is Record<string, unknown>;
export declare function isAcpSessionMode(val: unknown): val is AcpSessionMode;
export declare function fallbackAuthStatus(remark: string): AgyAuthStatus;
export declare function emptyWorkbenchSnapshot(sessionId: string, acpSessionId: string | null): AgyWorkbenchSnapshot;
/** Validators for the fields the main entry still owns. */
export declare const CONFIG_ENUM_VALIDATORS: readonly [readonly ["acpPermissionMode", typeof isAcpSessionMode]];
export declare function buildFallbackCommandsSnapshot(deps: ApiRouteDeps, sessionId: string): AgyCommandsSnapshot;
