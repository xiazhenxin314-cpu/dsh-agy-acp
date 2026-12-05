# `./themes` 视觉皮肤、风格化流动特效与多态输入框霓虹蓝图

> 基线：DSH `0.2.3-alpha.3` @ `841f76d3c51966375ebed9b25512ebce4ac02079`（`~/deepseek-harness`；2026-12-05 核对官方 `master` 与该提交 `identical`）。插件以 `05-子代理接入/dsh-agy-acp` 当前工作树为准（2026-12-05，含未提交改动）。
> 定位：本文是**设计契约（v1.2）**。v1.2 已锁定[调研文档](themes-ecosystem-triage.md) §5 的**方案二（官方对齐 + 生态借力，默认拍板 D1–D7）**，并按其 §3.2 并入提案 E01–E30（E22、E26 按 D3、D4 排除；E16 明确非契约；D2＝甲先行）。外部引用、证据等级与许可证口径以调研文档为准；本文只写契约，不复制外部代码。
> 与 [architecture-and-plan.md](architecture-and-plan.md) 的关系：沿用其 §0 硬约束与 §3.3 的 Hybrid 路线（官方 `overrideTokens` + 仅挂 `html[data-agy-theme]` 的轻量样式；**严禁覆写 `--dsw-menu-surface-fill` 与 `backdrop-filter`**；严禁依赖 CSS Module 哈希类）。其 §3.3 的令牌数值表与「manualOverride > agyAutoLink」优先级已被当前实现取代（双引擎独立字段 `dshTheme` / `agyTheme` + 兼容镜像），数值以 `presets.ts` 与本文 §2.3 为准，建议后续同步修订该节。
> 沿用排除项：不触碰 §0 列出的被排除同级子仓；不复制 GPL / AGPL / 无许可证源码；不读取凭据；不含 ACP 协议、斜杠命令、遥测与权限逻辑。

## 证据记法

插件文件简称（相对插件仓根 `05-子代理接入/dsh-agy-acp/`）：

| 简称 | 路径 |
|---|---|
| `controller.ts` · `priority.ts` · `presets.ts` · `surface-css.ts` · `theme styles.ts` · `ThemePicker.tsx` · `ThemeSettings.tsx` | `src/client/features/theme-engine/` |
| `client style.ts` | `src/client/style.ts` |
| `hero register.tsx` | `src/client/slots/conversation-hero/register.tsx` |
| `BrandIcons.tsx` · `useHeroCopySync.ts` | `src/client/features/brand-marks/` · `src/client/features/hero-custom/` |
| `engine store.ts` | `src/client/features/engine-toggle/store.ts` |
| `input register.tsx` | `src/client/slots/conversation-input/register.tsx` |
| `settings styles.ts` · `workbench styles.ts` · `tool-card styles.ts` · `telemetry styles.ts` | `src/client/features/settings-panel/` · `…/workbench/` · `…/acp-tool-cards/` · `…/telemetry/` 下的 `styles.ts` |
| `host themes.ts` · `theme-state.ts` · `config.ts` · `routes/api.ts` | `src/host/`（`routes/api.ts` 在 `src/host/routes/`） |

宿主文件简称（相对 `~/deepseek-harness/`）：

| 简称 | 路径 |
|---|---|
| `ThemeRuntime` | `packages/client/ui-theme/src/client/index.ts` |
| `theme-presenter.ts` | `packages/client/ui-layout/src/client/theme-presenter.ts` |
| `design-platform.css` · `shiki.css` · `scrollbar.css` · `focus.css` · `gradient-shadow-text.css` · `base.css` | `packages/client/ui-theme/src/styles/` |
| `slots.ts` · `input.ts` · `snapshot.ts` · `composer-blocks.ts` | `packages/client/ui-conversation/src/client/contract/` |
| `ConversationContent.tsx` · `ConversationMainPanel.tsx` · `ConversationRoot.module.css` · `InputBar.tsx` · `InputBar.module.css` · `EmptyHero.tsx` · `HeroShell.module.css` | `packages/client/ui-conversation/src/client/skeleton/` |
| `DraftEditor.tsx` · `ComposerContentEditable.tsx` · `keymap.ts` · `ReferenceChip.module.css` | `packages/client/ui-conversation/src/client/input/editor/` |
| `SessionSnapshot` | `packages/api/session-controller/src/client/contract/snapshot.ts` |
| `status.ts` | `packages/client/ui-session-status/src/client/status.ts` |
| `scoped-slots.tsx` | `packages/client/ui-renderer/src/client/scoped-slots.tsx` |
| `brand index.ts` · `PixelWhale.tsx` · `whale renderer.ts` | `packages/client/ui-brand-official/src/client/`（后两者在 `home-whale/`） |
| `MenuView.module.css` · `PopupSelectView.module.css` | `packages/client/ui-input-trigger/src/client/` · `packages/client/ui-commands/src/client/` |
| `SidebarRoot` · `SidebarRight` · `UserMessageBubble` · `ComposerAttachments` · `FileCard` · `TrajectoryCell` · `ToolRow` · `Switch` · `MenuSurface` · `Tooltip` · `MarkdownText` · `CodeCard` · `dockkit` | 对应包（`ui-sidebar`、`ui-sidebar-right`、`ui-primitives`、`ui-attachment`、`ui-trajectory`、`ui-tool`、`ui-dockkit`）`src/client/` 下的同名 `.module.css` |

- 对比度由源码色值按 WCAG 相对亮度公式计算，不是截图测量；透明色须先与承载面合成再计算。
- 文中「应 / 必须」是契约；「估算 / 目标 / 预算」是待验收的设计值，不是实测结果。

## 1. Executive Verdict

**推荐路线：保留双引擎各自的皮肤选择，用宿主主题服务统一六套明暗色表；输入框按每个会话、每个输入框实例投影状态；字符流光只做在局部品牌标记上，不接管整屏 Canvas。**

应先于视觉精修解决的两个问题：当前控制器读取的不是锁定版本公开的明暗接口（`controller.ts:22–35` 对比 `ThemeRuntime:189–196、246–248`）；当前 Hero 边框按 **AGY 引擎**而不是按**非原生皮肤**开启（`surface-css.ts:220–309`），即使选了 `dsh-native` 仍可能有流光。另一处修正：现状并非「Hero 只有静止态」——已有 6.4 秒循环、聚焦加速至 3.8 秒的边框与 Active 聚焦阴影，真正缺少的是**草稿、提交、模型运行、异常与静态退化的一致契约**。

三项决定性依据：

1. 宿主主题服务已提供单一覆盖层与明暗成对校验，自建第二套明暗判断只会制造分叉（`ThemeRuntime:405–413、441–455、510–529`）。
2. 输入状态、提交阶段与运行态都有按会话绑定的公开来源，不需要拦截按键或猜测 DOM（`input.ts:318–338`、`slots.ts:405–421`、`SessionSnapshot:69–93`）。
3. 现有逐帧动画的自定义属性同时驱动遮罩环与 18px 模糊外晕，是持续主线程重绘的来源；把它扩展到全部状态之前，必须先定义可退化的静态边（`surface-css.ts:9–18、241–288`）。

**v1.2 拍板（方案二，D1–D7）：** D1 采用方案二；D2 Hero 自定义文案与标题渐变按**甲先行**（保持现有功能，改前先核验锚点干净存在，找不到即不改；根治迁移乙排入后续）；D3 **不做**「静态视觉」快捷键（E22 排除）；D4 **不建**开发期对比度脚本（E26 排除，新增色在评审与单元测试里按静态色对复算）；D5 正文 ≥7:1、次文 / 链接 / 代码注释 / 语法色 ≥4.5:1、焦点与选中控件边界 ≥3:1；D6 **维持**对 `--dsw-menu-surface-fill` 与 `--dsw-menu-backdrop-filter` 的覆写禁令；D7 不再补读外部仓库，需要时在实施阶段按 `@sha7` 定向读取。

## 2. Track 1: Cross-Module Token & Skin Harmony Audit

### 2.1 生效边界：先决定能不能着色，再决定着什么色

| 场景 | 当前事实 | 下游必须实现的契约 |
|---|---|---|
| `./themes` 未启用、主题服务未就绪，或没有可信配置 | 子模块以 Host effect 的注册计数表示启用（`host themes.ts:4–7`、`theme-state.ts:2–13`），状态响应返回 `themesEnabled`（`routes/api.ts:214–222`）；客户端要求服务已安装、标志为真且配置存在，否则解析为 native（`controller.ts:39–65`）。Picker 隐藏（`ThemePicker.tsx:20–30`），设置区可保留「不可用」说明（`ThemeSettings.tsx:6–27`）。 | **无主题层、无皮肤装饰、无状态观测器、无运动调度**。配置里曾保存过自定义皮肤，不是允许着色的信号；首次收到状态前也按此处理。 |
| 已启用，当前引擎选择 `dsh-native` | 控制器不装 token 层并移除 `data-agy-theme`（`controller.ts:92–121`）；但主客户端无条件挂载含表面特效的样式（`client style.ts:13–31`），现有 Hero、Active 聚焦与静态规则中有多处只检查引擎或静态标志（`surface-css.ts:83–121、311–361`）。 | **与同一主插件、同一宿主主题但无皮肤层时相比，宿主表面零视觉差异。** 不隐藏宿主画布，不加卡片阴影、标题渐变、顶边线或额外层叠上下文。引擎选择器、用户主动配置的 Hero 文案等独立功能不等于皮肤，不因退出皮肤而被清空。 |

