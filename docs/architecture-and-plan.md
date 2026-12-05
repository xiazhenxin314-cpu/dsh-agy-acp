# `@xiaoxia/dsh-agy-acp` 详细架构设计与分阶段实施规划

> 本文档为方案一的完整技术设计与实施蓝图。所有 DSH 宿主与客户端接口均在 `~/deepseek-harness`（`0.2.3-alpha.3` @ `841f76d3c51966375ebed9b25512ebce4ac02079`）完成源码级核实；严禁打宿主补丁、严禁打 `agy` 二进制补丁、严禁复制 `refer/obsidian-prism`（GPL-3.0-only）CSS 代码、严禁接触 `05-子代理接入/dsh-sidebar-agy`。

---

## 0. Decision Lock Summary

- **Locked Option**：方案一（AGY 原生执行 + 实时 Proxy 轨迹桥接 + Turn-1 三层硬闸门 + 原创多主题引擎 + `sidebar.session.action` 精雕滑块，复用层级：**L1** `@agentclientprotocol/sdk` + **L3/L4** 精简原生分层插件）
- **Hard Constraints (A/D)**：DSH `0.2.3-alpha.3` + `/dsh-plugin-standard`；复用 DSH 原生轨迹；首轮发出后 DSH ↔ AGY 绝对硬锁；2~3 套可切换原创前端主题（AGY 自动联动且随时可退回）；零接触 `dsh-sidebar-agy`；零宿主/二进制补丁；零 GPL 源码复制
- **Explicit Non-Goals (Accepted 15% Tradeoffs)**：不强插「更多」与「工作区」之间的无槽位区域（改用紧邻上方的官方 `sidebar.session.action`）；`agy acp` 遵循官方客户端白名单边界仅暴露 Gemini 系列模型；DSH 工具执行期不强造流式 `tool/progress`（运行中展示原生 spinner，完成后写入完整 diff/output）
- **Verified Entry Points / Dependencies**：`@agentclientprotocol/sdk@^2.12.1`（0 传递依赖）、`ctx.llm.registerAdapter`、`agent/created` + `session/event('model/selection')`、`ctx.sessionProjections.register`、`ctx.approval.request`、`ctx.webServer.register`、`sidebar.session.action` HOC、`ctx.theme.overrideTokens`、`tool.call.toolview`
- **Next Execution Step**：按第 4 节分 Phase 1 → Phase 5 顺序落地、单测、Code Review 并在测试场（`dsh-nihanbing :3182`）验收

---

## 1. 总体架构与核心数据流

```mermaid
flowchart LR
  subgraph Client["DSH Web Client (tsdown -> lib/client.js)"]
    TOG["sidebar.session.action HOC\n深蓝->霓虹 Toggle + 主题快选"]
    THM["Theme Engine\nctx.theme.overrideTokens\n+ html[data-agy-theme]"]
    TVW["tool.call.toolview\nacp_read / acp_edit / acp_execute"]
    PROJ_C["useProjection('agyAcpRuntime')\nTurn-1 锁状态订阅"]
  end

  subgraph Host["DSH Node Host (tsc -> lib/index.js)"]
    ADP["LlmAdapter ('agy-acp')\nStreamChunk + 实时 Proxy 工具桥"]
    GATE["Turn-1 硬闸门\nProjection + selectModel RPC\n+ agent/pre-step 兜底"]
    PRX["Per-Agent Proxy Tools\nacp_read/edit/execute/search/fetch/think/other\n(零本地执行, await tool_call_update)"]
    APPR["Permission Bridge\nsession/request_permission -> ctx.approval"]
    API["WebServer API\n/api/agy-acp/status & config"]
  end

  subgraph ACP["本机 agy acp (v1.5.24)"]
    SDK["@agentclientprotocol/sdk\nndJsonStream (ACP v1 stdio)"]
    AGY["Antigravity ACP Server\n原生工具/思考/会话状态"]
  end

  TOG -->|"空白会话: directory.select\n锁定会话: startSession"| GATE
  TOG -->|"切换主题 / 自动联动"| THM
  PROJ_C <-->|"wire 推送"| GATE
  API <-->|"status / volatile config"| TOG
  ADP <-->|"ACP v1 JSON-RPC"| SDK
  SDK <--> AGY
  ADP <-->|"tool-call / tool_call_update"| PRX
  ADP -->|"request_permission"| APPR
  PRX -->|"tool/call + tool/result"| TVW
```

