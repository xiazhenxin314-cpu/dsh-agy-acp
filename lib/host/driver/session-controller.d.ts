/** Cordis's per-call SessionController context stays on the original receiver. */
import type { Context } from '@deepseek-ai/cordis';
import type { AcpSessionStore } from '../acp/session-store.js';
import type { AcpAgentDriver } from './acp-agent-driver.js';
export declare function installAcpAgentDriver(ctx: Context, driver: AcpAgentDriver, store: AcpSessionStore, strict: boolean, isMirrorChild?: (sessionId: string) => boolean): () => void;
