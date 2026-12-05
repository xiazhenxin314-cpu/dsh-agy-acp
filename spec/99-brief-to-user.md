# 99 · 给用户的项目速览（Brief to User）

> 一句话总结：`@xiaoxia/dsh-agy-acp` 在**不改 DSH 宿主源码、不改 `agy` 二进制**的前提下，把 Google Antigravity（`agy acp`）完整接进 DeepSeek Harness（`^0.2.3-alpha.3`），做到了「原生轨迹可用、首轮锁引擎、双主题独立持久化、外挂子能力按需插拔」。

---

## 一、核心目标与死守红线

- **锁定路线**：`@agentclientprotocol/sdk` 官方 stdio 协议直连 + DSH 原生 Cordis 插件分层（`shared` / `host` / `client`）。
- **绝对边界**：
  1. 零接触 `dsh-sidebar-agy`；`~/deepseek-harness` 仅只读参考；不抄 `obsidian-prism`（GPL-3.0）代码。
  2. 合规与权限：遵守 Google AI Pro / OAuth 规范（单人多号按 `DSH_HOME` 隔离可接受，禁止多人共用同号/同态；不碰 token 原文；不用全局 `--yolo`）。
  3. 运维安全：不擅自重启/杀 `:3080`、`:3181`、`:3183`，不清活 `lib/`；默认不用 `neon` 跑测试，不挂 swarm `monitor`。

---

## 二、已经给你做好的四大块

1. **ACP 引擎与安全闸门**
   - **原生轨迹**：模型思考、工具调用（`acp_read` / `acp_edit` / `acp_execute` 等 7 个零本地执行代理卡）和真实转发的系统提示词（`buildForwardedSystemPromptParts()`）1:1 对齐，去掉误导性的 DSH 身份与无效 `<system-reminder>` 污染。
   - **Turn-1 硬闸门**：空白会话可自由切换，首轮发消息后按 Session 在 Projection + RPC + `pre-step`/`llm/stream` 三层死锁，防止 DSH 与 Antigravity 模型跨阵营混切；模型菜单同步隔离，隐藏 DSH 专属「智能体团队」。
   - **粘性默认与指令体验**：按 `DSH_HOME` 分引擎自动记住上次选定的模型与思考强度；保留 `@` 文件补全与 `Tab`；隔离 `~/.dsh/skills` 与 `~/.gemini/config/skills`；支持 `/learn`（`ask_question` 确认）、`/goal` 透传、`/plan` 同步；单会话支持 Turbo 自动批准（不依赖 CLI 全局绕过）。
2. **免 SSH 登录与配额/设置面板**
   - 设置页直接启动 `agy acp --login`，可复制授权链接或直接粘贴回调码/URL 完成登录；登录后自动折叠输入区、持久化显示账号邮箱；同时展示 **Gemini** 与 **Claude and GPT models** 完整配额条。
3. **7 个可独立开关的子模块（`cordis.patch.yml`）**
   - `./themes`：前端美化引擎开关。
   - `./memory`：按当前 `DSH_HOME` 精确透传 SOUL/MEMORY 与 `memory_*` MCP 工具。
   - `./cordis`：Hero 顶部 `Cordis` 开关，按会话暴露 `cordis_inspect` / `plugin_manager` / `plugin_market`（**明确剔除 `run_code`**）。
   - `./present`：成品交付卡片工具。
   - `./image-gen`：优先用 DSH 生图插件（GPT 流量）的 6 个生图 MCP 工具，避免简单生图也拉重型子代理。
   - `./telemetry`：非双圆环水平进度条 Dock + Turn 用量展示（Gemini `1,048,576` / Claude `1,000,000` 上下文窗口）。
   - `./swarm`：安全读取 `~/.gemini/antigravity/brain/` 的右侧边栏 Workbench（子代理树、实时记录、Swarm 看板、图片制品）。
4. **双引擎 UI 与 Thunder Rainbow 美化（v1.2 + `:3181` 实机校准）**
   - 左上角「深蓝 → 霓虹」滑块 + DeepSeek 鲸鱼 / Gemini 四色极光图标 + 侧栏按引擎标牌与过滤（修掉假「展开其余」）。
   - Hero 自定义标题/副标（仅 Antigravity 生效，平滑渐隐切换，分 `DSH_HOME` 记忆）+ 点击四角星旋转 2 秒彩蛋 + 「`0-GPU` 静态化」退化开关。
   - `dshTheme` 与 `agyTheme` 独立持久化、4 套预设（164 个明暗高对比 Token）、6 态输入框霓虹流光；实机校准修掉了严格 Cordis 代理崩溃、`[data-slot-item]` 穿透、`superellipse(1.5)` 圆角严丝合缝、鼠标点击蓝框丑态（仅保留键盘焦点框），并恢复 Thunder Rainbow 霓虹描边、外溢光晕与合成层上升字符火花。

---

## 三、当前状态与接下来要做的事

- **已完成校验**：`pnpm run verify`（0 error / 0 warning）、`pnpm run typecheck`、`pnpm test`（`129/129` across `18` suites）、外层 `check-mount` & `check:standard` 全过；规格文件已完整归档在 `spec/`（`00`~`04` + 本速览）。
- **待办（建议下一步）**：
  1. **你在 `:3181` 实机看一眼效果**：确认新构建的 Thunder Rainbow 输入框圆角、外框流光与静态化开关是否完全符合手感（若未刷新可见页面，按需硬刷新或由你决定是否重启 `:3181`）。
  2. **交给 GPT-6.2 Sol 做「代码审查 + 拆瘦整改」**：用前面生成的 `/prompt2gpt` + `/coding-guidelines` 提示词，重点把 `src/` 里超过 500 行的 **12 个大文件**（如 `brain-reader.ts` 833L、`workbench/styles.ts` 806L、`acp-command-bridge.ts` 679L 等，总计 21,211 行）在不破坏对外接口和 129 条测试的前提下拆分治理干净。
  3. **低成本补测项**：在 `:3182` 测试场（Chrome 恢复调试端口后）补一次端到端实机点检与多 worker `swarm` 实跑验证。