| 已启用，当前引擎选择自定义皮肤 | DSH 取 `dshTheme → activeTheme → dsh-native`，AGY 取 `agyTheme → agyAutoTheme → gemini-optical`（`priority.ts:8–18`）；两列分别保存，旧字段是各自的兼容镜像（`config.ts:70–94`、`routes/api.ts:260–280`），不是把两个引擎的皮肤叠加。 | 每次只装**一个**同源覆盖层。两种引擎选中同一自定义预设时，都得到完整皮肤和输入框状态；品牌图形仍区分鲸鱼与四角星。切换或保存失败只影响对应选择，绝不拿另一引擎的值兜底。 |
| 宿主亮暗变化、切回原生、停用 | 真接口是 `getTheme().active.colorScheme` 与 `theme/change`（`ThemeRuntime:116–134、246–248、625–636`）；宿主按 `active.colorScheme` 选 token 并写 `body`，维护 `body[data-ds-dark-theme]`（`theme-presenter.ts:81–103`）。现控制器探测 `.active/.store/.subscribe`，失败后看操作系统（`controller.ts:22–35`）；用户强制亮色而系统深色时，两条着色路径可能相反。 | 以宿主解析结果为唯一真值：颜色差异写成跟随根 `color-scheme` 的 `light-dark()`，或由 JS 镜像到插件自有的 `data-agy-scheme`；**不得读写 `body[data-ds-dark-theme]` 与 `html[data-ds-theme-source]`**（官方 `docs/web-styling.md:21` 明令；现有 `surface-css.ts:66–67、110–111、149–150、200–201、213–214、234–235、289–290、301–302` 的写法需迁出）。退出只调用**本层 disposer**，不擦别家的 token 或 `body` 样式。 |

宿主同一 `source` 再次覆盖是**替换**，旧 disposer 不会误删新层；但覆盖本身会发布 `theme/change`（`ThemeRuntime:389–413`）。因此要分开「选择变化时装层」和「收到宿主事件时读明暗」，不能每次收到自己的事件就重装、抢占优先级。另须区分保存与落盘：当前有 `configEditor` 和有效 entry 时走持久编辑，否则只写运行字段（`controller.ts:126–158`、`routes/api.ts:334–350`），不能把后者报告为「重启后已保留」。

**色板与特效变量随覆盖层下发（E03）。** §4.3 的霓虹色板、光带宽度 / 半径 / 速度等特效变量，一律以**插件前缀自定义属性**（如 `--agy-neon-primary`、`--agy-neon-halo-radius`；名称只做形状校验，不经宿主白名单）写入**同一** `overrideTokens` 调用，颜色类变量明暗成对；样式表只写 `var(--agy-…)`，**不留任何 CSS 字面色**（现有 `surface-css.ts:36–50、105–107、139–148` 的字面 `rgba` / 十六进制须迁出，Hero 氛围渐变同理）。静态后备色同样来自覆盖层变量，不另设一份字面常量。覆盖层之外只有与明暗无关的几何、时长。

### 2.2 模块缺口

当前色表是 **29 个 DSH 令牌 + 3 个 Shiki 令牌 = 32 个**，每项六列（`presets.ts:8–53`）。问题不是缺少主题 ID，而是有些消费者根本不读这 32 项。下表中 `{a,b}` 表示同前缀的实际变量；「缺」指**预设未处理的语义族**，不表示每个成员都应复制一组六个常量。

**完备性核对表（E25）。** 社区两个独立实现互证宿主令牌全集为 **190 个**（static 77 / alias 101 / specific 11 / menu 1），另有 11 个 `--shiki-*`。本蓝图当前 32 项不是缺陷，而是只覆盖有视觉需求的子集。**190 项仅作核对表**：实施时逐族确认「改哪条语义映射」或「为何沿用宿主派生」，**只覆写确有视觉消费者的令牌**，不做 190 项全量覆写；`--dsw-static-*` 不改。该普查来自外部仓库，数值以调研文档 §2.3 的出处为准，宿主升级后须对本机提交重数。**`--dsw-menu-surface-fill` 与 `--dsw-menu-backdrop-filter` 不在可覆写范围内（D6，等于 menu 族 1 项），也不得用其他变量或 `backdrop-filter` 绕开。**

| Frontend Module | Current Gap & Evidence (file:line) | Missing DSH Token Family | Target Elevation & Contrast Contract | Severity |
|---|---|---|---|---|

| 左侧栏、导航选中 | 背板和主要文字已跟色；导航选中、选中强调、滚动条另有来源。Darwin 还单独定义玻璃、蓝色顶洗和紫色底洗，仅换 sidebar fill 不能消除暖色主题里的冷色（`SidebarRoot:19–25`、`design-platform.css:314–325、483–517`）。 | `--dsw-specific-sidebar-nav-item-active{,-accent}`、`--dsw-alias-bg-multi-select`、`--dsw-alias-border-selected`；Darwin 的 `--dsw-specific-sidebar-{glass-*,tint,wash-*}` | Sidebar 低于主区；普通、悬停、选中分开。选中除填色外保留边或既有形状。仅在对应平台处理玻璃，不向普通 Web 引入模糊。 | P1 |
| 对话主区、消息气泡、思考摘要 | 气泡和高亮已有独立色；说明文字、骨架、引用、思考渐隐不是气泡色的别名。思考渐变的亮暗首色是字面量。`turn-trigger-bg` 亮色来自代码底，暗色来自交互面，不应再把两者写死成同色（`UserMessageBubble:1–8`、`design-platform.css:241–275、302–312`、`gradient-shadow-text.css:1–20、42–45`）。 | `--dsw-alias-bg-{module-platform,skeleton}`、`--dsw-alias-label-{caption,dimmed,primary-bluish,primary-dimmed,shimmer,deep-diving,deep-diving-shimmer}`、`--dsw-linear-gradient-think`、`--dsw-linear-think-select` | 主区 Base，用户气泡单独成面；正文 ≥7:1。渐隐从**实际承载面**淡到该色透明端，不用白雾罩正文。已随上游正确派生的回合色不重复注册。 | P1 |
| 输入框、附件、引用 Chip | 卡片已有 `input-major`，但上传轨、细边、移除按钮和反相文字另走一组变量。引用 Chip 的正常 / 失败状态也不是一色（`InputBar.module.css:54–85`、`ComposerAttachments:20–98`、`ReferenceChip.module.css:8–29`）。 | `--dsw-specific-{file-upload-track,selector,tip}`、`--dsw-alias-border-l2-darkmode-thin`、`--dsw-alias-button-contrast-fill`、`--dsw-alias-label-primary-inverted`、`--dsw-alias-brand-primary`、状态色 | 输入面始终不透明；正文 ≥7:1，Chip 标签 ≥4.5:1；上传轨随明暗改变明度方向。不要发明 `input-border`，使用卡片实际读取的边线和 elevation。 | P1；穿透正文为 P0 |

| 右侧栏、Workbench、文档预览 | 停靠面用 Base 和 `border-l4`，右栏闪光亮色跟品牌、暗色却指向白；插件 Workbench 本体已用 Layer 1，错误条仍消费独立状态色（`dockkit:172–176`、`SidebarRight:235–242`、`design-platform.css:466–480`、`workbench styles.ts:45–65`）。 | `--dsw-alias-border-l4`、`--dsw-specific-{sidebar-right-flash,guide-hero}`、`--dsw-alias-{card-tile-fill,bg-document-preview,bg-document-selection,label-document-preview}`；插画使用 `--dsw-alias-illustration-*` | 面板 L1，工具条 L2，内容 Card；暗色用边线分层而非扩大光晕。预览外壳可换皮，**文档页面、图片原色和演示舞台黑场不做全局染色**。 | P1 |
| 轨迹、工具卡、差异视图 | 已覆盖 `trajectory-accent`，但轨迹单元的 system / user / tool 标签实际读取模块底、成功和警告色；插件工具卡也分别读取成功、失败和差异色（`TrajectoryCell:48–87`、`tool-card styles.ts:15–30、45–53`、`design-platform.css:280–301`）。 | `--dsw-alias-state-{business-tertiary,done-primary,idle-primary,error-*,success-*,warn-*}`、`--dsw-alias-chart-{messages,system,tools}`、`--dsw-alias-code-diff-{added,deleted}`、`--dsw-alias-file-diff-{added,deleted}-{bg,gutter,marker}`、`--dsw-alias-json-tree-*` | 卡片、标签底、状态墨三层分开。成功 / 失败 / 警告不能全改成品牌强调；保留文字、标记或 `+ / −`。状态色用作小字时 ≥4.5:1，不能用亮绿圆点的颜色直接充当浅底文字。 | P1；文字不达标为 P0 |
| 设置、按钮、开关 | 设置卡其实已从 L2 / L4 派生；开关则另读 `brand-primary`、拇指和反相前景。插件主按钮使用 `button-info-fill` 配 `label-on-color`，三套暗色都有可计算的反例（`base.css:26–34`、`Switch:15–44`、`settings styles.ts:43–56`、`design-platform.css:408–416`）。 | `--dsw-alias-{appearance-selected-*,switch-thumb,label-on-color,label-primary-foreground,brand-primary,brand-primary-invert,brand-text}`、`--dsw-alias-button-{primary-*,floating-*,ghost-active-*,tool-bar-*,contrast-fill}`、`--dsw-alias-interactive-bg-hover-{accent,danger,solid}`；独立输入面 `--dsw-specific-login-input` | 保持中性主按钮与彩色信息按钮的区别；每个 fill 连同 normal / hover 前景校验。开关靠拇指位置兼顾色觉。不要重定义已经派生的设置卡填充和描边。 | **P0** |

