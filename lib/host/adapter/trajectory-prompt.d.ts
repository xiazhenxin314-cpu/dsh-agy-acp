/**
 * Shapes the DSH-owned prompt an Antigravity (`agy-acp`) turn forwards:
 * 1. Delegates bridged section assembly (`dsh:soul`, `dsh:memory`, custom `.md`,
 *    `dsh:mcp-tools`, adapter guidance) to the active `@xiaoxia/dsh-agy-acp/bridge`
 *    runtime so Core has zero hardcoded third-party plugin knowledge.
 * 2. Filters `contexts` by name to drop unbridged DSH host-internal entries and
 *    unbridged `dsh-*` plugin runtime contexts while honoring active bridge
 *    adapter exemptions (`exemptRuntimePrefixes`).
 * 3. Guarantees AGY's built-in system prompt remains strictly at position 0.
 *
 * @module host/adapter/trajectory-prompt
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContextSnapshotSection } from '@deepseek-ai/dsh-llm';
import type { AssembledContext, AssembledSection } from '@deepseek-ai/dsh-system-prompt';
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js';
export declare function filterAntigravityRuntimeContexts(contexts: readonly AssembledContext[], exemptPrefixes?: readonly string[]): AssembledContext[];
/** What one ACP turn forwards in `_meta.antigravity.systemPrompt.append`, as recorded. */
export interface AcpSystemPromptAssembly {
    readonly append: string;
    readonly sections: readonly AssembledSection[];
    readonly forwardedTools: readonly McpBridgeToolDescriptor[];
    readonly renderedContexts: readonly ContextSnapshotSection[];
    readonly forwardedContexts: readonly string[];
    readonly sectionNames: readonly string[];
}
/**
 * Assemble the DSH-owned system prompt for one standalone ACP turn.
 *
 * When `@xiaoxia/dsh-agy-acp/bridge` is inactive or faults, degrades cleanly
 * to zero bridged tools / zero appended sections without failing the turn.
 */
export declare function assembleAcpSystemPrompt(ctx: Context, agent: Agent, signal: AbortSignal | undefined): Promise<AcpSystemPromptAssembly>;
