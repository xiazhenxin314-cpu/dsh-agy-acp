/**
 * `@xiaoxia/dsh-agy-acp/provider` subpath plugin — "Antigravity ACP DSH 模型桥接".
 *
 * Bridges allowlisted DSH `ctx.llm` (`dsh-llm-pi-ai` / any registered DSH LLM)
 * models into `agy acp` via an isolated `GOOGLE_GEMINI_BASE_URL` loopback server
 * and official `gemini-api-key` authentication — zero binary patching, zero
 * OAuth extraction, zero duplicate provider configs.
 *
 * @module host/provider
 */
import type { Context } from '@deepseek-ai/cordis';
import { ProviderConfig, type AgyProviderPluginConfig } from './provider-config.js';
export { ProviderConfig as Config };
export declare const name = "agy-acp-provider";
export declare function apply(ctx: Context, config: AgyProviderPluginConfig): void;