| 菜单、Tooltip、HoverCard、Toast、Modal | 原生菜单材质读取 `menu-surface-fill` 与 `menu-backdrop-filter`，Tooltip 有专用前后景；插件 Picker 却读 Card 并硬写冷色阴影（`MenuSurface:19–28`、`Tooltip:16–18`、`theme styles.ts:20–26`）。仅改 `bg-overlay` 不会统一弹层。 | `--dsw-specific-menu`、`--dsw-alias-menu-{icon,group-header-fill}`、`--dsw-alias-{tooltip-*,hovercard-*,toast-*,bg-mask-*}`。**`--dsw-menu-surface-fill` 与 `--dsw-menu-backdrop-filter` 不覆写**（架构文档 §3.3 锁定） | 宿主菜单保持原生半透明材质，由它与皮肤底色合成；插件自有 Picker 改用不透明 Overlay 色与独立边线；分组头与面区分；Tooltip / Toast 可保留反相，但文字、快捷键、动作链接成套校准。该禁令已由 D6 拍板维持，不再是待议项。 | P1 |
| Markdown、代码、Shiki | 已改代码块、标题栏、行内码和 keyword / function / string。其余六个语法色仍是宿主字面色；例如默认亮色注释在三套代码底上只有 **2.93 / 2.93 / 2.78:1**（`shiki.css:7–30`、`presets.ts:36–41`）。 | `--shiki-token-{constant,comment,parameter,string-expression,punctuation,link}`；`--dsw-alias-markdown-{citation,tag,placeholder,code-segment-selected,code-segment-unselected}` | `--shiki-foreground` / `--shiki-background` 绑定正文墨与代码面，不另造两套颜色；在实际承载 token 的 `body` 验证别名已解析。普通代码正文 ≥7:1，注释、链接至少 4.5:1；选区、标题栏、行内码分别核验。 | **P0** |
| 滚动条、边线、阴影、焦点 | 全局滚动条默认 L1，侧栏、输入框、联想菜单会重绑 L2，四个颜色都有效。elevation 在**每个元素**按其局部边线重新派生；焦点还有键盘 / 指针模式约束（`scrollbar.css:19–40`、`MenuView.module.css:13–28`、`gradient-shadow-text.css:10–39`、`focus.css:6–21`）。 | `--dsw-alias-scrollbar-{bg,hover}-{l1,l2}`、`--dsw-alias-border-{l4,l2-darkmode-thin,selected,inverted,inverted2}`；审查 `--dsw-shadow-lv*`、`--dsw-elevation-stroke-color`、`--dsw-focus-ring-color`，而不是复制全部合成阴影 | L1 用于页面，L2 用于抬升面。装饰发丝线可以很淡；**承担控件边界、选中或键盘焦点的线 ≥3:1**。沿用宿主 2px 焦点几何和指针抑制规则；霓虹不是焦点环的替代。 | P1；丢失焦点指示为 P0 |

### 2.3 六套表面的定稿基线

下表均为十六进制 RGB，省略 `#`。**保留已经有效的底色和墨色，改接遗漏的消费端**，不是重做全部 32 项。最后一列是现有主文字 / 链接分别在 14 个已列明的不透明表面（Base、Sidebar、Layer 1–3、Card 及 hover、Input、Overlay、气泡及高亮、代码块及标题栏、行内码）上的最低对比度；没有把半透明、悬停合成或弹层算作已通过（`presets.ts:10–41`）。

| 皮肤 / 模式 | Base / Sidebar | Layer 1 / 2 / 3 | Card / Input | Overlay（兼作 Picker 面） | 现有最低正文 / 链接 |
|---|---|---|---|---|---|
| Gemini 光学 · 亮 | `F2F6FF / E7EEFC` | `FFFFFF / EBF2FE / DDE8FC` | `FFFFFF / FFFFFF` | `EDF3FE` | 13.77 / 4.92 |
| Gemini 光学 · 暗 | `070B16 / 050811` | `0F1629 / 151F38 / 1D2A4A` | `10182B / 0E1528` | `18233D` | 11.75 / 6.02 |
| Prism 钛金 · 亮 | `F2F5FA / E7EDF6` | `FFFFFF / EBF0F8 / DFE7F3` | `FFFFFF / FFFFFF` | `EAF0F8` | 14.31 / 4.83 |
| Prism 钛金 · 暗 | `0A0B0F / 07080B` | `12141A / 181B23 / 202430` | `13151B / 13151C` | `1C202B` | 12.75 / 6.11 |
| Editorial 编辑暖色 · 亮 | `F7F4EC / EDE7DB` | `FFFEFB / F2EDE2 / E7E0D2` | `FDFBF6 / FFFEFB` | `F0EADF` | 13.39 / 4.72 |
| Editorial 编辑暖色 · 暗 | `131210 / 0E0D0C` | `1A1816 / 22201C / 2B2823` | `1B1916 / 1C1A17` | `25221E` | 12.70 / 6.30 |

### 2.4 精修原则

1. **三层职责即可。** 底层保留现有六列的面、墨、品牌和语义状态色；中层只把确有消费者的 DSH 变量映射到这些角色；顶层只放本插件的线宽、光带颜色和速度。不要改 `--dsw-static-*`、用户字体、圆角或整个宿主动效时钟。Card 与 L1 同白是允许的，靠边线和宿主 elevation 分层，不为追求「每层一个新白色」制造变量。
2. **三个主题要能在没有光效时识别。** Gemini 用蓝白表面，青与紫只占小面积；Prism 用石墨灰、钢蓝和银色边线，禁止拿 Gemini 的彩虹做区分；Editorial 用纸白、炭棕、铜和赭金，连菜单、代码、选中项和星标外晕一起换色。暖色亮态的 elevated 按钮跟纸面，不保留孤立的纯白。现有 AGY 标题与边框硬编码蓝紫 / 彩虹，必须退出这条路径（`surface-css.ts:191–262`）。
3. **先修已有反例。** 暗色信息按钮的白字在三套 normal 背景上为 **3.41 / 3.12 / 3.12:1**，hover 更低至 **2.49 / 2.46 / 2.34:1**（`presets.ts:28–32`、`settings styles.ts:43–44`）。首版保留白字，把三套暗色 normal / hover 分别定为 `#2257B1/#244B9E`、`#365698/#304985`、`#924329/#79381F`，六对均 ≥6.8:1；不要为修一种按钮而全局翻转所有 `label-on-color`（`design-platform.css:408–416`）。Shiki 的 comment 取可读次墨，link 取皮肤链接色，punctuation 取次墨，constant / parameter / string-expression 分别从冷暖强调、数值和字符串角色派生，在代码底复算（`shiki.css:7–30`）。对透明填色一律**先与实际背景合成再算**。
4. **过渡与字重对齐宿主设计语言（E24）。** 状态过渡（hover / selected / 展开 / 浮层出入 / 色彩状态切换）使用宿主的 `--ds-transition-duration*`（0.1 / 0.2 / 0.3s）与 `--ds-ease-in-out`；只有装饰性扫光、转圈等自有运动才用本插件的时长变量。**插件功能性 UI 的 `font-weight` ≤500**，13px 为详情尺寸。该规则同样适用于 Phase 7 的 workbench、settings、tool-card、telemetry 样式：撰写本版时 `theme-engine/styles.ts:32`（650）、`surface-css.ts:193`（600）、`tool-card styles.ts`（600 / 650）、`workbench styles.ts`（多处 600）、`settings styles.ts`（600）仍超限，须降到 ≤500，并用 `--ds-*` 取代硬编码过渡。
5. **静态一致性（`html[data-agy-static="true"]`）。** 所有自有动画都必须同时受「用户静态开关」与 `prefers-reduced-motion` 约束。现状只有 `workbench styles.ts:285–289` 同时处理两者；`tool-card styles.ts` 的状态转圈（`agy-acp-spin`）只响应系统偏好，`telemetry styles.ts` 的环 / 动画也须补 `html[data-agy-static="true"]` 规则，`animation: none` 之外，静态下状态用形状或文字编码，不能退成无信息的空圈。
6. **对比度门槛（D4、D5）。** 正文 ≥7:1；次文、链接、代码注释、语法色 ≥4.5:1；承担控件边界、选中、焦点的线 ≥3:1。不建开发期脚本：新增色在评审与单元测试中以源码色值静态复算（透明色先合成），**纯文档变更不触发运行验证**。

## 3. Track 2: Stylized "Glyph-to-Graphic Flowing" Effect Architecture

### 3.1 先区分两种画布对象

先区分两个对象：Hero 标题前的原生后备标记是 **SVG 鱼**（`EmptyHero.tsx:102–127`）；官方品牌包还可以在 `conversation.hero.frame` 里另外挂载 **`canvas[data-home-whale]`**（`brand index.ts:16–20`、`PixelWhale.tsx:42–57`）。后者有自己的点击播放、可见性与销毁逻辑（`whale renderer.ts:192–225`）。当前插件的「所有后代 canvas 透明」既不是槽位接口，也不是停机操作（`surface-css.ts:83–97`）。**三种范式都不得借用它的绘图上下文，或用通配选择器隐藏它。**