---

## 2. 仓库分层结构（严格遵循 `/dsh-plugin-standard`）

```text
05-子代理接入/dsh-agy-acp/
├── package.json                       # @xiaoxia/dsh-agy-acp, engines.dsh >=0.2.3-alpha.1 <0.3.0
├── cordis.patch.yml                   # 插入 @xiaoxia/dsh-agy-acp（可选 subpath ./themes 开关行）
├── icon.svg                           # 36x36 纯几何自包含 SVG（透明底、无 text/style）
├── README.md                          # Path A（不设 meta.detail，简洁清晰无 HTML/相对链接）
├── locale/
│   ├── en.json                        # meta.title / meta.description + UI i18n
│   └── zh.json
├── docs/
│   └── architecture-and-plan.md       # 本设计文档（不打进 package.json#files）
├── tsconfig.json                      # Host 编译配置（exclude: ["src/client"]）
├── tsconfig.client.json               # Client 类型检查（显式 "exclude": []）
├── tsdown.client.config.mjs           # 原生 window.__ModuleLoader__.load 打包 -> lib/client.js
├── refer/                             # .gitignore 忽略的只读参考目录（不入库）
├── src/
│   ├── shared/                        # 纯类型、契约与常量（零 Node / DOM 依赖）
│   │   ├── constants.ts               # PROVIDER_ID='agy-acp', PROXY_TOOL_NAMES, THEME_IDS
│   │   ├── contracts.ts               # Projection View, API DTO, Theme Preset IDs, Proxy Tool Meta
│   │   └── family.ts                  # provider -> 'dsh' | 'agy-acp' 阵营判定纯函数
│   ├── host/                          # Node.js Cordis 运行时 (-> lib/index.js)
│   │   ├── index.ts                   # 薄入口：name / inject / Config / apply(ctx, config)
│   │   ├── config.ts                  # Schemastery Config（含 .volatile() 动态偏好项）
│   │   ├── acp/
│   │   │   ├── process-pool.ts        # agy acp 子进程管理（版本检查 >=1.5.16、cwd、优雅退出）
│   │   │   ├── agent-link.ts          # 基于 @agentclientprotocol/sdk ndJsonStream 的 v1 协议封装
│   │   │   ├── session-store.ts       # DSH sessionId <-> ACP sessionId 映射（ctx.storageDomain）
│   │   │   └── turn-bridge.ts         # 连续 ACP session/prompt <-> DSH 离散 step 缓冲状态机
│   │   ├── adapter/
│   │   │   ├── llm-adapter.ts         # LlmAdapter('agy-acp'): listModels / resolveModel / stream
│   │   │   └── compaction-guard.ts    # options.purpose 隔离 + replaceGeneration 漂移重建
│   │   ├── tools/
│   │   │   ├── proxy-registry.ts      # agent/created + model/selection 动态挂卸代理工具与 restrict
│   │   │   └── proxy-definitions.ts   # acp_read/edit/execute/search/fetch/think/other 零执行定义
│   │   ├── gate/
│   │   │   ├── projection.ts          # ctx.sessionProjections.register('agyAcpRuntime')
│   │   │   ├── rpc-gate.ts            # Gate 1: selectModel RPC 包装 + 防 agentDefaultModel 污染
│   │   │   └── step-gate.ts           # Gate 2: agent/pre-step + llm/stream 执行兜底
│   │   ├── approval/
│   │   │   └── permission-bridge.ts   # ACP session/request_permission <-> ctx.approval.request
│   │   └── routes/
│   │       └── api.ts                 # ctx.webServer /api/agy-acp/{status,config}
│   └── client/                        # Browser React 运行时 (-> lib/client.js)
│       ├── index.tsx                  # 纯组装入口：只调用 register*Slot(ctx) 与主题初始化
│       ├── slots/                     # 按 DSH 槽位位置组织的薄适配器（每文件 < 80 行）
│       │   ├── sidebar-session/       # sidebar.session.action (HOC, order:-100) + shell.leading 兜底
│       │   ├── conversation-chat/     # tool.call.toolview (acp_read / acp_edit / acp_execute 等)
│       │   ├── conversation-input/    # conversation.input.left (Windows 折叠态精简态徽标)
│       │   └── settings/              # settings.general.item (主题引擎与 AGY 自动联动配置卡)
│       └── features/                  # 按业务领域组织的可复用组件与状态（不依赖 slots/）
│           ├── engine-toggle/
│           │   ├── store.ts           # 读取主视图会话、useProjection、directoryFor、startSession
│           │   ├── EngineToggleBar.tsx# 深蓝->霓虹开关、锁定态新会话确认、56px rail 图标态
│           │   └── styles.module.css  # corner-shape: round、220ms 物理阻尼、reduced-motion
│           ├── theme-engine/
│           │   ├── presets.ts         # 3 套原创 Light/Dark 完整 Token 表（WCAG AA >= 4.5:1）
│           │   ├── controller.ts      # manualOverride > agyAutoLink > dsh-native + overrideTokens
│           │   ├── surface-css.ts     # html[data-agy-theme] 轻量顶部受光/光晕 <style> 注入与清理
│           │   └── ThemePicker.tsx    # 1-click 主题弹出菜单（useDocumentPortal）
│           └── acp-tool-cards/
│               ├── AcpEditCard.tsx    # Diff 视图（读取 block.meta.diff）
│               ├── AcpExecuteCard.tsx # 命令与终端输出卡片（读取 block.meta.command/output）
│               └── AcpReadCard.tsx    # 文件路径点击 openFile + 摘要卡片
└── tests/
    ├── host/                          # Turn-1 硬闸门、TurnBridge 跨步状态机、审批映射、压缩防护单测
    └── client/                        # Node vm 沙箱校验 lib/client.js 加载 + 主题优先级单测
```

