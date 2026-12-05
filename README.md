# Antigravity ACP for DeepSeek Harness

Integrates the local Antigravity CLI (`agy acp`) as a native DeepSeek Harness (DSH) model provider with full trajectory and tool-card projection, a strict Turn-1 DSH/AGY model-family hard gate, independent DSH/AGY themes, loopback MCP submodules, and a dedicated AGY ACP Settings page.

## Key Features

- **Native DSH Trajectory & Tool Cards**: Streams AGY reasoning (`thinkingDetail`), assistant text, and live proxy tool cards (`acp_read`, `acp_edit`, `acp_execute`, `acp_search`, `acp_fetch`, `acp_think`, `acp_other`) directly into DSH's conversation and trajectory views without executing tools locally.
- **Turn-1 DSH <-> AGY Hard Gate & Model Isolation**: Before the first prompt is sent, toggle freely between DeepSeek Harness (blue whale) and Antigravity ACP (four-color Gemini sparkle) from the top-left switch. Once Turn 1 begins, the session's runtime family is locked on the Host (projection + `selectModel` RPC guard + `agent/pre-step` backstop). The composer model selector strictly isolates AGY models (and hides DSH-only options like Agent Teams) in AGY mode, while keeping DSH models and Agent Teams intact in DSH mode.
- **Dual-Engine Visuals & Independent Skins**: DSH and AGY each persist their own theme preset (`DSH Native`, `Gemini Optical`, `Prism Titanium`, `Editorial Warm`). In AGY mode, the blank Hero presents a Gemini optical aurora stage, chromatic display title, flowing prismatic composer border, and optional Hero Agent Preset auto-hide.
- **Sidebar Engine Icons & Filtering**: Marks every conversation with its engine icon (blue whale vs Gemini sparkle) and optionally filters sidebar sessions to match the active top-left toggle.
- **Subpath MCP Modules (`./memory`, `./cordis`, `./present`)**: Modular sub-plugins under the same package inject per-`DSH_HOME` SOUL/MEMORY context and expose whitelisted `memory_*`, Cordis toolbox (`cordis_inspect`, `plugin_manager`, `plugin_market`; strictly excluding `run_code`), and `present` deliverable tools over an authenticated loopback HTTP+SSE MCP bridge.
- **Dedicated `AGY ACP` Settings Tab**: View Google AI plan tier, Gemini model quota buckets, local account remark, one-click browser Google sign-in with authorization-code paste (no SSH required), sign-out, module switches, and per-engine appearance settings.

## Requirements & Boundaries

- Requires a local `agy` binary (`>= 1.5.16` recommended) signed in on the host machine.
- Per Antigravity ACP client allowlist rules, custom clients expose Gemini models available to your local `agy` account.
- Zero host patches, zero binary patches, and zero modification to DSH core packages.