### 3.2 三种范式横向对比

下表的容量是**单独采用该渲染器**相对基线的 gzip 增量估算，不含共用状态机与令牌。FPS 指目标设备上的绘制目标，不是「使用 SVG / CSS 就必然由 GPU 合成」的承诺。

| Paradigm | Visual Mechanism | Mount Anchor | GPU/FPS & Bundle Cost | 0-GPU Static Fallback | Failure Modes |
|---|---|---|---|---|---|
| A · Hero 微符点阵场 | 将 `· + ◇` 画为几何笔画，预置约 120–180 个点位；一次波前使散点聚成四角星轮廓，再停住。只在小画幅内绘制，不采集指针轨迹。 | 既有 `conversation.hero.frame` 内**插件自有**装饰层；仅独立 Hero、非 embedded、可见且自定义皮肤时挂载；`children` 原样保留（`ConversationContent.tsx:203–220`、`hero register.tsx:91–99`）。 | 上限 320×160 CSS px、像素比 1.5；单 RGBA 缓冲约 0.44 MiB，24 FPS、每次 ≤1.2s，单帧绘制预算 4ms；约 **3–5 KiB**。亮色用深墨微符，暗色减密度而不靠 blur 提亮。 | **不创建 Canvas 上下文，也不启动帧循环**；改用一枚预定形 SVG 点阵星。 | 高像素比放大缓冲；Canvas 与官方品牌层争夺视觉焦点；隐藏但未取消的帧循环；自适应尺寸重绘。无 2D 或超预算即退为 C 的静态图。 |
| B · SVG Optical Morph | 约 8–16 个矢量微符，汇聚成同拓扑四角星路径；单层渐变描边沿轮廓扫过。不同拓扑不强行插值，改交叉淡化。 | 既有 `conversation.hero.brand.mark` **已获选的标记内部**，不另注册一个竞争 single 槽；复用已有轮廓和每实例唯一 SVG ID（`hero register.tsx:147–150`、`BrandIcons.tsx:5–43`）。 | ≤64×64 px、≤20 个图元，目标 60 Hz，活动约 0.9s、归属本效果的绘制预算 ≤2ms / 帧；约 **1.5–3 KiB**。亮色以轮廓为主，暗色减少高亮面积。 | 直接渲染终点 `path` 与定色描边；**不挂载** SVG 动画节点、渐变动画或滤镜。仅设 CSS `animation:none` 不能用来保证 SVG 内部动画停止。 | 路径不匹配会跳形；渐变 ID 撞车会串色；描边 / 渐变变化仍可能重绘；若与彩蛋写同一个 transform 会打架。 |
| **C · 局部字符晶格（推荐）** | 4–6 个点、短线和菱形，在约 **480ms** 内位移并淡成原有标记轮廓，再有一条短高光收尾。改变的是「散 → 聚」的可见形态，不做逐字变形。 | 只用既有 34px 标记位（`EmptyHero.tsx:139–158`）；AGY 汇成四角星，DSH 自定义皮肤保留鲸鱼轮廓，不以四角星冒充当前引擎（`hero register.tsx:60–87`）。首版不另挂 Active 中央徽标，工作提示由输入边框负责。 | ≤38×38 px、至多两个活动图组；目标 60 Hz、≤1ms / 帧、约 **0.6–1.5 KiB**；首次出现一次，允许显式交互重播，不空闲循环。三套皮肤读 §4.3 色板，不新增图片或字体。 | 同一轮廓加两枚固定刻点；用皮肤墨色和轮廓区别明暗。不调度 rAF、不使用滤镜、不启动装饰计时器。 | 过小会看不出晶格，因此保留实体终点轮廓；若品牌槽被别的插件赢得，**放弃此效果**，不越过槽位往标题旁补插节点。 |

**实现形态补充（E08、E29）：**

- **合成友好的流动高光（E08）。** 本插件**自有**光带节点用 `overflow: clip` 裁切，环内放一个被 `transform: rotate()` 旋转的高光层（斜切光泽）；`@property` 角度只用于**静态**渐变定形，**严禁逐帧动画**一个 `@property`；不留常驻 `will-change`（仅在动画前后短时设置并随即移除）；模糊只给不参与动画的贴图。`overflow: clip` 只落在插件自有节点上，**不得**落到 `[data-composer-card]` 或其祖先（§4.5）。现有以 `@property` 逐帧驱动遮罩环与 18px 外晕的做法（`surface-css.ts:9–18、241–288`）按此替换；Magic UI 式 `background-position` 动画不是合成路径，不采用。
- **读取墨色（E29，仅在确有需要时）。** 若 Canvas / SVG 将来必须读取正文墨色，读 `body` 的计算样式（令牌浅深两套都声明在 `body`，读 `:root` 为空），且**先临时禁用本插件自己的样式表**再读，读完恢复，否则读到的是自己替换后的值。范式 C 默认全走 CSS 变量，不需要此路径。

### 3.3 推荐与 85% 性价比裁减

**85% 性价比边界：选 C，不并上 A 和 B。** 这里的 85% 是设计取舍，不是用户调研结果：把「能认出字符聚形」计 35 分、「能看出流向」25 分、「三种材质可辨」15 分、「不干扰输入与阅读」10 分，局部标记已覆盖这 85 分；放弃的是整屏粒子场、真实连续路径变形、指针吸附、色散滤镜和第二个常亮徽标。静态可读性、引擎隔离和无障碍是门槛，不属于可牺牲的 15%。

**范式 C 的实现契约（E11）：**

1. 全部效果只用**一条** `@keyframes` + 每个元素各自的自定义属性（起点偏移、延迟）；动画属性**只有 `transform` 与 `opacity`**。
2. **重播条件仅三类**：首次出现；点击 / Enter / Space 的显式交互；会话 key（Session ID）变化。流式输出、状态变化、重新可见都不重播。
3. **任一交互即时中断**：点击、按键、会话切换立即把图形落到终点，不等动画跑完；原 2 秒彩蛋优先于自动聚形（风险 09）。
4. 同拓扑路径形变可参考官方 Hero 鱼的 SMIL 先例，但挂载处必须同时满足 `(hover: hover)` 与 `prefers-reduced-motion: no-preference`，并叠加本插件静态开关；不同拓扑仍用交叉淡化。
5. 静态或减少动态时直接渲染终点轮廓与固定刻点，不挂载动画节点。

## 4. Track 3: Composer Multi-State Neon Flow FSM

### 4.1 宿主信号溯源

| Signal | Authoritative Source (file:line) | Observation Mechanism | Reliability / Edge Caveats |
|---|---|---|---|

| Hero / Active / 切换中 | `ConversationMainPanel.tsx:17–44`；`ConversationContent.tsx:197–218` | 读**最近的** `[data-conversation-content][data-content-phase]`；真实值为 `hero / active / settling`。`data-conversation-session` 用于核对实例。 | 不用全页第一个 `[data-phase]`：编辑器也有同名属性，含义不同（`DraftEditor.tsx:50`）。`settling` 期间宿主保留但隐藏输入座，不显示、不预热动效（`ConversationRoot.module.css:730–735`）。 |
| 输入框、焦点、输入法 | `ComposerContentEditable.tsx:38–47`；`DraftEditor.tsx:44–65`；`keymap.ts:223–240、264–274` | 真输入面是 `[data-composer-input][role="textbox"]` 的 **contenteditable**，不是 textarea。只观察该节点的焦点、`data-composer-composing`、必要的 `focusin/out`。 | 工具栏按钮、菜单搜索框获得焦点不算「正在写」。编辑器不可编辑也可能是正常提交；不能单凭 `contenteditable=false` 判锁。不要读取或复制输入文本到 DOM 属性。 |
| 草稿、附件、Chip | `input.ts:318–338`；`slots.ts:405–421`；`InputBar.tsx:94–101` | 会话槽的 `useInput` 选择布尔值：有草稿、附件、已认领 Chip、是否提交阶段。`draft` 已是编辑器投影；不用数 DOM 子节点。 | 恢复草稿、粘贴、仅附件均可进入「有待发内容」。视觉上的键入和「宿主允许发送」不是一回事；例如只有空格时可有编辑反馈，但不亮起虚构的可发送状态。 |
| 提交瞬态 | `input.ts:326–334`；`InputBar.tsx:158–175` | `phase ∈ {adjudicating, submitting, sending}` 才表示输入机器在处理一次提交；同值也落在编辑节点 `data-phase`。`claimed` 本身不是正在提交。 | **不监听 Enter / 点击来猜提交**，不调用提交动作。按钮的 `aria-busy` / `data-sending` 仅指 `sending`，不是「模型正在思考」（`InputBar.tsx:570–587`）。排队投递不等于开始新一轮。 |