> **子路径主题包的技术边界（源码核验）**：DSH `0.2.3-alpha.3` 的 `client-modules`（`packages/client/modules/src/index.ts:931-958`）会忽略 3 段式 subpath（如 `@xiaoxia/dsh-agy-acp/themes`），不会为其加载独立的 `dsh.client` bundle。因此默认采用**单 Bundle 内置主题引擎 + 可选 Host subpath 开关**；若需停用 AGY 后主题仍彻底独立运行，可拆为兄弟包 `@xiaoxia/dsh-theme-studio`。

---

## 3. 五大核心子系统设计细则

### 3.1 ACP 实时 Proxy 轨迹桥接（复用 DSH 原生轨迹 + 聊天卡片）

1. **进程与协议层（L1 `@agentclientprotocol/sdk@^2.12.1`）**：
   - 使用官方稳定 v1 入口与 `ndJsonStream`，启动本机 `agy acp --process-per-session --stdio`，继承本机登录态，启动时检测 `agy --version`（`< 1.5.16` 在状态接口给告警）。
   - `initialize` 协商 ACP v1，`session/new`（或 `session/load` / `session/resume` 恢复已映射的 `acpSessionId`）打开会话；模型目录动态读取 `configOptions` 中的 `category === 'model'`（Gemini 系列与 `thought_level`），模式限定官方合法集合 `default` / `accept-edits` / `plan`。
2. **空白会话动态工具注册（彻底解决 `ToolStep.capture()` 先行问题）**：
   - `ReactLoopAgent.preStep()`（`agent.ts:290-297`）先执行 `ToolStep.capture()` 再跑 `agent/pre-step`。因此必须监听 `agent/created`（初始模型）与 `session/event` 的 `'model/selection'`（在 `session.selectModel()` 时同步触发，早于 `preStep()`）：
   - 切至 `agy-acp` 时，在 `agent.ctx.tools` 注册 7 个固定代理工具（`acp_read`、`acp_edit`、`acp_execute`、`acp_search`、`acp_fetch`、`acp_think`、`acp_other`，全部 `isConcurrencySafe: () => true`），并调用 `agent.ctx.tools.restrict({ allow: [] })` 屏蔽继承的 DSH 原生工具；
   - Turn 1 前切回 `dsh` 时立即 dispose 代理工具与 `restrict`，无痕还原 DSH 全部原生工具。
