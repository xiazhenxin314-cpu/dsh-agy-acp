import z from '@deepseek-ai/schemastery'
import {
  ACP_SESSION_MODES,
  DEFAULT_AGY_AUTO_THEME,
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  THEME_IDS,
  type AcpSessionMode,
  type HeroAsciiCellSize,
  type HeroAsciiColorMode,
  type HeroAsciiLayout,
  type ThemePresetId,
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
  /** Volatile UI theme preset for DSH sessions. */
  dshTheme: VolatileField<ThemePresetId>
  /** Volatile UI theme preset for AGY ACP sessions. */
  agyTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy volatile UI theme preset preference. */
  activeTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy auto-link flag. */
  agyAutoLink: VolatileField<boolean>
  /** @deprecated Legacy linked AGY theme. */
  agyAutoTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy manual override flag. */
  manualOverride: VolatileField<boolean>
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
  /** Volatile flag: disable continuous GPU blur/animation effects in Hero & UI. */
  staticVisualMode: VolatileField<boolean>
  /** Volatile flag: enable Gemini Twin-Star ASCII background in Antigravity Hero. */
  heroAsciiEnabled: VolatileField<boolean>
  /** Volatile Gemini ASCII composition layout. */
  heroAsciiLayout: VolatileField<HeroAsciiLayout>
  /** Volatile Gemini ASCII color mode. */
  heroAsciiColorMode: VolatileField<HeroAsciiColorMode>
  /** Volatile Gemini ASCII character grid cell size (12 | 10 | 8). */
  heroAsciiCellSize: VolatileField<HeroAsciiCellSize>
  /** Volatile custom Hero main headline rendered only in Antigravity mode. */
  heroTitle: VolatileField<string>
  /** Volatile custom Hero badge rendered only in Antigravity mode. */
  heroBadge: VolatileField<string>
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
  dshTheme: z
    .union([...THEME_IDS])
    .default('dsh-native')
    .volatile()
    .description('Persisted frontend theme preset for DeepSeek Harness sessions.'),
  agyTheme: z
    .union([...THEME_IDS])
    .default(DEFAULT_AGY_AUTO_THEME)
    .volatile()
    .description('Persisted frontend theme preset for Antigravity ACP sessions.'),
  activeTheme: z
    .union([...THEME_IDS])
    .default('dsh-native')
    .volatile()
    .description('Legacy active frontend theme preset.'),
  agyAutoLink: z
    .boolean()
    .default(true)
    .volatile()
    .description('Legacy auto-link setting.'),
  agyAutoTheme: z
    .union([...THEME_IDS])
    .default(DEFAULT_AGY_AUTO_THEME)
    .volatile()
    .description('Legacy AGY linked theme.'),
  manualOverride: z
    .boolean()
    .default(false)
    .volatile()
    .description('Legacy manual theme override.'),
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
  staticVisualMode: z
    .boolean()
    .default(false)
    .volatile()
    .description('Disable animated/blur Hero effects for 0-GPU static mode.'),
  heroAsciiEnabled: z
    .boolean()
    .default(true)
    .volatile()
    .description('Render Gemini Twin-Star ASCII background in Antigravity Hero.'),
  heroAsciiLayout: z
    .union([...HERO_ASCII_LAYOUTS])
    .default('twins-diagonal')
    .volatile()
    .description('Gemini ASCII Hero composition layout.'),
  heroAsciiColorMode: z
    .union([...HERO_ASCII_COLOR_MODES])
    .default('mono-tint')
    .volatile()
    .description('Gemini ASCII Hero color palette mode.'),
  heroAsciiCellSize: z
    .union([...HERO_ASCII_CELL_SIZES])
    .default(10)
    .volatile()
    .description('Gemini ASCII Hero grid cell size in CSS pixels.'),
  heroTitle: z
    .string()
    .default('')
    .volatile()
    .description('Optional custom Hero title (max 80 chars) used when Antigravity mode is active.'),
  heroBadge: z
    .string()
    .default('')
    .volatile()
    .description('Optional custom Hero badge (max 32 chars) used when Antigravity mode is active.'),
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