| 模型工作、流式、工具期间 | `SessionSnapshot:69–93`；`InputBar.tsx:75–85`；`status.ts:15–33` | 优先读**同一会话** `useSession(s => s.running)`。根级 `useSessionStatus` 是以 Session ID 为键的 Map，可作缺失绑定时的辅助证据。 | `running` 足以统一表现工作期，不足以声称「这一帧是在思考 / 吐字 / 调用某个工具」。状态 Map 的 `undefined` 是未知，不是 idle。`pendingSubmissions` 是已接受但未归档的本地回显，不是 busy 开关；`completionFailed` 是未读完成状态，不是当前输入错误。 |
| 异常、不可编辑、无工作区 | `SessionSnapshot:73–93`；`ConversationContent.tsx:150–175`；`InputBar.tsx:158–175` | 读本次会话的 `promptError`、`openState/openError`、`removed`；必要时只读 `ctx.conversation.blocks.storeFor(sessionId)` 的有无（`composer-blocks.ts:4–24`），或编辑器的 `aria-disabled`、工作区触发标志。 | 无工作区时卡片仍可打开选择器；模型 block 时模型选择位仍应可点。`pendingInteraction` 不自动等于锁；宿主如接管输入面，主题应让位，而不是把接管界面画成红色。 |
| 引擎、静态偏好、换会话 | `engine store.ts:21–39、126–145、318–332` | 引擎 Store 负责 family、设置和根级 `data-agy-static`，**不负责模型 running**。会话卡状态按 occurrence 和 Session ID 单独订阅。 | `switching` 是切引擎，`runtime.locked` 是引擎 / 模型选择锁，均不能映射为输入被锁。双保留交接时插件有意暂持旧皮肤（`engine store.ts:319–321`），但旧会话的「工作中」不能带到新卡。 |

### 4.2 投影位置与优先级

**投影位置与优先级。** 建议在已有的 `conversation.input.overlay` **list** 槽注册一个不占空间、不可聚焦的插件标记，只带拟新增的 `data-agy-composer-state` 与 `data-agy-run-state`；它们**不是 DSH 自带属性**。由所属卡片通过语义锚点读取，不把任一会话的 busy 写到 `html`。已有会话才渲染这个槽（`slots.ts:301–320`、`InputBar.tsx:461–474`）；没有会话时用宿主 inert / 工作区标志作静态回退。链式接管会把驻留输入树设为 `display:none`，不能把「还挂着」当成「还可见」（`scoped-slots.tsx:1563–1581`）。

优先级固定为：**未启用 / native / settling / 不可见 → 不绘制；当前错误或真实锁定 → 模型工作 → 提交中 → 有草稿或输入法组字 → 编辑器聚焦 → 空闲**。输入和模型事实分别保存：模型工作时可以继续写草稿，主边框不来回跳；工作结束后直接恢复此时的草稿或焦点状态。每次换 Session ID、换卡、卸载或退出皮肤均作废旧定时器和回调。状态源未知时可显示普通输入边界，不能宣称模型空闲。

**防御式读取与失效降级（E18）。** 读取槽位 props 时**嗅探**：`useInput` / `useSession` 等 `use*` 存在且为函数才调用，缺失则回落到宿主 inert / 工作区标志，并视为「状态未知」；不得因缺失而抛错或阻塞渲染。每个 DOM 语义锚点（`[data-composer-card]`、`[data-composer-overlay]`、`[data-conversation-content]` 等）都必须写明**失效即静默降级（fail-open）**：锚点找不到时本卡不绘制装饰、不重试扫描、不改宿主节点，且不得牵连其他锚点（旧版曾出现一族结构锚同时失效）。

**细分状态非契约（E16）。** 思考 / 吐字 / 工具的细分只能来自 `[data-streaming]`、`[data-chat-flow-kind]`、`[data-variant=think]` 等 DOM 属性，它们不是公开 store，**不属于本契约**：不得成为状态机输入、验收项或必选依赖；若将来做成可选增强，必须独立开关并在缺失时回落「工作中」（§6 第 4 条）。

### 4.3 六套霓虹色板

这些是装饰角色，**不是正文色**。表中「主 / 副 / 作业 / 错误」供下表所有状态共用；正常文字始终使用 §2.3 的语义墨色。锁定用可读警告墨而不是错误红：亮 `#735014`、暗 `#E7BE7A`，并配不同形状。

| 皮肤 | 亮：主 / 副 / 作业 / 错误 | 暗：主 / 副 / 作业 / 错误 |
|---|---|---|
| `gemini-optical` | `#1A52D6 / #00667B / #6341A4 / #A92339` | `#72B6FF / #69D3DA / #BDA8F3 / #FF9EA9` |
| `prism-titanium` | `#365779 / #496273 / #594E78 / #A12C42` | `#93B6DA / #B9CBD6 / #B4ADD0 / #F0A2B0` |
| `editorial-warm` | `#A53F20 / #775710 / #834758 / #A12C37` | `#EB9678 / #DDB665 / #E0A39B / #F3A099` |

### 4.4 状态转换与视觉规格

表内 **H / A** 分别是 Hero / Active；半径是**卡片向外的光带范围**，透明度只作用于外带，不作用于卡片、文字或焦点线。顺、逆时针均以观察者面对卡片为准。首次入态才点火，不因每个字符或流式片段重启。

| Phase (Hero/Active) | State | Enter/Exit & Debounce | Neon Border & Halo Spec (per Theme) | 0-GPU Static Visual Encoding |
|---|---|---|---|---|
| H / A | `idle-empty` | 无更高状态、无草稿 / 附件 / 组字、编辑器未聚焦。清空后稳定 100ms 进入。 | 中性 1px 线。H 首次显现可沿顶边顺扫一次 1.2s，外带 2px / 0.08，随后停；A 不扫、0px / 0。 | 单根连续细线，无刻点。 |
| H / A | `focused-idle` | 真实编辑器聚焦且空；立即显示键盘焦点指示。离焦后延迟 80ms 复判，工具栏焦点不延续编辑脉冲。 | 主色 2px 焦点线；H 顺扫一次 0.9s、4px / 0.16；A 顺扫一次 0.6s、2px / 0.09。之后为稳态。 | 2px 实线加两枚对角刻线；保留宿主键盘焦点。 |
| H / A | `typing-active` | 首个草稿变化、组字开始、仅附件或已认领 Chip 均可进入。连续键入不重启；组字结束后从最新快照复判。非空草稿失焦，保留标识但停止扫光。 | 主 → 副双色短段。H 顺扫 0.85s 一次、5px / 0.20；A 顺扫 0.55s 一次、2px / 0.12。清空稳定 100ms 后退出。 | 实线左缘加**两道短平行刻线**；不依赖双色才能识别。 |

| H / A | `submitting` | 真实提交阶段持续 60ms 才画；更快的事务允许跳过。离开后立即复判错误、running、草稿；不凭按钮按下提前显示成功。 | 主 → 作业色，向发送端单向收束一次。H 0.48s、4px / 0.18；A 0.36s、2px / 0.10。长提交停在终点，不无限闪烁。 | 固定单向箭头刻口，保留宿主自己的发送进度。 |
| H / A | `model-working` | 当前会话 running 连续 120ms 入态；明确 false 稳定 220ms 退出。短工具间隙不翻色。换会话、隐藏、错误或锁定不等待退出延迟。运行中再投递或编辑仍保持本态。 | 作业 → 副色，窄光段逆时针；H 3.6s / 圈、6px / 0.22；A 6s / 圈、3px / 0.13。仅可见且运行时循环。无需逐 token 更新。 | 同一边上**三段不等长实线**及固定作业标记；与「有草稿」的双刻线区分。 |
| H / A | `error-or-locked` | 已证实的当前提交 / 打开错误、移除、block 或无工作区立即进入。锁随事实解除；提交错误在清除或新的真实重试时撤销，不把历史错误粘到新一轮。 | 不旋转。错误用错误色、断口；锁定用警告墨、闭锁形。H / A 均 0px / 0 外晕。不遮挡恢复操作，也不把正常工作当故障。 | **错误＝断线＋叹号；锁定＝虚线＋锁形**。沿用宿主错误文案或可访问说明，不重复播报。 |

**状态判定决策表（E14）。** 视觉状态由**唯一一张**确定性决策表给出：自上而下取第一条命中；相同输入事实必得相同结果；不另设分散的 `if (error) return …`。毫秒值为设计阈值，待真实会话回归。

| 序 | 命中条件（事实） | 状态 | 入态确认 | 退出 / TTL | 证据与禁例 |
|---|---|---|---|---|---|
| 0 | 未启用、native、`settling`、不可见、被接管、锚点缺失 | 不绘制 | 立即 | 事实恢复后从当前事实重算 | 不播放错过的动画 |
| 1 | 已证实的当前 `promptError`、`openError`、`removed`、模型 block（`blocks.storeFor` 有值）、无工作区 | `error-or-locked` | 立即 | 事实消失即退；提交错误在清除或**新的真实重试**时撤销；无时间自动清除 | **必须有证据**：自动重试中、历史错误、`completionFailed`、`pendingInteraction`、`switching`、`runtime.locked`、`contenteditable=false` 单独都不升级为该态 |
| 2 | 同会话 `running === true` | `model-working` | 连续 120ms | 明确 `false` 稳定 220ms；换会话 / 隐藏 / 进入 1 立即退 | `undefined` 是未知，不是 idle |
| 3 | `phase ∈ {adjudicating, submitting, sending}` | `submitting` | 持续 60ms | `phase` 离开即退并复判 1→2→4；长提交停在终点 | 不监听 Enter / 点击猜提交 |
| 4 | 有草稿、附件、已认领 Chip，或组字中 | `typing-active` | 立即 | 清空稳定 100ms；非空草稿失焦保留标识、停止扫光 | 不读取输入文本 |
| 5 | 真实编辑器聚焦且空 | `focused-idle` | 立即 | 离焦 80ms 后复判（先走微任务复查，见下） | 工具栏 / 菜单搜索框焦点不算 |
| 6 | 其余 | `idle-empty` | 清空稳定 100ms | — | — |