3. **连续 ACP 流 ↔ DSH 离散 Step 桥接状态机（`turn-bridge.ts`）**：
   - 同一轮用户 prompt 仅发送**一次** ACP `session/prompt`，挂在 `InFlightAcpTurn` 上跨多个 `ReactLoopAgent` step 复用：
     - `agent_thought_chunk` → 实时产出 `block-start('reasoning')` + `reasoning-delta`（`ui-trajectory` 直接映射为 `thinkingDetail`）；
     - `agent_message_chunk` → 实时产出 `block-start('text')` + `text-delta`；
     - `tool_call`（`pending` / `in_progress`）→ 写入 `pendingTools` 队列并经 50ms 并行批合并后，立刻产出对应 `acp_<kind>` `tool-call` 块并 `finish: { kind: 'tool-calls' }`；
     - DSH 将工具切入 `phase: 'start'`（聊天区与轨迹区实时展示运行中卡片），调用代理工具 `execute(args, exec)`：**零本地执行**，仅 `await` 对应 `toolCallId` 的 `tool_call_update` 到达 `completed` / `failed`（监听 `exec.signal` 触发 ACP `session/cancel`），返回结构化 `output.render` 与 `output.presentationMeta`（`title`、`kind`、`status`、`locations`、`diff`、`rawInput`、`rawOutput`）；
     - 代理工具结算后，DSH 自动进入 Step `N+1` 调用 `adapter.stream()`，继续从同一 `InFlightAcpTurn` 吐出后续思考/文本/下一批工具，直至 `session/prompt` 返回 `stopReason` 并输出最终 `finish: { kind: 'stop' }` 与 `usage`。
4. **辅助调用与压缩协调（防 `TargetPressureConfigError` 与历史撕裂）**：
   - `resolveModel()` 必须声明真实 `context: { contextWindow }`（默认 `1_000_000`）；
   - `stream(options)` 检测到 `options.purpose !== undefined`（`'session-title'` / `'compaction'`）时，不污染当前有状态 ACP 会话（路由到隔离短调用或优雅降级）；
   - 每轮开始检查 `session.surface.replaceGeneration`：若发生过 `/compact` 替换，自动新建 `session/new` 并带入压缩摘要续跑。
5. **审批桥接（`permission-bridge.ts`）**：
   - 收到 ACP `session/request_permission` 时，在已打开的 Turn 内调用 `ctx.approval.request({ agent, toolName, callId, reason, displayReason, signal })`：
     - `allowed-once` → 选首个 `allow_once` 选项回 `{ outcome: { outcome: 'selected', optionId } }`；
     - `rejected` / `unavailable` → 选首个 `reject_once`；
     - `cancelled` / `signal.aborted` → 严格按 ACP v1 回 `{ outcome: { outcome: 'cancelled' } }`。

---

### 3.2 首轮模型阵营硬闸门（三层纵深防护）

- **阵营判定**：`provider === 'agy-acp'` 为 `'agy-acp'`，其余全部归 `'dsh'`。
- **持久化单一事实源（Projection）**：
  - `ctx.sessionProjections.register('agyAcpRuntime', ...)`（带 `wire: { viewSchema, view }`），纯折叠官方事件 `turn/start`、`request/header`、`user/message`（`source.kind === 'user'`），严禁发明自定义 `SessionEvent`。
  - 空白会话：`{ locked: false, family: null, lockedProvider: null, lockedModel: null }`；首轮进入即锁死，跨重启与恢复自动持久化，客户端 `useProjection('agyAcpRuntime')` 实时订阅。
- **三层硬拦**：
  1. **前端交互闸门**：空白会话允许自由切 Toggle 与模型；`locked === true` 后 Toggle 进入锁定态，点击不直接 `selectModel`，而是提供一键「以另一引擎开新会话」（`ctx.uiWorkspace.startSession` + `directory.select`）。
  2. **服务端 Gate 1（RPC 拦截）**：在 `ctx.effect` 中轻量包装 `ctx.sessionController.selectModel`（停用自动还原）：`locked === true` 且 `familyOf(nextProvider) !== lockedFamily` 时，在 `agent.model.select()` 与 `agentDefaultModel.saveSelection()` 前直接抛 `RemoteError('session/model-unavailable', ...)`；同时防止空白会话临时切 AGY 污染全局默认模型。
  3. **服务端 Gate 2（执行兜底）**：在 `agent/pre-step` 与 `llm/stream` 二次校验 `familyOf(modelSelection.provider) === lockedFamily`，越权强切直接 `{ kind: 'reject' }` / 抛 `LlmError`。
- **Fork 与同阵营规则**：
  - `session.fork` 继承父会话 `request/header` 从而自动继承阵营锁，但 `session-store.ts` 按新 `sessionId` 独立创建新 `acpSessionId`（不串写父会话 ACP 状态）；
  - 同阵营内切换：DSH 内天然允许；AGY 内切换 Gemini 型号默认通过 `session/set_config_option` 放行，并提供 `strictSingleModelLock` 配置可一键升级为同阵营一并锁死。

