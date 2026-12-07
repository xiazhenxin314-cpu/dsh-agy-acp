import z from '@deepseek-ai/schemastery'
import {
  ACP_SESSION_MODES,
  type AcpSessionMode,
} from '../shared/constants.js'

export interface VolatileField<T> {
  get(): T
  set(value: T): void
}

export interface AgyAcpPluginConfig {
  /** Path or command name of the Antigravity CLI binary. */
  agyBin: string
  /** Whether Turn-1 lock also freezes intra-family AGY model switching. */
  strictSingleModelLock: boolean
  /** Volatile flag: inject DSH SOUL/MEMORY sections and expose memory_* MCP tools. */
  soulMemoryEnabled: VolatileField<boolean>
  /** Volatile flag: default Cordis Dev Toolbox toggle state for new AGY sessions. */
  cordisDefaultEnabled: VolatileField<boolean>
  /** Volatile flag: expose native present deliverable tool via MCP. */
  presentEnabled: VolatileField<boolean>
  /** Volatile flag: forward DSH workspace instructions (AGENTS.md/CLAUDE.md) to AGY ACP. */
  forwardWorkspaceInstructions: VolatileField<boolean>
  /** Volatile default Antigravity ACP permission mode ('default' | 'accept-edits' | 'plan'). */
  acpPermissionMode: VolatileField<AcpSessionMode>
  /** Volatile flag: auto-approve ACP session/request_permission per session (Turbo mode). */
  turboAutoApprove: VolatileField<boolean>
  /** Volatile JSON-serialized last selected DSH model + reasoning effort. */
  lastDshSelection: VolatileField<string>
  /** Volatile JSON-serialized last selected Antigravity ACP model + reasoning effort. */
  lastAgySelection: VolatileField<string>
  /** Volatile flag: hide Hero Agent Preset selector while AGY ACP is active. */
  hideHeroPresetInAgy: VolatileField<boolean>
  /** Volatile flag: filter sidebar session rows by active engine family (DSH vs AGY). */
  filterSidebarByEngine: VolatileField<boolean>
  /** Volatile local remark/label for the active Antigravity account. */
  accountRemark: VolatileField<string>
  /** Volatile persisted email captured from official `agy acp --login` output. */
  accountEmail: VolatileField<string>
}

export const Config = z.object({
  agyBin: z.string().default('agy').description('Antigravity CLI command or path.'),
  strictSingleModelLock: z
    .boolean()
    .default(false)
    .description('Lock even intra-family model switches after Turn 1 when true.'),
  soulMemoryEnabled: z
    .boolean()
    .default(true)
    .volatile()
    .description('Inject active DSH SOUL/MEMORY context and expose memory_* MCP tools.'),
  cordisDefaultEnabled: z
    .boolean()
    .default(false)
    .volatile()
    .description('Default Cordis Dev Toolbox toggle state for new AGY ACP sessions.'),
  presentEnabled: z
    .boolean()
    .default(true)
    .volatile()
    .description('Expose the native DSH present deliverable tool over MCP.'),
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
}) as unknown as z<AgyAcpPluginConfig>
