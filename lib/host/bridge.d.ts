/**
 * `@xiaoxia/dsh-agy-acp/bridge` subpath plugin — "Antigravity ACP 工具与上下文桥接".
 *
 * Consolidates the 4 legacy bridge submodules (`memory`, `cordis`, `present`,
 * `image-gen`) into one self-contained Cordis sub-plugin with:
 * - Three-tier tool discovery (Cordis suite, non-PTC presets, third-party pool)
 * - Self-contained third-party adapters with runtime presence probing & single-boundary fault isolation
 * - Per-`$DSH_HOME` unified context composition (`order`-sorted `.md` + plugin sections)
 * - Owner-only `/api/agy-acp-bridge/*` settings API
 *
 * @module host/bridge
 */
import type { Context } from '@deepseek-ai/cordis';
import { type BridgeHostContract } from './bridge-host.js';
import { AdapterSupervisor, type ThirdPartyBridgeAdapter } from './bridge/adapter-contract.js';
import { BridgeConfigStore } from './bridge/config-store.js';
export declare const name = "agy-acp-bridge";
export declare function createBridgeRuntime(ctx: Context, store: BridgeConfigStore, adapters: readonly ThirdPartyBridgeAdapter[], supervisor: AdapterSupervisor): BridgeHostContract;
export declare function apply(ctx: Context): void;