每个瞬态的**兜底失效**：换 Session ID、换卡、卸载、退出皮肤、状态源变为未知时，一律作废该卡全部定时器与回调，并回到普通输入边界，不继承上一会话的 busy。该表即 §4.2 优先级的可执行形式，两者冲突以本表为准并同步修订 §4.2。

**编辑意图捕获（E15，免定时器）。** `typing-active` 的「正在写」不靠计时器猜：用一个 `WeakSet<HTMLElement>` 记录处于编辑意图的输入节点——`beforeinput`、`input`、`compositionstart`、`pointerdown`（落在编辑面）时加入；`focusout` 时**不立即移除**，排一个**微任务**复查 `document.activeElement` 与组字标记后再决定。毫秒阈值（100 / 80ms）**只用于消退**，不用于判定进入。监听挂在本卡输入节点上并随卡卸载移除，不监听 `document` 级别，不读取或复制文本。

**响应式与触控（E23）。** 光带与间距随**容器**收窄：`@container (max-width: 560px)` 外晕半径与光带间距减半、`@container (max-width: 460px)` 再收窄并取消 H 态额外外带（对应宿主 `InputBar.module.css:324`、`ConversationRoot.module.css:178` 断点）；hover 效果一律包在 `@media (hover: hover)` 内，触控设备不依赖 hover 呈现状态；`@media (pointer: coarse)` 下插件自有文本输入 / 搜索框字号 ≥16px（防 iOS 缩放）；最小视口 390px 不横向溢出。

**可达性例外：** 默认主视图中，`session.running` 本身就会使会话进入 active（`snapshot.ts:17–33`、`ConversationMainPanel.tsx:23–44`），所以 **Hero × model-working 是防御性规格，不是承诺可稳定截图的产品态**。第一条提交也可能从 Hero 直接转 Active 而跳过可见提交帧（输入框保持挂载：`ConversationContent.tsx:197–217`）。验收应验证「同一张卡无闪烁地过渡」，不得为了凑图而强留 Hero 或延迟宿主切换。

### 4.5 层叠与可读性契约

- `[data-composer-card]` 保持 `position:relative`、`z-index:auto`、可见溢出、**不透明输入底**。不在卡、输入座或其交互祖先上新增 `transform`、`filter`、`opacity<1`、`isolation`、裁切或 `contain:paint`。光带只能画在外缘；后光位于不透明底之后。不能可靠打空中心时，**不生成覆盖矩形**，直接降为 outline / 无模糊描边（既有约束见 `surface-css.ts:220–248`、`InputBar.module.css:54–85`）。Composer 属官方 elevated surface：`border: 0` + `--dsw-elevation-soft`，0.5px 发丝线是阴影第一层（`docs/web-styling.md:29`、`InputBar.module.css:65–72`）；霓虹外晕应**追加在 `--dsw-elevation-soft` 之后**而不是替换它，不得给卡片补 `--dsw-alias-border-*` 实边。`corner-shape` 不继承，宿主只在 `@supports` 内用通配选择器作用于元素及其 `::before/::after`（`ui-theme/src/styles/corner-shape.css:16–25`、`docs/ui-radius.md:52`）；光带若由其他节点绘制，须自行声明同一 `corner-shape` 并受同一 `@supports` 保护，否则内外弧不一致。
- `[data-composer-overlay]` 是卡顶的零高度锚点（`InputBar.module.css:134–140`）。已核实触发菜单与选项弹窗均向上展开、`z-index:100`（`MenuView.module.css:1–28`、`PopupSelectView.module.css:3–21`）；Active 输入座自身是 `sticky`、`z-index:9` 且已有 `will-change:transform`（`ConversationRoot.module.css:601–623`）。这几个数分属不同层叠上下文，**不能用给整卡加大 z-index 来「修」菜单**。装饰不接收指针、不参与焦点、不修改宿主 Portal；键盘选项、点击与滚动都应先到菜单。
- 静态优先：用户静态开关**或**系统减少动态效果，任一为真即撤销新增动画、渐变运动、装饰 timer / rAF、SVG 动画节点、blur、backdrop blur 和常驻合成提示；不是只暂停在半透明中间帧。不可见页面、离屏卡、被接管的卡亦停止调度；恢复可见时从当前事实重算，不补播错过的动画。**「0-GPU」验的是本皮肤无持续工作，不声称整个浏览器或其他插件不使用 GPU。** 另两条规范约束：自动开始、超过 5 秒且与阅读并行的运动落入 WCAG 2.2.2 Pause, Stop, Hide（A 级），静态开关就是「停止」机制，必须易于发现，`model-working` 的循环必须随状态结束而停止；阴影与光晕不计入焦点指示的周长（WCAG 2.4.13 注），键盘焦点只能由常驻实线环承担，不能只靠发光。
- **不透明范围扩到 dock 与 seat（E05）。** 宿主 `[data-phase=active]` 的输入座自带渐变背板，只保证卡不透明时，卡外的 dock 行与 seat 底部 4px 内边距会透出正文。不透明面须覆盖**从 `[data-composer-card]` 到 `[data-composer-dock]` 与 `[data-composer-seat]` 的底部内边距**；做法是给这些语义锚点补不透明底色（来自 §2.3 Card / Base），**不**在卡或其祖先上加 `transform`、`filter`、`isolation`、`z-index`、`will-change`（会造成包含块与层叠陷阱，且 `will-change: transform` 会让 `background-attachment: fixed` 错位）。验收见长草稿、多行输入时卡外无正文透出。
- **遮罩环回退（E09）。** 遮罩环（`mask` + `mask-composite: exclude`）必须包在 `@supports (mask-composite: exclude)` 内，并提供 `@supports not (mask-composite: exclude)` 的**实线边框**回退（outline / 无模糊描边）；全程不使用 `backdrop-filter`，也不生成覆盖矩形。
- **性能守护四件（E10）。** ①**FPS 分层**：按设备能力与可见状态分档（高 / 中 / 低），低档直接用静态边；②**DPR 上限**：任何 Canvas 缓冲用 `min(devicePixelRatio, 1.5)`；③**隐藏即停**：`document.hidden`、离屏卡、被接管卡立即停止调度并销毁资源；④**时间轴后移不补播**：恢复可见或长任务后把动画时间轴整体后移到当前，不快进追赶、不补播错过的动画。任一守护触发都只损失光效，不损失边框或输入。
- **高对比度与强制颜色（E12）。** 显式分支 `@media (prefers-contrast: more), (forced-colors: active)`：关闭光晕、外带、扫光与全部装饰运动；保留§4.4 的**线形编码**（刻线、虚线、断线、箭头口、锁形）；强制颜色下用系统色关键字（`CanvasText`、`Highlight`、`GrayText`）表达边界与焦点，不依赖 `box-shadow`（强制颜色下会被移除）。
- **透明度只做渐进增强（E13）。** 输入面与 Picker 默认**不透明**，这是默认路径而非退路。`@media (prefers-reduced-transparency: reduce)` 仅作进一步增强（例如关闭背景模糊类装饰），它不是 Baseline（Safari 全系不支持、Firefox 默认关闭），**不得作为不透明的前提或兜底**。

## 5. Prioritized Risks & Edge Cases (P0 → P2)

| ID | Severity | Evidence | Failure Mode | Required Design Guardrail |
|---|---|---|---|---|

| 01 | P0 | `controller.ts:22–35`；`ThemeRuntime:189–196、246–248`；`theme-presenter.ts:81–103` | 系统深色、宿主手动亮色时，表面和特效各用一套明暗。 | 读一次真快照，监听真事件；事件不反向重装同一 token 层。以「操作系统与宿主设置相反」验收。 |
| 02 | P0 | `client style.ts:13–31`；`surface-css.ts:220–309、311–361` | `dsh-native`、子模块关闭甚至另一引擎的卡片仍被改色、加边或改层叠。 | 所有**皮肤**规则和装饰挂载都用同一自定义皮肤白名单；非皮肤设置分归原 owner。关闭用无皮肤对照，不只检查 `data-agy-theme` 是否消失。 |
| 03 | P0 | `surface-css.ts:241–288`；`MenuView.module.css:1–28` | 遮罩不支持时形成整块盖板；或提升整卡后压住 `/`、`@`、光标和附件。 | 不透明底是第一条；遮罩能力不明则默认普通外线，并走 `@supports not (mask-composite: exclude)` 实线回退（E09）。在长草稿、多行输入、弹层向上展开时验证命中与可读性。 |
| 04 | P0 | `surface-css.ts:311–361、139–170` | 现有减少动态分支停了转动，却不等于移除了 18px 外晕、11px 标记 blur 或所有 JS 调度。 | CSS 与 JS 共用有效静态条件；切换时直接销毁运行资源。静态状态仍用线形编码，不能退成六个相同灰框。 |
| 05 | P0 | `presets.ts:1–4`；`design-platform.css:408–416`；`settings styles.ts:43–56`；`shiki.css:7–30` | 色表注释声称达标，实际按钮和代码注释却不达标。 | 用真实前景、承载面及 hover / alpha 合成逐对验收；不以整页平均对比度替代。 |