---

### 3.3 多风格原创主题引擎（3 套主题 + DSH 原生回退）

- **优先级**：`手动覆盖 (manualOverride)` > `AGY 自动联动 (agyAutoLink，默认 gemini-optical)` > `DSH 原生 (dsh-native)`。即便处于 AGY 会话中，也可 1 击退回 `dsh-native` 或切换任意其他主题。
- **技术实现（Hybrid）**：
  - 主体走官方 `ctx.theme.overrideTokens('@xiaoxia/dsh-agy-acp', tokens)`，每项严格提供 `{ light, dark }`；
  - 单份由 `ctx.effect` 管理的轻量全局 `<style>` 仅挂 `html[data-agy-theme="<id>"]` 补充 1px 顶部受光与焦点微光晕，**严禁依赖 CSS Module 哈希类名，严禁覆写 `--dsw-menu-surface-fill` 与 `backdrop-filter`**；切回 `dsh-native` 或禁用插件即完全撤回。
- **三套原创 Light / Dark Token 表（对比度已校核 WCAG AA ≥ 4.84:1，正文 ≥ 16:1）**：

| Token | `gemini-optical` (AGY 默认联动) Light / Dark | `prism-titanium` (冷冽棱镜) Light / Dark | `editorial-warm` (暖纸编辑) Light / Dark |
|---|---|---|---|
| `--dsw-alias-bg-base` | `#f5f8fe` / `#0b0f1a` | `#f4f7fb` / `#0e0e11` | `#f6f4ee` / `#141413` |
| `--dsw-specific-sidebar-fill` | `#eaf0fb` / `#070a12` | `#e8eef6` / `#09090b` | `#ebe6dc` / `#10100f` |
| `--dsw-alias-bg-layer-1` | `#ffffff` / `#121826` | `#ffffff` / `#151519` | `#ffffff` / `#1b1a18` |
| `--dsw-alias-bg-layer-2` | `#eef3fc` / `#182033` | `#edf2f9` / `#1c1c21` | `#f1eee5` / `#22201d` |
| `--dsw-alias-bg-layer-3` | `#e2eaf8` / `#202a42` | `#e1e9f4` / `#24242b` | `#e5e0d3` / `#2a2824` |
| `--dsw-specific-input-major` | `#ffffff` / `#141b2c` | `#ffffff` / `#16161b` | `#ffffff` / `#1d1b19` |
| `--dsw-alias-card-fill` | `#ffffff` / `#131a29` | `#ffffff` / `#151519` | `#fcfbf7` / `#1c1a18` |
| `--dsw-alias-card-fill-hover` | `#f2f6fd` / `#1a2336` | `#f0f4fa` / `#1c1c22` | `#f5f2ea` / `#23211e` |
| `--dsw-alias-bg-overlay` | `#eef3fb` / `#1c2538` | `#e9eff8` / `#202028` | `#efeae0` / `#252320` |
| `--dsw-alias-label-primary` | `#0f172a` / `#eef2ff` | `#0f172a` / `#f2f2f5` | `#181715` / `#f2efe9` |
| `--dsw-alias-label-secondary` | `#334155` / `#b8c4e0` | `#334155` / `#bdbdc8` | `#3c3934` / `#cec8bc` |
| `--dsw-alias-label-tertiary` | `#4b5a72` / `#8d9ec4` | `#4f5e74` / `#8f8f9c` | `#5c574e` / `#a39e93` |
| `--dsw-alias-link` | `#1d4ed8` / `#7cb3ff` | `#1d4ed8` / `#7aa7f8` | `#b54925` / `#e59377` |
| `--dsw-alias-border-l1` | `rgba(15,23,42,0.06)` / `rgba(148,180,255,0.07)` | `rgba(15,23,42,0.06)` / `rgba(255,255,255,0.06)` | `rgba(42,32,20,0.06)` / `rgba(245,240,230,0.06)` |
| `--dsw-alias-border-l2` | `rgba(15,23,42,0.11)` / `rgba(148,180,255,0.13)` | `rgba(15,23,42,0.11)` / `rgba(255,255,255,0.11)` | `rgba(42,32,20,0.11)` / `rgba(245,240,230,0.11)` |
| `--dsw-alias-border-l3` | `rgba(29,78,216,0.18)` / `rgba(124,179,255,0.20)` | `rgba(15,23,42,0.15)` / `rgba(255,255,255,0.16)` | `rgba(42,32,20,0.16)` / `rgba(245,240,230,0.16)` |
| `--dsw-alias-interactive-bg-hover` | `rgba(29,78,216,0.06)` / `rgba(124,179,255,0.08)` | `rgba(15,23,42,0.05)` / `rgba(255,255,255,0.06)` | `rgba(42,32,20,0.05)` / `rgba(245,240,230,0.06)` |
| `--dsw-alias-interactive-bg-active` | `rgba(29,78,216,0.11)` / `rgba(124,179,255,0.14)` | `rgba(37,99,235,0.09)` / `rgba(255,255,255,0.11)` | `rgba(42,32,20,0.09)` / `rgba(245,240,230,0.10)` |
| `--dsw-alias-state-business-primary` | `#1d5fd6` / `#5ea3ff` | `#2563eb` / `#5b89d6` | `#b54925` / `#d97757` |
| `--dsw-alias-brand-primary-new-colorprimary-new-color` | `#2563eb` / `#66a8ff` | `#2563eb` / `#669df6` | `#c96442` / `#d97757` |
| `--dsw-alias-button-info-fill` | `#1d5fd6` / `#4c8df6` | `#2563eb` / `#5b89d6` | `#b54925` / `#d97757` |
| `--dsw-alias-trajectory-accent` | `#4c8df6` / `#7cb3ff` | `#3b78e7` / `#669df6` | `#c96442` / `#e59377` |
| `--dsw-specific-bubble` | `#e7effc` / `#162036` | `#eaf1fb` / `#1b1d24` | `#efece2` / `#22201d` |
| `--dsw-specific-bubble-highlight` | `#d4e4fb` / `#202f4f` | `#d8e5f8` / `#262a36` | `#e5dfd0` / `#2c2924` |
| `--dsw-alias-markdown-code-block` | `#edf2fb` / `#080c15` | `#edf2f9` / `#09090b` | `#efeae0` / `#0f0f0e` |
| `--dsw-alias-markdown-code-block-banner` | `#e5ecf8` / `#101625` | `#e6ecf5` / `#131317` | `#e7e1d4` / `#181715` |
| `--dsw-alias-markdown-inline-code` | `#e9effa` / `#192235` | `#e9eef6` / `#1e1e24` | `#ede8dc` / `#23211e` |
| `--shiki-token-keyword` | `#1d4ed8` / `#8eb6ff` | `#2563eb` / `#8fb4ff` | `#9f3a1b` / `#eb9b7e` |
| `--shiki-token-function` | `#6d28d9` / `#c4a5ff` | `#6a3fb8` / `#d6b4ff` | `#7c4b14` / `#e8bc78` |
| `--shiki-token-string` | `#157347` / `#70d4a4` | `#1c6b47` / `#7cc9a0` | `#276b49` / `#7ec49b` |

