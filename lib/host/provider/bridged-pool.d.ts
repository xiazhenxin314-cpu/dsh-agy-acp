import type { Context } from '@deepseek-ai/cordis';
import type { AgyBridgedModelRef } from '../../shared/contracts.js';
import { AcpAgentLink } from '../acp/agent-link.js';
import type { GeminiLoopbackServer } from './loopback-server.js';
import type { TranslationTarget } from './gemini-translator.js';
export declare class BridgedAcpPool {
    private readonly ctx;
    private readonly loopback;
    private readonly getAgyBin;
    private readonly resolveTarget;
    private readonly entries;
    private readonly disposeController;
    private disposed;
    constructor(ctx: Context, loopback: GeminiLoopbackServer, getAgyBin: () => string, resolveTarget: (ref: AgyBridgedModelRef, explicitEffort: string | undefined) => Promise<TranslationTarget>);
    ensureLink(ref: AgyBridgedModelRef, explicitEffort: string | undefined, signal?: AbortSignal): Promise<AcpAgentLink>;
    dispose(): Promise<void>;
}
