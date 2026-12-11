import type { Context } from '@deepseek-ai/cordis';
import { Config, type AgyAcpPluginConfig } from './config.js';
export { Config };
export declare const name = "agy-acp";
/**
 * Intentionally omits `'llm'`: Antigravity ACP runs as an independent ACP Client
 * via `AcpAgentDriver` and NEVER registers as a raw DSH `ctx.llm` model provider.
 */
export declare const inject: readonly ["agents", "sessionProjections", "storageDomain", "sessionController", "workspaceRegistry", "workingDirectory", "systemPrompt"];
export declare function apply(ctx: Context, config: AgyAcpPluginConfig): Promise<void>;