- **切换入口**：`EngineToggleBar` 左侧 `10×10px` 色点 + 主题短名（1 击弹出 `useDocumentPortal()` 轻量列表，含 4 套主题与「AGY 自动联动主题」开关）+ `settings.general.item` 持久设置行。

---

### 3.4 左上角深蓝→霓虹 Toggle Switch（精雕微控件）

遵循 `/gemini-frontend-design` 与 `docs/web-styling.md`（全圆/胶囊必须声明 `corner-shape: round`）：

- **四端落位**：
  - **Expanded 宽栏 & Mobile Drawer（`wide=true`）**：`sidebar.session.action` 最外层 HOC（`order: -100`），上方保持「新会话 + 导入」原横排，紧贴下方渲染全宽 `34px` 高的 `EngineToggleBar`（左侧主题快选，右侧 `38×20px` 胶囊滑块 + `DSH`/`AGY` 标签或 `12px` 锁图标）。
  - **Collapsed 56px Rail（`wide=false`）**：自动收拢为 `36×36px`（`border-radius: 12px; corner-shape: round`）图标按钮（DSH 深蓝微纹 vs AGY 霓虹菱晶 + `6px` 状态点），原生参与 `.railIn` 150ms 动效。
  - **macOS 折叠 & Windows 标题栏兜底**：补充 `shell.leading`（`order: 20`，`28×28px` 图标）与 `conversation.input.left`（`order: 50`，折叠态轻徽标）。
