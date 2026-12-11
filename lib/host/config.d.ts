import z from '@deepseek-ai/schemastery';
import { type AcpSessionMode } from '../shared/constants.js';
export interface VolatileField<T> {
    get(): T;
    set(value: T): void;
}
export interface AgyAcpPluginConfig {
    /** Path or command name of the Antigravity CLI binary. */
    agyBin: string;
    /** Whether Turn-1 lock also freezes intra-family AGY model switching. */
    strictSingleModelLock: boolean;
    /** Volatile flag: forward DSH workspace instructions (AGENTS.md/CLAUDE.md) to AGY ACP. */
    forwardWorkspaceInstructions: VolatileField<boolean>;
    /** Volatile default Antigravity ACP permission mode ('default' | 'accept-edits' | 'plan'). */
    acpPermissionMode: VolatileField<AcpSessionMode>;
    /** Volatile flag: auto-approve ACP session/request_permission per session (Turbo mode). */
    turboAutoApprove: VolatileField<boolean>;
    /** Volatile JSON-serialized last selected DSH model + reasoning effort. */
    lastDshSelection: VolatileField<string>;
    /** Volatile JSON-serialized last selected Antigravity ACP model + reasoning effort. */
    lastAgySelection: VolatileField<string>;
    /** Volatile flag: hide Hero Agent Preset selector while AGY ACP is active. */
    hideHeroPresetInAgy: VolatileField<boolean>;
    /** Volatile flag: filter sidebar session rows by active engine family (DSH vs AGY). */
    filterSidebarByEngine: VolatileField<boolean>;
    /** Volatile local remark/label for the active Antigravity account. */
    accountRemark: VolatileField<string>;
    /** Volatile persisted email captured from official `agy acp --login` output. */
    accountEmail: VolatileField<string>;
}
export declare const Config: z<AgyAcpPluginConfig>;
