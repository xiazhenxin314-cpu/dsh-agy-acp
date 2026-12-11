import { type AcpCommandBridgeDeps } from './command-helpers.js';
export { clearSessionCommandState, getSessionDesiredAcpMode, mapAgyCommandsToSkillEntries, setSessionDesiredAcpMode, type AcpCommandBridgeDeps, } from './command-helpers.js';
/** Result of one agent-scoped command registration batch. */
export interface ScopedRegistration {
    readonly ok: boolean;
    readonly disposers: Array<() => void>;
}
export declare function installAcpCommandBridge(deps: AcpCommandBridgeDeps): () => void;
