/**
 * Config owned by the `./provider` subpath plugin ("Antigravity ACP DSH 模型桥接").
 * Stores only the user-selected allowlist of existing DSH `ctx.llm` models;
 * never duplicates provider credentials, base URLs, or model catalogs.
 *
 * @module host/provider-config
 */
import z from '@deepseek-ai/schemastery';
import type { AgyBridgedModelRef } from '../shared/contracts.js';
import type { VolatileField } from './config.js';
export interface AgyProviderPluginConfig {
    /** Volatile allowlist of existing DSH `{ provider, model }` entries bridged into AGY ACP. */
    enabledModels: VolatileField<AgyBridgedModelRef[]>;
}
export declare const ProviderConfig: z<AgyProviderPluginConfig>;
export interface ProviderConfigEditor {
    edit(entry: unknown, fn: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
}
export interface ProviderWriteResult {
    readonly status: 200 | 400 | 409 | 500;
    readonly enabledModels?: readonly AgyBridgedModelRef[];
    readonly error?: string;
}
export interface ProviderConfigWriter {
    snapshot(): readonly AgyBridgedModelRef[];
    write(payload: Record<string, unknown>): Promise<ProviderWriteResult>;
}
/** Deduplicate and validate allowlist entries; returns null on malformed payload. */
export declare function parseEnabledModelsInput(raw: unknown): readonly AgyBridgedModelRef[] | null;
export declare function readProviderEnabledModels(config: AgyProviderPluginConfig): readonly AgyBridgedModelRef[];
export declare function createProviderWriter(deps: {
    readonly config: AgyProviderPluginConfig;
    readonly getEntry: () => unknown;
    readonly getEditor: () => ProviderConfigEditor | undefined;
}): ProviderConfigWriter;
