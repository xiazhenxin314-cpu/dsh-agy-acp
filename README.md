# Antigravity ACP for DeepSeek Harness

Integrates the local Antigravity CLI (`agy acp`) as a native DeepSeek Harness (DSH) model provider with full trajectory & tool-card projection, a strict Turn-1 DSH/AGY model-family hard gate, multi-preset frontend themes, and a top-left Deep Blue -> Neon engine switch.

## Key Features

- **Native DSH Trajectory & Tool Cards**: Streams AGY reasoning (`thinkingDetail`), assistant text, and live proxy tool calls (`acp_read`, `acp_edit`, `acp_execute`, `acp_search`, `acp_fetch`, `acp_think`, `acp_other`) directly into DSH's conversation and Trajectory view without executing tools locally.
- **Turn-1 DSH <-> AGY Hard Gate**: Before the first prompt is sent, you can freely toggle between DSH and AGY ACP. Once Turn 1 begins, the session's runtime family is locked both on the Host (projection + `selectModel` RPC guard + `agent/pre-step` backstop) and in the UI (offering a one-click new session on the other engine).
- **Top-Left Engine Toggle & Multi-Theme Engine**: Places a compact Deep Blue -> Neon switch directly beneath New Session (`sidebar.session.action`), paired with a 1-click theme switcher (`Gemini Optical`, `Prism Titanium`, `Editorial Warm`, and `DSH Native`) that auto-links in AGY mode while remaining manually overridable at any time.

## Requirements & Boundaries

- Requires a local `agy` binary (`>= 1.5.16` recommended) signed in on the host machine.
- Per Antigravity ACP client allowlist rules, custom clients expose Gemini models available to your local `agy` account.
- Zero host patches, zero binary patches, and zero modification to DSH core packages.
