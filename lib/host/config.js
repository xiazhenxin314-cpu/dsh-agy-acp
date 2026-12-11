import z from '@deepseek-ai/schemastery';
import { ACP_SESSION_MODES, } from '../shared/constants.js';
export const Config = z.object({
    agyBin: z.string().default('agy').description('Antigravity CLI command or path.'),
    strictSingleModelLock: z
        .boolean()
        .default(false)
        .description('Lock even intra-family model switches after Turn 1 when true.'),
    forwardWorkspaceInstructions: z
        .boolean()
        .default(true)
        .volatile()
        .description('Forward DSH workspace instructions (AGENTS.md / CLAUDE.md) to Antigravity ACP.'),
    acpPermissionMode: z
        .union([...ACP_SESSION_MODES])
        .default('default')
        .volatile()
        .description('Default Antigravity ACP permission mode (default, accept-edits, or plan).'),
    turboAutoApprove: z
        .boolean()
        .default(false)
        .volatile()
        .description('Auto-approve ACP tool permission requests per session (Turbo mode) without global CLI skip-permissions.'),
    lastDshSelection: z
        .string()
        .default('')
        .volatile()
        .description('Persisted JSON snapshot of the last selected DeepSeek Harness model and reasoning effort.'),
    lastAgySelection: z
        .string()
        .default('')
        .volatile()
        .description('Persisted JSON snapshot of the last selected Antigravity ACP model and reasoning effort.'),
    hideHeroPresetInAgy: z
        .boolean()
        .default(true)
        .volatile()
        .description('Hide the Hero Agent Preset selector when AGY ACP is active.'),
    filterSidebarByEngine: z
        .boolean()
        .default(false)
        .volatile()
        .description('Filter sidebar session rows to match the active DSH or AGY engine.'),
    accountRemark: z
        .string()
        .default('')
        .volatile()
        .description('Local remark or alias for the signed-in Antigravity account.'),
    accountEmail: z
        .string()
        .default('')
        .volatile()
        .description('Email address captured from official agy acp --login output.'),
});
//# sourceMappingURL=config.js.map