| 06 | P0 | `presets.ts:5`；`slots.ts:405–421`；`ComposerContentEditable.tsx:38–47` | 为读状态而运行时导入宿主 UI 包，或靠构建哈希、标题兄弟次序识别状态。 | 仅 `import type`、注入服务、标准 slot props、语义 `data-*` / ARIA 和插件类。观测失败降级，不复制编辑器、不用全页 DOM 扫描补救；`use*` 防御式嗅探、锚点 fail-open（E18）。 |
| 07 | P1 | `controller.ts:50–65、126–158`；`engine store.ts:318–332` | 外部配置已更新但旧配置仍优先；快速切会话或保存失败时复活旧皮肤、旧 busy。 | 区分已确认配置与本次乐观补丁；按引擎和请求世代收响应。皮肤可暂持，卡片运行状态不可跨会话复用。 |
| 08 | P1 | `useHeroCopySync.ts:12–118`；`EmptyHero.tsx:139–158`；`surface-css.ts:94–97` | 为做字符效果而替换标题、空徽标或宿主 Canvas；文案、辅助名称、原有彩蛋被破坏。 | 图形只在插件标记内；标题仍是真文本。去掉无差别 canvas 规则；无稳定文字锚点就不作装饰，不新增位置选择器。**D2＝甲先行：** 保持现有自定义标题 / 徽标文案行为，但改 DOM 前先核验锚点干净存在，找不到即不改；不再新增 `:has()` 结构选择器，既有的列入后续迁移（乙：迁到插件自有节点承载），若迁移则不改变用户可见功能。 |
| 09 | P2 | `hero register.tsx:25–79`；`surface-css.ts:20–33、165–170` | 点击旋转和聚形同时写同一变换，或流式输出持续反复点火。 | 点击 / Enter / Space 仍触发原 2 秒彩蛋；显式彩蛋优先、压住自动聚形，结束不补播。静态时不给装饰计时器派活。 |
| 10 | P0 | `ConversationRoot.module.css:601–623`；`InputBar.module.css:54–85`；调研 §2.5 第 2 条 | 只让卡不透明，dock 行与 seat 底部内边距透出正文渐变背板；或为修它而加 `isolation` / `z-index` / `will-change`。 | 按 §4.5（E05）补 dock / seat 不透明底；不改卡与祖先层叠属性。长草稿下验收卡外无透字。 |
| 11 | P1 | `surface-css.ts:241–288`；调研 §2.5 第 4 条 | 动画逐帧重绘、常驻 `will-change`、隐藏页仍调度，或恢复可见时补播。 | 按 §3.2（E08）与 §4.5（E10）：只动 `transform` / `opacity`，FPS 分层、DPR 上限、隐藏即停、时间轴后移。 |
| 12 | P1 | `surface-css.ts:311–361`；调研 §2.2 第 4 行 | 高对比度 / 强制颜色下光晕与阴影被吞或残留，仅剩颜色区分状态。 | §4.5（E12）显式分支关光效、保留线形编码并用系统色；纳入验收矩阵。 |

## 6. Unknowns & Unverified Assumptions

1. **运行中配置传播延迟未知。** Host activation 到状态响应的代码已核实（`host themes.ts:4–7`、`theme-state.ts:2–13`、`routes/api.ts:214`），但未实测同一已打开页面在子模块热停用、配置从别页修改时多久收到新值。现有状态刷新与控制器缓存不能充当即时失效保证（`engine store.ts:126–172`、`controller.ts:50–65`）。下游须验证装配失效后重读既有状态的路径；不能用常驻轮询或「请重启」掩盖。
2. **渲染成本未知。** CSS 位移、短虚线、SVG 描边是否独立合成，取决于浏览器、设备、尺寸和像素比；没有证据可声称「纯 SVG 零重绘」。A / B / C 的容量和耗时都须在相同基线下测量。
3. **完整组合对比度未知。** 已给出的比值只覆盖明确的源码色对。第三方主题后装层、系统强制颜色、Darwin 原生玻璃、真实选区和复杂预览内容的最终像素需后验；后装层覆盖同名 token 时，不应由本插件循环抢回（`ThemeRuntime:389–395、441–447`）。
4. **不提供模型细分进度。** 指定公开会话快照能证明「运行中」，不能仅凭这些字段区分推理、文本流、短工具或准确百分比（`SessionSnapshot:69–93`、`status.ts:15–33`）。本方案有意统一显示「工作中」；若将来必须显示细分类别，需要额外、公开且按会话绑定的真值，不能解析消息文案或猜时长。DOM 级细分（`[data-streaming]` 等）按 E16 明确**非契约**。
5. **第三方替换槽位的内部 DOM 未知。** 其他品牌标记赢得 single 槽、其他编辑器替换 resident bar、或第三方菜单使用不同层级时，只保证插件让位、不干预输入；不保证还看得到本插件特效（`hero register.tsx:147–150`、`EmptyHero.tsx:139–158`、`useHeroCopySync.ts:12–23`）。既有结构化 Hero 文案定位也不是宿主给标题和徽标设立的长期属性契约。**已按 D2 拍板「甲先行」**：保持现有文案功能并加锚点自检、找不到即不改；该风险降级为「静默不换文案」而非「改错节点」，根治迁移（乙）排入后续，不属于本版交付。

## 7. Blockers & Skipped Checks

- **BLOCKED：NONE。** 指定的插件和宿主重点文件均可读；本蓝图不依赖缺失文件。取证使用指定提交，插件按当前工作树，不把源码状态当作已部署状态。
- **按任务范围跳过：** 未改写源码，未构建、执行测试、打开运行页面、切换真实配置、重启或部署。未读取凭据；未审查协议、命令执行、数据采集或权限逻辑。对 `/` 与 `@` 的检查限于输入面、视觉挂点和层级。
- **结果口径：** 配置和状态契约为**已查源码**；当前实例的实际激活、截图、最终对比度、键鼠命中、离线请求数、帧率、合成层数、gzip 增量均为 **NOT VERIFIED**，没有记为 PASS。
- **v1.2 范围：** 本次升级只改写 `themes-visual-blueprint.md` 与 `themes-ecosystem-triage.md` 两份文档；E01–E30 的外部证据沿用调研文档的核实标签，**未重新取证**（D7）；未改源码、未构建、未运行。

## 8. Phased Implementation Blueprint (Planning Only)

### 8.1 按依赖顺序实施

| 阶段 | 文件归属与职责 | 完成标准 |
|---|---|---|
| 1 · 修主题边界 | 以 `controller.ts:92–123` 负责启用门、宿主明暗、单一覆盖层及释放；`priority.ts` 只做双引擎选择。独立功能仍由其原模块管理：**`AgentPresetLabel` 隐藏规则（`surface-css.ts:74–80`）与主题皮肤层解耦**，不依赖皮肤启用；**移除无差别 `canvas { opacity: 0 }`（`surface-css.ts:94–97`）**。Hero 自定义文案按 **D2＝甲先行**在 `useHeroCopySync.ts` 内加锚点干净存在自检、找不到即不改，不再新增 `:has()` 并将既有 `:has()` 列入后续迁移；注入样式保留归属标记（E27），根属性退出清理按租约还原或卸载移除（E30）。 | off / native 两种情况都没有皮肤输出，且 `AgentPresetLabel` 等独立功能不受皮肤开关影响；不再隐藏宿主 `canvas[data-home-whale]`；服务缺失安全退回；系统偏好与宿主显式设置相反仍正确；切换不改另一引擎的已保存值；Hero 锚点缺失时不改错节点。 |
| 2 · 补令牌与设置趁手性 | `presets.ts:8–53` 保留六列源数据；按 §2.2 190 令牌核对表（E25）在同一 `theme-engine` 域内补齐有消费者的语义映射，**维持 D6 对 `--dsw-menu-surface-fill` 与 `--dsw-menu-backdrop-filter` 的禁令**；把霓虹与特效变量改随同一 `overrideTokens` 下发，清除 CSS 字面色（E03）。`ThemePicker` 补齐**无障碍四件套**（E19：关闭归还焦点、Esc / 外点关闭、roving tabindex、`aria-expanded / controls / haspopup`）并用 Overlay 面；`ThemeSettings` 按 **E20** 实现乐观应用 + 回写权威 + 失败红字不闪「已保存」、拖动预览松手落盘、恢复默认；设置入口接 `settings.section.icon` 与 `ctx.locale.register`（E21）。 | §2.2 每个缺口都有「改哪条语义映射」或「为何可沿用宿主派生」的答案；静态色对单测与评审先过暗态白字和亮态注释反例（D4、D5），再放行六套表面；Picker 键盘闭环与焦点归还可用；设置保存失败不伪报成功。 |
| 3 · 投影输入状态 | 拟新增 `theme-engine/composer-state.ts`：按 **§4.4 唯一决策表（E14）**将小型只读事实映射为单一视觉状态，落实证据门控 `error-or-locked`、TTL 与退出条件；编辑意图用 `WeakSet` + `beforeinput / input / compositionstart / pointerdown / focusout` 微任务复查捕获（E15，毫秒阈值只用于消退）；输入槽适配器对 `use*` props 做防御式嗅探并确保锚点 fail-open（E18）。引擎 Store 不收纳草稿、消息或流式文本；DOM 细分选择器不进契约（E16）。 | 相同输入事实得到相同结果；快速打字、IME、附件、排队、失败重试、切会话、两个并存卡片均不会相互点火；无会话仍能打开工作区选择器；缺失 props 或锚点时静默降级不抛错。 |
| 4 · 先静态边，再开运动与 Seam 对齐 | `surface-css.ts:220–309` 拆出输入框规则；拟新增 `theme-engine/motion-policy.ts` 统一静态 / 减少动态 / 不可见 / 高对比度条件。先交付六种静态线形编码及 `prefers-contrast: more` / `forced-colors: active` 分支（E12）；不透明面从 `[data-composer-card]` 扩到 `[data-composer-dock]` 与 `[data-composer-seat]` 底部内边距（E05），不透明默认、透明增强仅作渐进（E13）。动效改用 `overflow: clip` + `transform` 旋转高光，禁逐帧动画 `@property` 与常驻 `will-change`（E08），遮罩加 `@supports not (mask-composite: exclude)` 实线回退（E09），配 FPS 分层 / DPR 上限 / 隐藏即停 / 时间轴后移（E10），并按容器断点与触控地板收窄（E23）。**同步对齐 Phase 7 全域 CSS（E24 + 静态一致性）**：`theme-engine`、`workbench`、`settings-panel`、`acp-tool-cards`、`telemetry` 状态过渡用 `--ds-transition-duration*` 与 `--ds-ease-in-out`，`font-weight` ≤500，且 `acp-tool-cards` 转圈与 `telemetry` 环/动画补齐 `html[data-agy-static="true"]`。 | 关闭所有装饰光晕及强制颜色下仍能辨认六态；长草稿时卡外 dock / seat 无正文透出；选区、光标、附件、菜单可读可点；运动层出错或触发性能守护最多损失光效，不损失边框或输入；Phase 7 各模块无 `font-weight > 500` 或漏静态开关的动画。 |
| 5 · 接入 C，不改标题所有权 | 拟新增 `theme-engine/GlyphMark.tsx`，只消费色板、运动许可和显式交互；按 **E11** 用**一条** `@keyframes` + 每元素自定义属性只动 `transform` / `opacity`（不依赖 `body` 读色；若将来确有需要，须禁用自有样式表后读 `body` 计算样式，E29）；仅首次、click / Enter / Space 或会话 key 变化重播，任一交互立即中断。复用 `BrandIcons.tsx:5–43` 的轮廓与 `hero register.tsx:147–150` 的已有 Hero 席位；`useHeroCopySync.ts` 继续独占文字同步、锚点自检与恢复（D2＝甲先行）。 | 星标表意、原 2 秒彩蛋、键盘触发、自定义标题 / 可缺省徽标保持兼容。静态直接显示终点。原生模式和未获选槽位不留下画布、占位或额外层叠。 |