- **五态视觉规格**：
  - **DSH（OFF）**：深海蓝渐变轨（Dark `#11224d → #1e40af` / Light `#1e3a8a → #2563eb`）+ `0.5px` 冰蓝内描边 + 哑白滑钮；
  - **AGY（ON — Neon）**：冷冽青蓝霓虹渐变（Dark `#1d5fd6 → #38bdf8 → #67e8f9` / Light `#0d5bd9 → #0284c7 → #06b6d4`）+ `1px` 顶部内高光 + 克制外晕（Dark `0 0 10px -1px rgba(56,189,248,0.45)`，Light `0 1px 4px rgba(13,91,217,0.28)` 无脏雾）；
  - **Locked-DSH / Locked-AGY**：保留色相，降至 `saturate(0.75) opacity(0.78)` + `12px` 锁图标，保持可点击，点击提示或一键在目标引擎开新空白会话；
  - **动效**：`:active` 时滑钮微拉宽 `16px → 19px`，仅过渡显式属性（`transform, background, box-shadow, width`，禁用 `transition: all`），`220ms cubic-bezier(0.22, 1, 0.36, 1)`，`prefers-reduced-motion` 下零位移切色。

---

## 4. 分阶段实施路线与验证门禁

| 阶段 | 交付内容 | 验收门禁 |
| :--- | :--- | :--- |
| **Phase 1：工程脚手架与构建链** | `package.json`、`cordis.patch.yml`、`tsconfig*.json`、`tsdown.client.config.mjs`、36×36 `icon.svg`、`locale/{en,zh}.json`、`README.md`、`src/shared/` | `typecheck`、`build`、`verify_dsh_plugin.py` 0 ERROR、Node `vm` 沙箱加载 `lib/client.js` |
| **Phase 2：Host 核心（ACP 进程 + 实时 Proxy 轨迹 + 审批 + 压缩防护）** | `process-pool`、`agent-link`、`session-store`、`turn-bridge`、`llm-adapter`、`proxy-registry`、`permission-bridge`、`compaction-guard` | 单测覆盖：思考/文本/多批并行工具流式跨步映射、工具零本地执行等待更新、`session/cancel` 取消审批、`options.purpose` 隔离、防 `TargetPressureConfigError` |
| **Phase 3：Turn-1 三层硬闸门 + WebServer API** | `agyAcpRuntime` Projection（含 `wire`）、Gate 1 `selectModel` RPC 拦截、Gate 2 `agent/pre-step` & `llm/stream` 兜底、`/api/agy-acp/{status,config}` | 单测覆盖：空白会话 DSH↔AGY 反复切换工具还原、Turn 1 后跨阵营拦截、`session.fork` 独立 ACP 会话隔离 |
| **Phase 4：Client UI（深蓝→霓虹 Toggle + 3 套原创主题 + ACP 工具卡片）** | `sidebar.session.action` HOC（含 56px rail / `shell.leading`）、深蓝→霓虹滑块、Hybrid 主题引擎 + 3 套 Light/Dark Token 表 + 1-click 菜单、`acp_read`/`acp_edit`/`acp_execute` `tool.call.toolview` 卡片 | Client 单测覆盖主题优先级、`verify_dsh_plugin.py` 全绿、独立子代理 Code Review + 修复复核 |
| **Phase 5：测试场实机挂载与可视化验收** | 严格按 `dsh-plugin-mount` 与 `dsh-plugin-ops-funnel` 挂载至测试实例（`dsh-nihanbing :3182`，绝不碰生产 `:3080`/`:3183`，重启前先征得授权），实测亮/暗模式、折叠态、真机 `agy acp` 实时轨迹、Turn-1 锁拦截与多主题切换 | 输出分列 **配置 / 激活 / 核心行为**（`PASS/FAIL/NOT VERIFIED`）完整验收证据与渲染截图审视 |

---

## 5. 待确认的 2 个微调项（默认可直接开工）

1. **主题包形态**：默认按 **单仓单 Bundle + 可选 subpath 启停开关**（维护最省心）；若希望停用 AGY 时主题包仍彻底独立，可拆出兄弟包 `@xiaoxia/dsh-theme-studio`。
2. **AGY 同阵营内切型号**：Turn 1 后 DSH ↔ AGY 绝对硬锁；AGY 内部切 Gemini 型号默认经 `session/set_config_option` 允许（可按需改为同阵营一并锁死）。
