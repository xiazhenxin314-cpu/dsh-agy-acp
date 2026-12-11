/**
 * Bridge ACP `session/request_permission` onto DSH's native approval seam.
 *
 * P0-09 hardening: every grant this module emits is a SINGLE-SHOT grant. One
 * DSH `allowed-once` decision maps to exactly one ACP `allow_once`, and this
 * module never returns `allow_always` — not for `allowed-once`, and not for
 * Turbo / full-access auto-approval. A persistent grant is a widening the ACP
 * peer would keep after the DSH grant has been consumed, so the conservative
 * refusal is to emit `allow_once` (and, when the peer offers no single-shot
 * allow option at all, to fail closed to a rejection instead of widening).
 *
 * Auto-approval (Turbo) likewise grants ONE request at a time: each request is
 * decided from scratch, so nothing survives as an always-grant.
 *
 * @module dsh-agy-acp/host/approval/permission-bridge
 */
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AgyAcpPluginConfig } from '../config.js';
export declare function setSessionTurboAutoApprove(sessionId: string, enabled: boolean): void;
export declare function getSessionTurboAutoApprove(sessionId: string | undefined | null): boolean | undefined;
export declare function clearSessionTurboAutoApprove(sessionId: string): void;
export interface BridgeAcpPermissionOptions {
    readonly config?: Partial<AgyAcpPluginConfig>;
    readonly turboAutoApprove?: boolean;
}
/**
 * Where the current auto-approval came from. Only `'session-override'` is both
 * per-session and revocable, so it is the only source an operator can switch
 * back off for one running session without touching configuration.
 */
export type TurboSource = 'option' | 'session-override' | 'session-policy' | 'global-config' | 'none';
/**
 * Resolve why auto-approval is in effect for one agent, most specific first.
 * An explicit caller decision (`turboAutoApprove`) wins outright, including an
 * explicit `false` that vetoes every configured source.
 * @param ctx - plugin context (kept for API compatibility with the Stage 1 wiring).
 * @param agent - the ACP-backed agent asking for permission.
 * @param options - caller override plus plugin config.
 * @returns the winning source, or `'none'` when the request must be asked.
 */
export declare function resolveTurboSource(ctx: Context, agent: Agent, options?: BridgeAcpPermissionOptions): TurboSource;
export declare function isTurboActiveForAgent(ctx: Context, agent: Agent, options?: BridgeAcpPermissionOptions): boolean;
/**
 * Bridge one ACP permission request onto DSH's approval seam.
 *
 * Auto-approval short-circuits BEFORE `ctx.approval.request()`: under DSH's
 * `approval/policy: 'never'` the service rejects deterministically, so asking
 * would turn an explicit Turbo / full-access stance into a hard denial. The
 * short-circuit still grants ONE request (`allow_once`), never a persistent grant.
 *
 * All remaining paths fail closed: an absent approval service, a rejected
 * `approval.request()` (for example the pinned service throws when no turn is
 * open, or when either audit append fails), cancellation, and any unknown
 * outcome all end in a rejection or a withdrawn request — never a grant.
 *
 * @param ctx - plugin context carrying the optional `approval` service.
 * @param agent - the ACP-backed agent the decision is made for.
 * @param req - the incoming ACP permission request.
 * @param signal - lifetime of the pending ACP request.
 * @param options - caller override plus plugin config.
 * @returns the ACP response; `selected` carries a `reject_*` option on refusal.
 */
export declare function bridgeAcpPermission(ctx: Context, agent: Agent, req: RequestPermissionRequest, signal: AbortSignal, options?: BridgeAcpPermissionOptions): Promise<RequestPermissionResponse>;