### 8.2 下游验收矩阵

这是**覆盖清单，不是要求建立视口 × 主题的大型浏览器脚本**。纯状态组合按表核对；真实页面只选能暴露风险的代表场景，不能把防御性 Hero 工作态冒充线上实测。

| 验收面 | 覆盖 | 可证伪的通过条件 |
|---|---|---|
| 隔离与恢复 | 两种引擎；每种分别选三个自定义皮肤及 native；另验 `./themes` 关闭。宿主亮、暗、system，至少一次**操作系统偏好与宿主设置相反**。 | 未选引擎的配置不变；当前只有一个本插件覆盖层（含插件霓虹 / 特效变量）；切回 native、停用或卸载后，宿主及别家的 token 恢复，输入卡 / 标题 / 菜单无本皮肤残留；`AgentPresetLabel` 等独立功能仍按自身开关工作。 |
| 皮肤、可读性与设计对齐 | 六套色表 × §2.2 各模块；含 normal、hover、selected、focus、反相控件、代码注释 / 链接、390px 最小视口、`@container`（560 / 460px）、`(pointer: coarse)` 及 Phase 7 模块。 | 正文 / 输入 ≥7:1，次文 / 链接 / 注释 ≥4.5:1，必要非文字指示 ≥3:1（按最终合成底静态核验）。不存在漏染；无 `font-weight > 500`；状态过渡走 `--ds-*`；dock / seat 底部无透字。 |
| 状态与交互 | Hero / Active × 六态；另含 settling、无工作区、换会话、embedded、IME、仅附件、运行中继续写草稿、快速失败 / 重试、缺少槽位 props / 锚点。 | 状态遵守决策表优先级与毫秒阈值；快速提交可以跳帧、不能假报成功；短工具不闪烁；离开工作态恢复当前草稿而非一律回 idle；锚点缺失 fail-open 不报错。不可达组合注明原因。 |
| 浮层、命中与辅助功能 | 两阶段分别打开 `@`、`/` 与 `ThemePicker`；长草稿、菜单向上展开、键盘选择、Esc / 外点关闭与焦点归还、`elementFromPoint` 命中测试、模型 block 恢复；另验 **`prefers-contrast: more` 与 `forced-colors: active`**。 | 菜单一直在光带上方，焦点可见，**`elementFromPoint` 在输入面、发送键、触发菜单项上命中真实目标不被装饰截获**，不新增 Tab 停靠点。高对比度与强制颜色下光效关闭、线形编码与系统色边界清晰。 |
| 性能与离线预算 | 同设备、同浏览器、同 60Hz 显示条件，与无皮肤基线对照；各记录 10 秒键入、工作、静态。比较同构建配置的客户端产物。 | 默认 C 路线的皮肤增量 **≤8 KiB gzip**；新增外部字体 / 图片 / CDN 请求 **0**；目标动态帧间隔 p95 ≤20ms、皮肤引入的主线程与绘制增量 p95 ≤2ms、额外活动合成层 ≤2，无 `@property` 逐帧动画与常驻 `will-change`，不出现归因于皮肤的 >50ms 长任务。超预算先去外晕、再去运动，**保留状态编码与不透明输入面**。 |
| 静态与清理 | `html[data-agy-static="true"]`、系统 `prefers-reduced-motion` 分别单开、双开、双关；覆盖输入流光、Hero、**`acp-tool-cards` 转圈与 `telemetry` 环/动画**；运行中切换，随后隐藏、切会话、卸载。 | 任一静态条件成立的下一次呈现即定格；观察 10 秒，归属皮肤与 Phase 7 动画的持续动画、活跃 rAF、循环 timer、动态滤镜重绘均为 **0**。重新可见后时间轴后移不补播，未取消回调不回写旧卡。 |

## 修订记录

- v1.1（2026-12-05）：依据官方规则修订四处——①明暗写法不得读写 `body[data-ds-dark-theme]` 与 `html[data-ds-theme-source]`（§2.1）；②霓虹外晕追加在 `--dsw-elevation-soft` 之后、`corner-shape` 不继承（§4.5）；③WCAG 2.2.2 停止机制、焦点只靠实线环（§4.5）。依据与外部证据见 [themes-ecosystem-triage.md](themes-ecosystem-triage.md) §2.2。
- v1.2（2026-12-05）：锁定 [themes-ecosystem-triage.md](themes-ecosystem-triage.md) §5 **方案二（默认拍板 D1–D7）** 并按其 §3.2 升级为 v1.2 设计契约——①D1–D7 拍板（D2＝甲先行并隔离 `AgentPresetLabel` / 移除无差别 `canvas { opacity: 0 }`；D3 排除 E22 快捷键；D4 排除 E26 开发期对比度脚本，维持评审与单测静态复算；D5 维持正文 ≥7:1；D6 维持 `--dsw-menu-surface-fill` / `backdrop-filter` 禁令；D7 不再补读外部仓）；②并入 E03、E25（190 令牌核对表）、E24（`--ds-transition-*` / `font-weight ≤ 500` 及 Phase 7 样式与 `html[data-agy-static="true"]` 齐平）；③并入 E08、E11、E29（合成友好旋转高光、范式 C 单 `@keyframes` + 交互即停、`body` 禁表读色口径）；④并入 E05、E09、E10、E12、E13、E14、E15、E16（显式非契约）、E18、E23；⑤更新 §8 分阶段职责（含 E19 浮层四件套、E20 设置反馈、E21 本地化/图标、E27/E30）与验收矩阵（`elementFromPoint` 命中、`prefers-contrast: more` / `forced-colors: active`、系统与宿主相反明暗、Phase 7 静态一致性）。
- v1.2 实机视觉校准补充（2026-12-05，用户 `:3181` 实机拍板）：①外环与光晕改贴 `[data-composer-card]` `inset: 0` 与宿主 [corner-shape.css](../../../deepseek-harness/packages/client/ui-theme/src/styles/corner-shape.css) 同款 `superellipse(1.5)`，消除圆角错位；②鼠标点击 `focused-idle` 取消实心蓝色 `outline`，仅在 `html[data-input-modality="keyboard"]` 下保留 2px 键盘焦点环；③恢复「雷霆彩虹」多色霓虹环（`--agy-ring-prism`）、背晕（`.agy-acp-composer-aura`）与卡片顶缘纯合成 `transform/opacity` 轻量字符流光粒子（`.agy-acp-composer-sparks`），静态模式（`0-GPU`）/ 减少动态 / 高对比度下维持 100% 关停退化；④输入槽可选服务改经 `ctx.inject(['conversation'], ...)`（`createOptionalBlockService`）且选择器匹配宿主 `<div data-slot-item>` 包装层。
