# `./themes` 生态调研与增强提案（pre-dev-triage）

> 日期：2026-12-05。基线：DSH `0.2.3-alpha.3` @ `841f76d3c51966375ebed9b25512ebce4ac02079`；官方 `master` 当日与该提交 `identical` [已检索元数据]。配套设计契约：[themes-visual-blueprint.md](themes-visual-blueprint.md)（**v1.2**，已并入本文件 §5 默认拍板的方案二提案）。
> 状态：**已锁定（方案二·默认拍板已并入蓝图 v1.2）**。本文为只读调研与拍板记录：未改源码、未构建、未运行任何外部仓库；拍板详情见 §5。
> 沿用硬约束：[architecture-and-plan.md](architecture-and-plan.md) §0 与 §3.3（不覆写 `--dsw-menu-surface-fill` 与 `backdrop-filter`、不依赖 CSS Module 哈希类）；不复制 GPL / AGPL / 无许可证源码；不读取凭据。

**结论先行**：「GitHub 与社区里 DSH 插件非常多」属实（目录中两个类目合计 3,404 个仓），但没有任何一个现成插件能直接搬进 `./themes`：高星皮肤几乎都靠 CSS Module 哈希子串定位宿主元素；逐仓统计过「静态开关」的 35 个对象里 0 家实现；没有一家验证过正文 7:1。真正值得吸收的是四类**做法**——官方规则对齐、合成友好的流光实现、状态决策表与免定时器去抖、设置与浮层的趁手性细节。

## 证据记法

- 核实标签：**[已查源码]** 读过本机或只读克隆的源码与仓内文档；**[已核实文档]** 读过官方网页或本机实测席位卡；**[已检索元数据]** 仅取 `gh api` 元数据或目录条目。
- 外部引用写作 `owner/repo@sha7:路径:行号`。克隆件只读放在仓库外暂存目录、核对后删除；复核时按 `@sha7` 重新克隆即可。
- ★ 与 `pushed_at` 为 2026-12-05 经 `gh api` 采样的元数据，只说明活跃度，不代表质量。
- 本机插件与宿主文件的简称沿用蓝图「证据记法」；`W/` 指 `/home/ubuntu/dsh-custom-plugin/`。

## 1. 需求拆解与语义定性

- **核心目标**：用 GitHub 与社区的一手证据增强 `./themes` 蓝图，重点是前端视觉质量与操作趁手性，并把增强后的内容落盘到 `docs/`。
- **什么算做完**：(1) 生态摸底有数、每条结论可追溯；(2) 每条增强提案标明来源、复用层级（L0–L4）与对蓝图的改动点；(3) 给出可直接拍板的选项；(4) 只写 `docs/`，不碰源码。
- **硬性边界与排除项**：蓝图五条硬不变量、架构文档 §3.3 锁定项与上文沿用约束；本次按指令未做构建、运行、截图、部署，运行期表现一律 NOT VERIFIED。
- **提及项语义分类**：
  - **A 硬约束**：锁定提交；不得运行时 import 宿主 UI 包；只用语义选择器；零外部资源；静态 / 减少动态 100% 退化；输入区不透明；对比度门槛；只写 `docs/`。
  - **B 参考锚点**：GitHub 与社区的 DSH 插件（只取「UI 交互与宿主接缝」这一层，不取整仓代码）；`awesome-dsh-plugin` 目录；官方仓文档与 UI 技能。
  - **C 知识起点（已隔离并逐条验证）**：① 把三套预设注册为宿主一等主题；② 用 `conic-gradient + @property` 做流动边框；③ 调研前给出的参考仓 `razvanilin/css-loaders`；④ 「DSH 插件非常非常多」的判断。验证结果依次见 §2.2 第 1 行、§4、§2.4、§2.1。
  - **D 负向边界**：零外部依赖与 CDN；不做重型浏览器测试矩阵；不超范围重构；不写业务实现代码。
- **默认假设 / 待确认歧义**：落盘位置取蓝图所在的插件仓 `docs/`；是否提交 git 未指定，默认不提交。两者均为次要歧义。真正需要拍板的 7 项见 §5。

## 2. 调研发现与排雷记录

### 2.1 检索词与生态规模

- 仓库检索：`"deepseek harness"`、`deepseek-harness`、`dsh-plugin`，以及 topic `deepseek-harness` / `dsh-plugin`。代码检索（命中上限 100，只能当下限）：`"conversation.composer.dock"`、`"overrideTokens"`、`"conversation.hero.frame"`、`"data-composer-card"`。npm 未检索。
- 宿主生态边界：官方仓 `deepseek-ai/deepseek-harness` ★291,040、MIT、`pushed_at` 2026-11-28，`compare 841f76d3...master` 返回 `identical`——本机锁定提交就是上游最新 [已检索元数据]。
- 取证方法：七个互不重叠的范围并行只读核验（外部主题 6 仓、外部特效 8 仓、外部趁手性 10 仓、本地视觉装饰 11 仓、本地客户端增强 12 仓、宿主原生文档与主题服务、Web 平台与 WCAG 一手来源），合计 47 个 DSH 插件仓；支柱性外部引用由主代理再抽查。

| 口径 | 数值 | 证据 |
|---|---|---|
| `awesome-dsh-plugin/awesome-dsh-plugin` 目录 | README 14,920 行 / 5.4 MB；「UI Enhancements」2,884 个仓，「Themes & Appearance」520 个仓 | [已核实文档] 本地缓存统计 |
| 焦点类目条目数（两段合计，按描述关键词，可重叠） | 主题 / 皮肤 643；输入框 703；玻璃 / 模糊 217；状态指示 132；设置 100；流光 / 霓虹 114；Hero 40；无障碍 / 减少动态 30 | 同上 |
| 焦点仓库元数据解析 | 抽取 603 个仓，565 个可解析 star / 许可证 / `pushed_at`，38 个已删除、改名或私有 | [已检索元数据] |
| 代码检索（下限） | `conversation.composer.dock` ≥61 仓；`data-composer-card` ≥51；`conversation.hero.frame` ≥32；`overrideTokens` ≥26 | [已检索元数据] |
| 提到无障碍或减少动态的条目 | 合计约 30 条，不足两段条目的 1% | 本地缓存统计 |

按 star 排序的类目头部（均 [已检索元数据]，★ 为采样值）：

| 类目 | 头部仓库（许可证） | 备注 |
|---|---|---|
| 主题 / 皮肤 | `webkubor/dsh-bloom-theme` ★344（MIT）、`NoNameLeGo/dsh-catppuccin-theme` ★89（MIT）、`Tkingxiao/dsh-any-background` ★64（MIT） | 三者均已源码级核验，见 §2.4 |
| 玻璃 / 半透明 | `d-dev0101/open-sea-skin` ★395（MIT）、`SLin-code/dsh-custom-skin` ★90、`berhbro/dsh-cyrene-theme` ★63、`niiang/dsh-kimino-theme` ★46 | 后三者未深读 |
| 流光 / 霓虹 | `Tommy00748/dsh-theme-cyberpunk2077` ★42（无 LICENSE 文件）、`Liu-ZA-81/dsh-theme-firefly` ★37（MIT）、`AKS1st/dsh-cyber-particle` ★20（MIT） | firefly 未深读 |
| Hero / 空状态 | `Yuuhann1999/dsh-bloub-mood` ★19（MIT）、`AumiSatori/dsh-ui-beautify` ★18（MIT） | 后者未深读 |
| 状态指示 | `TABmk/dsh-theme-ascetic` ★13（MIT）、`dsh-plugins/dsh-thought-buddy` ★9、`drscrewdriver/dsh-input-traffic` ★7（MIT）、`devzer0o0/dsh-grok-buddy` ★3（BSD-3） | 前两者未回收结果 |
| 无障碍 / 减少动态 | `ash-qw/dsh-theme-prts` ★21（许可证未声明）、`bitterSmilezzz/dsh-model-selector` ★3（MIT）、`LeemanCheung/dsh-skin-studio` ★2（MIT）、`golddream-y/ratel-dsh-lumina` ★2（MIT） | prts 未回收结果 |
| 相邻高星 | `zhu1090093659/dsh-web` ★10,738（Apache-2.0，1.5 GB）、`elysia395/dsh-wallpaper-engine` ★8,852（MIT）、`bowenliang123/dsh-context` ★5,657（Apache-2.0）、`omdsh-dev/DSH-better-sidebar` ★5,430（MIT，本地有工作副本）、`Small-tailqwq/dsh-deep-whale` ★3,170（许可证未声明）、`Nwflower/dsh-claude-style` ★780（许可证未声明）、`MichengAI/dsh-codex-ui` ★323（Apache-2.0）、`Microqian2th/dsh-codex-effort-slider` ★294（MIT） | 前两者与 claude-style 未深读 |

### 2.2 宿主原生能力边界（最高优先）

| 能力 | 事实与证据 | 对蓝图的含义 |
|---|---|---|
| 1 主题注册表 | `ThemeSnapshot.active` 只有一个活动主题；`register(definition)` 可注册自定义主题，但 `setTheme` 只对 `light\|dark\|system` 写入持久设置，官方外观行硬编码这三格（`ThemeRuntime:117–134、246–248、275–283、371–387`；`ui-theme/src/client/AppearanceRow.tsx:31–35`；`ui-theme/src/theme-settings.ts:6、176–178`）[已查源码] | 「每个引擎独立皮肤」不能做成宿主一等主题——C 类设想①否决；维持「官方覆盖层 + 插件自有属性」 |
| 2 覆盖层 | `overrideTokens(source, tokens)` 同源替换、明暗成对、裸字符串抛错；变量名只做形状校验、不经白名单（`ThemeRuntime:405–413、510–529`）[已查源码] | 霓虹色板可用插件变量名随同一覆盖层下发，CSS 不留字面色（提案 E03） |
| 3 令牌目录 | `exportInspectTokens()` 内置目录仅 14 项（`ThemeRuntime:170–185、254–267`）[已查源码] | 不能靠它做全量对比度校验，需自建清单（E25、E26） |

| 4 官方样式规则 | `docs/web-styling.md:18–30`：先复用控件不另复制；只用 `--dsw-alias-*`；明暗差异写 `light-dark()`，功能插件**不得读写** `body[data-ds-dark-theme]` 与 `html[data-ds-theme-source]`（`:21`）；选择器最右复合必须用 class / id / 属性 / type 锚定，`:has()` 只能落在被样式化元素上（`:25`）；hover 包在 `@media (hover: hover)`（`:27`）；全圆角配 `corner-shape: round`（`:28`）；elevated surface `border: 0` + elevation，不得与 border 令牌同现（`:29`）；菜单材质不得覆写（`:30`）[已查源码] | 其中明暗写法、elevation 合成、`corner-shape`、WCAG 停止机制四处已修订进蓝图 v1.1；其余对应 E01–E04、E23 |
| 5 设计数值 | 圆角六档令牌，Composer = R28 `--dsw-radius-panel`（`docs/ui-radius.md:30–37`）；焦点环 2px（`focus.css:2–13`）；`--ds-ease-in-out: cubic-bezier(0.4, 0, 0.2, 1)`、时长 0.1 / 0.2 / 0.3s（`base.css:14–17`）；功能字重 ≤500、13px 为详情尺寸（`.agents/skills/dsh-client-ui-ux/SKILL.md:65–66`）；间距无官方数值刻度（同技能 `references/spacing.md:19`）；最小视口 390px、`(pointer: coarse)` 文本框 16px 地板（`.agents/skills/dsh-responsive-ui/SKILL.md:12、60–61`）[已查源码] | E23、E24 |
| 6 样式隔离 | 客户端样式默认全局；`__unstable_enable_client_isolation: style` 是不稳定开关，只把打包清单里的样式表包进 `@scope` 并限定在插件自有根内；官方样式节点约定 `<style data-plugin data-path>`（`ui-renderer/README.md:41–47、61–63`）[已查源码] | 皮肤必须作用于宿主表面，不能依赖官方隔离，仍用根属性门控。插件现为运行时拼接 `<style data-plugin-css>`（`client style.ts:13–31`），不属于样式清单 |

| 7 输入模态与快捷键 | `html[data-input-modality]` 由宿主单点发布，取值 `pointer` 或 `keyboard`（`ui-primitives/src/client/input-modality.ts:9–22`）；自动聚焦经 `focusWithoutRing` 打 `data-dsh-automatic-focus`（`ui-primitives/src/client/focus.ts:22–43`）；插件注册快捷键用 `registerFixed(command)`（`shortcuts/src/client/types.ts:66–73`）[已查源码] | 状态投影不得写宿主独占属性；可选快捷键见 E22 |
| 8 席位卡 | composer 按钮位 28×28、图标 15–16px、外层不带 padding；`input.left/right` 内浮层必须 portal；`shell.overlay` 层 `z-index:20`、常驻悬浮卡 order≈40、隐藏应卸载而非 `display:none`（`W/experience/slot-composer.md:45–57`、`slot-overlay.md:21–46`）[已核实文档] | 与蓝图 §4.5 层叠契约一致；ThemePicker 用原生 popover 顶层，不参与 z-index |
| 9 容器断点 | `@container (max-width: 560px)`（`InputBar.module.css:324`）、`460px`（`ConversationRoot.module.css:178`）；工具条间距 12→8px（`slot-composer.md:45`）[已查源码] | E23 |

| 10 浏览器基线 | 仓库无 browserslist，构建 `target: es2022`（`apps/web/vite.config.ts:180`）；宿主已在用 `corner-shape`（仅 `@supports` 内，`corner-shape.css:16–25`）、`@property`、`color-mix()`、`@container`、Anchor Positioning [已查源码] | 现代 CSS 可作渐进增强；`corner-shape`、`transition-behavior`、`interpolate-size` 仍须 `@supports` 保护 |
| 11 官方先例 | Hero 原生后备鱼用 SMIL `<animate attributeName="d">` 做同拓扑路径形变，挂载处同时要求 `(hover: hover)` 与 `prefers-reduced-motion: no-preference`（`EmptyHero.tsx:113–123、143–149`）[已查源码] | 标记内做同拓扑路径形变有官方先例，支撑 E11 |
| 12 插件自绘控件 | dsh-doc：不得 `require` 宿主 UI 包，自绘控件并复制原语的 markup / CSS / 行为后改前缀（`dsh-doc` SKILL 与 `references/practices.md:36`）；`ui-primitives/README.md:100` 与 `web-styling.md:18` 禁止的是 first-party 包复制已存在控件 [已查源码] | 两者不矛盾：外部插件只能复刻**行为契约**（焦点归还、Esc、ARIA、2px 焦点环），不复刻像素与哈希类 |

### 2.3 社区接入路线：两条路与共同病灶

- **路线一「主题服务 / 令牌」**：catppuccin（`register + setTheme + overrideTokens`，190 令牌全表）、bloom（4 个表面令牌走 `overrideTokens`，其余靠 fallback CSS）、skin-studio（7 个核心令牌 + OKLCH 派生）、theme_gallery（「角色→令牌」映射 + 独立复算）、open-sea-skin（9 个 `--dsw-alias-*` 明暗对经 `overrideTokens`）[已查源码]。共同点：令牌名齐全、明暗成对、不碰宿主结构。
- **路线二「DOM 注入」**：transparent-ui 与 codex-ui 的 seam-stamper（运行时把 `data-*` 盖章到宿主元素）、deep-whale、cyberpunk、meow-smooth、mobile-css、image-gen、本地 status-sphere 等。共同点：表现力强，但几乎都靠 `[class*=…]` 子串或 `:has()` 结构选择器定位宿主。
- **令牌普查口径**：catppuccin 与 codex-ui 两个独立实现互证宿主令牌全集为 190 个（static 77 / alias 101 / specific 11 / menu 1），另加 11 个 `--shiki-*`（`NoNameLeGo/dsh-catppuccin-theme@3730b60:docs/desktop-0.2.0-adaptation-audit.md:137`；`MichengAI/dsh-codex-ui@6923ee2:src/client/theme/palettes.ts`）[已查源码]。蓝图当前 32 项不是「错」，而是只覆盖了有视觉需求的子集；190 可当完备性核对表（E25）。
- **Web 平台口径**：合成器能独立处理的只有 `transform` 与 `opacity`，其余属性至少触发样式重算与重绘（web.dev、MDN）[已核实文档]；无限循环、自动开始且超过 5 秒的并行运动落入 WCAG 2.2.2（A 级）[已核实文档]。

| 病灶 | 命中情况（证据见 §2.4、§2.5） | 违反 |
|---|---|---|
| 哈希类子串 `[class*=…]` | 外部：catppuccin、bloom、codex-ui、any-background、transparent-ui、deep-whale、cyberpunk；本地：mobile-css（版本化哈希 profile）、better-sidebar 指南把 `[class*=panel]` 列为可选手段 | 官方键选择器规则；蓝图硬不变量 1 |
| 运行时 import 宿主 UI 包 | 本地 23 仓中 9 个（model-badges、message-avatar、subscriptions、clutch 三包、task-card、official-sidebar、better-sidebar）；外部 model-selector、dsh-context | 蓝图硬不变量 1 |
| 读写 `body[data-ds-dark-theme]` | 本地 status-sphere、image-gen；外部 any-background（写入自有值）、cyberpunk（强锁 dark）、transparent-ui、model-selector、settings-ui、input-traffic 教程 | 官方 `web-styling.md:21` |
| `:has()` 结构选择器 | deep-whale 52+27 处、cyberpunk 5 处、lumina 1 处、image-gen、subscriptions、mobile-css；**插件现有 `surface-css.ts` 亦有** | 官方 `web-styling.md:25` |
| z-index 军备竞赛 | 2147483000 级（effort-slider、cyberpunk、grok-buddy、lumina 转移层）、100000 级（image-gen）、1000 / 1100 级（fireworks、worktree、subscriptions） | 会封顶或压住宿主浮层（排雷 1） |
| 轮询或常驻循环 | cyberpunk 450ms、effort-slider MutationObserver + 400ms、grok-buddy 500ms、deep-diving-circle 多个 `setInterval`、status-sphere 常驻 rAF、better-sidebar 两处轮询 | 蓝图硬不变量 3 的精神 |
| 减少动态缺失或形同虚设 | meow-smooth、deep-diving-circle、message-avatar、model-badges、image-zoom 无处理；effort-slider 明文「恒 false」 | 蓝图硬不变量 3 |
| 用户可切换的静态模式 | 逐仓统计过的 35 个对象中 0 家实现（本地视觉 11、外部主题 6、外部特效 8、外部趁手性 10）；lumina 刻意只服从系统减少动态 | 蓝图要求自研，无参照 |
| 对比度验证 | 仅 theme_gallery `verify.py` 做 alpha 合成后的复算；skin-studio 只查 3 对；better-sidebar 只验「解析到令牌」不验比值；本地 23 仓零对比度测试 | 蓝图对比度门槛无现成实现 |
| `engines.dsh` 声明 | 本地 23 仓仅 better-sidebar 声明；外部多数只写 `engines.node` | 本插件已声明 `^0.2.3-alpha.3`（`package.json:81`） |

### 2.4 候选体检摘要

**保留候选（只取做法，层级为复用层级 L0–L4）**

| 候选 | 许可证 · ★ · pushed | 可取之处（复用层级） | 必须改掉 / 不取 |
|---|---|---|---|
| `NoNameLeGo/dsh-catppuccin-theme@3730b60` | MIT · ★89 · 2026-12-02 | 190 令牌全表结构与独立 shiki 表（L1）；`hostHasMenuBlur()` 能力探测后回退不透明（L3）；两份线上事故档案（L1） | 玻璃层哈希子串、对 `theme.setTheme` 的猴补、写 body 属性 |
| `webkubor/dsh-bloom-theme@ede2592` | MIT · ★344 · 2026-12-04 | 少量令牌走官方覆盖层 + 其余 fallback CSS 的双层（L1）；`surfacePalette()` OKLCH 曲线（L2）；lessons LES-34 / 15 / 38（L1）；`prefers-contrast: more`、`forced-colors`、`print` 分支（L1） | `[class*=_xxx]` 子串（仓内有误伤台账）；氛围层挂 body 属性 |
| `Tkingxiao/dsh-any-background@0249591` | MIT · ★64 · 2026-12-02 | 「表面→令牌」映射（4 组 8 表面）（L3）；按宿主版本分 adapter、未解析时交 DOM 裁决（L2）；钉死 alpha 保可读（L1） | 子串类选择器；写 `body[data-ds-dark-theme]` |
| `guiyuanyuanbao/dsh_theme_gallery@4503359` | MIT · ★0 · 2026-10-18 | `tools/verify.py`：阈值表 + 表面栈 + alpha 合成（L3） | 依赖 numpy / PIL 与本机安装路径，只能留在开发期 |
| `LeemanCheung/dsh-skin-studio@bf5b6d1` | MIT · ★2 · 2026-09-26 | `ensureContrast()` 的 OKLCH 二分回调（L1）；「自动修复未锁定项」的设置交互（L2） | 只审 3 对、仅支持 hex、阈值 4.5 |
| `MichengAI/dsh-codex-ui@6923ee2` | Apache-2.0 · ★323 · 2026-12-03 | seam 表 + 根属性门控 +「关闭即原生」（L2）；`--dsh-glass-frost` 单因子磨砂（L2） | 哈希子串打标、逐 token 写 body、`isolation` + `z-index:8` |
| `golddream-y/ratel-dsh-lumina@8beebce` | MIT · ★2 · 2026-11-20 | 遮罩环 + `@supports not` 回退实边（L2，已抽查 `src/client/effects/composer.ts:46–48、78`）；FPS 分层 / DPR 上限 / 隐藏即停 / 时间轴后移（L2）；效果级 try/catch 与逆序 dispose（L1）；Hero 仅在会话 key 变化时重播（L1） | `:has()`；根属性写入；`z-index:2147483646` 转移层 |

| `devzer0o0/dsh-grok-buddy@42b7009` | LICENSE 文件为 BSD-3（gh 报 NOASSERTION）· ★3 · 2026-11-24 | 唯一决策表 + blocked 证据门槛 + 三档 TTL（L1，已抽查 `src/decision.js:23、37`）；「颜色只表示身份、不承担状态」（L0，`src/mapping.js`）；减少动态下只画静态（L1） | Host 半侧 + 500ms 轮询 + `z-index:2147483002` |
| `Small-tailqwq/dsh-deep-whale@357279e` | 许可证未声明 · ★3170 · 2026-12-01 | `data-phase` 三态契约（L1）；WeakSet 编辑意图免定时器去抖（L2）；设置投影带原值租约（L1）；构建期抓取宿主样式做对账（思路） | 无 LICENSE，不得复制；`[class*=…]`；body 级 subtree 观察者；无静态开关 |
| `AKS1st/dsh-cyber-particle@e08111d` | MIT · ★20 · 2026-08-18 | 覆盖层模板：点击穿透、隐藏即停、按面积归一粒子数（L2） | 未监听减少动态的运行时变化 |
| `d-dev0101/open-sea-skin@b93ac33` | MIT · ★395 · 2026-11-21 | 预算常量 + 自适应分辨率 + 跳帧（L2）；设置→令牌的 adopt / revision（L1） | WebGPU / three 主体、同源 iframe + 宿主静态路由、占用 `@deepseek-ai` scope |
| `Cerbur/clutch-dsh@a40a121`（本地工作副本） | MIT | `shell.overlay` + `[data-phase=hero]` + portal 进 Hero 容器（L2）；一条 `@keyframes` + 每元素自定义属性（L1）；`aria-live` 上报（L1） | 哈希后缀锚点；宿主 UI 包值导入 |
| `dsh-client-ui-workspace-bounce@b378310`（本地） | MIT | 零哈希 + ARIA + 自有标记类 + 只动 transform（L1–L2） | 向宿主节点写类名；文档级观察者 |
| `dsh-quota-panel@1166c6e`（本地） | MIT | 浮层四件套：焦点归还触发器、Esc / 外点关闭、roving tabindex、progressbar 语义（L2） | `z-index:40` 应改令牌；1 秒时钟应按需 |

| `weibaohui/dsh-settings-ui@c631903` | MIT · ★6 · 2026-10-31 | 乐观应用 + 回写权威 + 失败红字且不闪「已保存」（L3）；拖动只预览、松手落盘；恢复默认 | 无减少动态处理 |
| `converk/dsh-tweaks@b807001` | MIT · ★4 · 2026-10-17 | 只读标准 props + 严格作用域键盘的最小骨架（L3） | `[data-composer-card]` 不在任何类型声明里，需 fail-open |
| `bowenliang123/dsh-context@45add81` | Apache-2.0 · ★5,657 · 2026-12-05 | `seats.ts` 对 `use*` props 的防御式嗅探（L3）；分层 Esc 栈（L3） | `src/client/components/settingsCard.tsx:2` 运行时 import primitives `Menu` |
| `drscrewdriver/dsh-input-traffic@c1adb5f` | MIT · ★7 · 2026-12-02 | `order` 贡献者表与同 id 遮蔽（L3）；`draftWriter / notify / blocks.set` 三个不碰 store 的写入面（L3）；十语言 locale | 遮蔽依赖未文档化的「最低 priority 渲染」 |
| `bitterSmilezzz/dsh-model-selector@d68056b` | MIT · ★3 · 2026-10-20 | Esc 分层、roving tabindex、canvas 在减少动态下只画一帧（L3）；深色对比度注释 | `src/client/ModelSelect.tsx:25` 运行时 import primitives |
| `shadcn-ui/ui@f171c8f`（非 DSH） | MIT · ★129,995 · 2026-12-04 | 用 `data-slot` / `aria-invalid` / `focus-visible` 表达状态的选择器骨架（L2） | Tailwind 类串 |
| `magicuidesign/magicui@2ef6969`（非 DSH） | MIT · ★23,968 · 2026-12-01 | `mask-composite: exclude` 成环与 `motion-safe:` 门控（L1） | `background-position` 与 `offset-distance` 都不是合成路径；`will-change` 常驻 |
| 一手来源：w3.org / MDN / web.dev / Can I Use（非仓库） | 文档许可各异 | WCAG 2.2 各成功标准原文、动画性能口径、Baseline 状态与具体版本支持（L0） | 抓取受限处见附录 A |

**淘汰候选**

| 淘汰对象 | 原因 | 核实状态 |
|---|---|---|
| `Xintao-H/Obsidian-Prism4DSH`（GPL-3.0）、`WYH66666666/DSH-Transparent-UI-Plugin`（AGPL-3.0，且 package.json 自称 MIT，相互冲突） | 许可证不允许复制；仅可借「seam 表 + 根属性门控」的架构思路 | [已检索元数据][已查源码] |
| `ash-qw/dsh-theme-prts`、`Tommy00748/dsh-theme-cyberpunk2077`、`Small-tailqwq/dsh-deep-whale`、`Nwflower/dsh-claude-style` | 无 LICENSE 文件或许可证未声明，不得复制；cyberpunk 另有轮询哈希类、`#root::after` 与 2147483644 级层叠 | [已检索元数据] |
| `DavidHDev/react-bits@5427a69` | 「MIT + Commons Clause」非 OSI 许可，禁止再分发与移植 | [已查源码] |
| `razvanilin/css-loaders` | 仓库不存在（404） | [已检索元数据] |
| `Yuuhann1999/dsh-bloub-mood@c626528` | 无减少动态处理、GIF 无法静态退化、哈希类、60 秒轮询 | [已查源码] |
| `Phant0Meow/dsh-meow-smooth`、`Microqian2th/dsh-codex-effort-slider`、`mexiaosqwq/dsh-web-mobile` | 写宿主 DOM / 结构选择器 / 轮询 / 明文无视减少动态；只取其坑档案与方法 | [已查源码][已核实文档] |
| 本地 `dsh-client-mobile-css`、`dsh-image-gen`、`dsh-plugin-subscriptions`、`clutch-dsh-*`、`dsh_status_sphere_ui` | 哈希 profile、`:has()` 隐藏 composer、运行时 import、改写宿主 scrollport 的 `position` / `z-index` | [已查源码] |
| 本地 `dsh-safe-html-pane` | 与主题零交集，且无 LICENSE | [已查源码] |
| 本地 `dsh-remote-settings` | 写 `globalThis.__DSH_TRANSPORT__.ownsHost` 放宽「谁拥有 Host」的信任边界；与视觉无关，不得被任何主题插件复用 | [已查源码] |
| `zhu1090093659/dsh-web`、`elysia395/dsh-wallpaper-engine`、`Liu-ZA-81/dsh-theme-firefly`、`AumiSatori/dsh-ui-beautify` | 体量过大或本轮未排入范围，未深读，仅登记 | [已检索元数据] |

### 2.5 排雷记录（已证实的坑）

1. **Composer 层叠陷阱**：给输入卡加 `z-index: 8` 或 `isolation: isolate`，卡内 `z-index: 60` 的 `position: fixed` 面板就只是「卡内的 60」，被页面上更高的层压住（`NoNameLeGo/dsh-catppuccin-theme@3730b60:docs/issue-41-composer-stacking-trap.md:15–39`）[已查源码，主代理抽查]。
2. **输入区裸奔**：宿主 `[data-phase=active] .composerSeat` 自带渐变背板；只保证卡不透明时，卡外的 dock 行与 seat 底部 4px 内边距会直接透出正文（同仓 `docs/issue-28-composer-dock-backdrop.md:28–37`）[已查源码，抽查]。
3. **包含块陷阱**：在元素上声明 `backdrop-filter` / `transform` / `filter` / `contain: paint` 会让它成为后代 `position: fixed` 的包含块，磨砂只能挂在 `::before` 上（`webkubor/dsh-bloom-theme@ede2592:docs/lessons.md:32–38`）；与宿主自己的注释一致（`ConversationRoot.module.css:615–623`）[已核实文档][已查源码]。
4. **`will-change: transform` 错位**：输入区的该提示会改变 `background-attachment: fixed` 的定位坐标，使底板与页面渐变逐像素错位（同仓 `docs/lessons.md:283–287`）[已核实文档]。
5. **光效必须跟随真实输入状态**：空闲不启动、输入开始才启用、结束即停；减少动态与强制颜色取消非必要动画（同仓 `docs/lessons.md:269`，LES-34）[已核实文档]。与蓝图 §4 同构，可直接作为验收条目。
6. **子串匹配误伤**：`[class*=_menu]` 命中 `cugiG_menuAnchor`、`[class*=_bubble]` 命中 tooltip（同仓 `docs/lessons.md:69–72`）[已核实文档]。
7. **样式表被认领**：旧版模块加载器会认领无主 `<style>`，须打归属标记（`Phant0Meow/dsh-meow-smooth@4b0492b:src/client.ts:2386、2494–2496`）[已查源码]。锁定提交的 `packages/client` 源码里未检索到该规则，是否已移除 [未核实]；官方样式节点的归属约定是 `<style data-plugin data-path>`（`ui-renderer/README.md:45、63`）。

8. **渲染了不等于可点到**：被 `display:none` 的叠加副本 computed 尺寸仍「假绿」、rect 全 0；验收应用 `elementFromPoint` 做命中测试（`mexiaosqwq/dsh-web-mobile@aa0560e:docs/debug/composer-tree-recon.md:171–209、367、533`）[已核实文档]。
9. **遮蔽式挂载的代价**：`priority: -1` 遮蔽期间第三方的同席位贡献不会渲染；重复声明同一 child key 会让 registry 抛 `already declared` 并连带 apply 失败（`bitterSmilezzz/dsh-model-selector@d68056b:src/client/index.ts:83–87`）[已查源码]。
10. **结构锚会整族静默失效**：旧版把 ContextMeter 从 `_trailing` 移到 `_dock` 后，一族结构锚同时失效（`mexiaosqwq/dsh-web-mobile@aa0560e:docs/maintenance/pitfalls.md:753–757`）[已核实文档]。
11. **深色底上的静色风险**：`--dsw-static-*` 的 blue-600 在深底只有 3.04:1，换 blue-400 才 6.18:1（`bitterSmilezzz/dsh-model-selector@d68056b:src/client/styles.ts:571–573`）[已查源码]。霓虹色板必须逐色实测，蓝图 §4.3 已按此计算。
12. **读令牌要走 `body`**：令牌浅 / 深两套都声明在 `body` 块内，读 `:root` 全是空字符串；读之前还要先禁用自己的样式表，否则读到的是自己替换后的值（`Tkingxiao/dsh-any-background@0249591:src/client/wallpaper.ts:178–219`）[已查源码]。
13. **面板不要用侧栏令牌**：`--dsw-specific-sidebar-fill` 是左导航专属，面板面用 `--dsw-alias-bg-layer-1`（`W/03-官方右侧栏生态/DSH-better-sidebar/docs/external-plugin-guide.md:1456`）[已查源码]。
14. **透明度滑块要先钉 alpha**：令牌不先置为不透明，`color-mix` 只能降低、用户请求的不透明度永远不可达（`guiyuanyuanbao/dsh_theme_gallery@4503359:tools/verify.py:432–440、578–586`）[已查源码]。

## 3. 候选方案横向对比（按推荐度排序）

| 维度 | 方案二（推荐）：官方对齐 + 生态借力 | 方案一：仅官方对齐与合规清欠 | 方案三：原设想评估 |
|---|---|---|---|
| 复用层级 | L0 为主，定点 L1–L3（只取做法，不取代码） | L0 / L4 | L2 / L4 |
| 核心路径 | 保留蓝图架构；按官方规则清欠（E01–E07）；流光改合成友好实现并配性能守护（E08–E13）；状态机改「决策表 + 免定时器去抖」（E14–E18）；补设置与浮层的趁手性（E19–E24）；开发期校验与升级核对（E25–E30） | 只做 E01–E07：明暗写法、选择器、字面色、elevation 合成、不透明范围、WCAG 停止机制 | 把预设注册为宿主主题；全屏 Canvas / WebGL 微符场；玻璃拟态全套；以社区通行的 4.5:1 为正文门槛 |
| 依赖与改动范围 | 仍在 `theme-engine` 域内新增 `composer-state.ts`、`motion-policy.ts`、`GlyphMark.tsx` 三个模块；零运行时依赖、零外部资源 | 同蓝图 §8.1 的阶段 1、2 | 需要宿主静态路由或 iframe、WebGL / WebGPU 运行时、哈希子串定位 |
| 真实代价与暗坑 | ① 决策表与去抖阈值需真实会话回归，源码只能证明可行；② `mask-composite` 缺失时流光退化为实线，视觉降级可见；③ 提案多，需按 §5 优先级分批 | ① 现有 `@property` 驱动的逐帧重绘仍在，只是不再违规；② 无性能守护，多态扩展后主线程与图层成本随状态增加；③ 感知不到趁手性提升 | ① 宿主主题注册不持久、不进官方外观行（§2.2 第 1 行）；② 47 个被检对象无一在宿主文档内跑常驻 WebGL，唯一实现靠 iframe 隔离；③ `prefers-reduced-transparency` 非 Baseline（Safari 全系不支持）；④ 7 个高星皮肤靠哈希子串，宿主一改名即静默失效 |
| 核实状态 | [已查源码][已核实文档]，见各提案证据 | [已查源码] | 否决依据 [已查源码][已核实文档] |

### 3.1 方案二增强提案清单

**A · 合规清欠（官方规则，必做）**

| ID | 提案 | 证据 | 层级 | 改动点 |
|---|---|---|---|---|
| E01 | 明暗写法迁出 `body[data-ds-dark-theme]`：颜色差异用 `light-dark()` 或插件自有 `data-agy-scheme` 镜像 | `docs/web-styling.md:21`；`surface-css.ts` 八处 [已查源码] | L0 | 已写入蓝图 v1.1 §2.1；实施归阶段 1 |
| E02 | 标题 / 徽标的 `span:has(> [data-slot=…]) + span > span:first-child` 违反键选择器规则；**已按 §5 D2 拍板「甲先行」** | `docs/web-styling.md:25`；`surface-css.ts:182–218`、`hero-custom/useHeroCopySync.ts:14–23` [已查源码] | — | 蓝图风险 08、§8.1 阶段 1（甲先行 + 后续迁移） |
| E03 | 霓虹色板与特效变量改随官方覆盖层下发（插件变量名 + 明暗成对），CSS 不留字面色 | `ThemeRuntime:405–413、510–529`；现有 `surface-css.ts:36–50、105–107、139–148` [已查源码] | L0 | 蓝图 §4.3、§8.1 阶段 2 |
| E04 | 霓虹外晕追加在 `--dsw-elevation-soft` 之后，不给卡补实边 | `docs/web-styling.md:29`；`InputBar.module.css:65–72` [已查源码] | L0 | 已写入蓝图 v1.1 §4.5 |
| E05 | 输入区不透明范围从卡扩到 dock 行与 seat 内边距 | 排雷 2 | L1 | 蓝图硬不变量 2、§4.5 |
| E06 | 不给卡或其祖先加 `isolation` / `z-index`（蓝图已有，补外部证据） | 排雷 1；`ConversationRoot.module.css:601–623` [已查源码] | L0 | 蓝图 §4.5 |
| E07 | WCAG 2.2.2 停止机制；键盘焦点只靠常驻实线环，光晕不计入焦点指示 | w3.org WAI Understanding 各页 [已核实文档] | L0 | 已写入蓝图 v1.1 §4.5 |

**B · 视觉效果**

| ID | 提案 | 证据 | 层级 | 改动点 |
|---|---|---|---|---|
| E08 | 流动高光默认改为合成友好实现：`overflow: clip` 的环内用 `transform` 旋转高光层；`@property` 角度只用于静态渐变，不做逐帧动画；不留常驻 `will-change`；模糊只用于不参与动画的贴图 | web.dev、MDN：仅 `transform` 与 `opacity` 可由合成器独立处理 [已核实文档]；Magic UI Shine Border 以 `background-position` 动画并常驻 `will-change` 为反例 [已查源码]；现状 `surface-css.ts:9–18、241–288` | L4 | 蓝图 §3.2 表下注、§8.1 阶段 4 |
| E09 | 遮罩环加 `@supports not (mask-composite: exclude)` 回退到实线边框；全程不碰 `backdrop-filter` | `golddream-y/ratel-dsh-lumina@8beebce:src/client/effects/composer.ts:21–51、78–81`（已抽查 46–48、78）[已查源码] | L2 | 蓝图风险 03 |
| E10 | 性能守护四件：FPS 分层、DPR 上限、隐藏即停、恢复时时间轴后移不补播 | lumina `src/client/core/performance.ts:19–24`、`frame-scheduler.ts:19–33`；grok-buddy `src/grokbot/engine.js:689–707`（时间轴后移）；open-sea-skin `shared/ocean.js:35–36、481–494、627–635` [已查源码] | L2 | 蓝图 §4.5、§8.2 性能行 |
| E11 | Hero 聚形实现形态：一条 `@keyframes` + 每元素自定义属性，只动 `transform` / `opacity`；同拓扑路径形变可用 SMIL，挂载处按减少动态决定是否挂载；仅在会话 key 变化时重播、任一交互即中断 | clutch-dsh `packages/clutch-dsh-fireworks/src/client/FireworksOverlay.tsx:19–27`、`fireworks.css:46、57–70`；`EmptyHero.tsx:113–123、143–149`；lumina `src/client/effects/hero.ts:175–200` [已查源码] | L1 | 蓝图 §3.3、§8.1 阶段 5 |
| E12 | 显式分支：`@media (prefers-contrast: more), (forced-colors: active)` 下关闭光效并保留线形编码 | bloom `src/css/surfaces.ts:124` [已查源码] | L1 | 蓝图 §4.5、§8.2 |
| E13 | 不透明是默认；`prefers-reduced-transparency` 只作增强（顺带关背景模糊） | MDN、Can I Use：该特性非 Baseline，Safari 全系不支持、Firefox 默认关闭 [已核实文档] | L0 | 蓝图硬不变量 2 |

**C · 状态机**

| ID | 提案 | 证据 | 层级 | 改动点 |
|---|---|---|---|---|
| E14 | 状态判定写成唯一决策表：`error-or-locked` 必须有证据（已证实的错误、block、无工作区），自动重试与历史错误不升级为该态；每个瞬态带 TTL 与退出条件 | grok-buddy `src/decision.js:12–25、37、67–96、440–532` [已查源码]（已抽查 23、37） | L1 | 蓝图 §4.2、§4.4 |
| E15 | `typing-active` 的编辑意图用免定时器方式捕获：`WeakSet` + `beforeinput / input / compositionstart / pointerdown / focusout`，`focusout` 后微任务复查；毫秒阈值只用于消退 | deep-whale `maid-atelier/src/client/…/shared/composer-editing.ts:6–70` [已查源码] | L2 | 蓝图 §4.4 |
| E16 | 状态细分（思考 / 吐字 / 工具）只作可选增强且不进契约：`[data-streaming]`、`[data-chat-flow-kind]`、`[data-variant=think]` 都来自 DOM，不是公开 store | lumina `src/client/adapter/streaming.ts:11–79`；本地 `dsh-message-avatar` `row-watcher.ts:22、58`；`dsh_status_sphere_ui` `state-machine.ts:24–44` [已查源码] | — | 蓝图 §6 第 4 条 |
| E17 | 颜色只表示身份，不单独承担状态；静态线形编码是主通道 | grok-buddy `src/mapping.js:54、78` [已查源码] | L0 | 蓝图 §4.4（已满足） |
| E18 | 读取标准 props 时防御式嗅探（`use*` 存在才用，缺失回落宿主 inert 标志）；每个 DOM 锚点写明「失效即静默降级」 | dsh-context `src/client/seats.ts:16–45、65–68`；converk `plugins/prompt-history/README.md:45–63`；web-mobile `docs/maintenance/pitfalls.md` [已查源码][已核实文档] | L3 | 蓝图 §4.2、风险 06 |

**D · 设置与输入趁手性、工程与验证**

| ID | 提案 | 证据 | 层级 | 改动点 |
|---|---|---|---|---|
| E19 | ThemePicker 与任何插件浮层的无障碍四件套：关闭后焦点归还触发器、Esc 与外点关闭、roving tabindex、`aria-expanded / controls / haspopup` | `W/02-client功能增强/dsh-quota-panel/client.js:987、1016–1021、1040、1058–1075`；`0xsline/dsh-spotlight@b3565e8:src/spotlight/mount.ts:89–94` [已查源码] | L2 | 蓝图 §8.1 阶段 2 |
| E20 | 设置：乐观应用 + 回写权威 + 失败红字且不闪「已保存」；拖动只预览、松手落盘；提供恢复默认 | `weibaohui/dsh-settings-ui@c631903:client/bundle.js:177–190、227–229、247`；本地 `dsh-context-ring` `src/client/settings-store.ts:12、469–488`（350ms 防抖）[已查源码] | L3 | 蓝图 §8.1 阶段 2；现有 `saveFailed` 提示（`ThemeSettings.tsx:30`） |
| E21 | 设置入口本地化与图标：`settings.section.icon` 按 section id 寻址；`ctx.locale.register` + `label` 回调 | `W/03-官方右侧栏生态/DSH-better-sidebar/src/client/index.tsx:620–632`；本地 `dsh-message-avatar` `src/client/index.tsx:52、82–83` [已查源码] | L1 | 蓝图 §8.1 |
| E22 | ~~可选：注册固定快捷键切换「静态视觉」~~（**§5 D3 已拍板不做，排除**） | `shortcuts/src/client/types.ts:66–73` [已查源码]；本地 23 仓与外部被检对象均无快捷键注册先例 [已查源码] | L0 | 不并入蓝图（§5 D3 排除） |
| E23 | 响应式与触控：容器 ≤560 / 460px 收窄光带半径与间距；`(pointer: coarse)` 文本 16px 地板；hover 效果包 `@media (hover: hover)`；390px 最小视口 | `docs/web-styling.md:27`；`InputBar.module.css:324`；`ConversationRoot.module.css:178`；`dsh-responsive-ui/SKILL.md:12、44、60–61` [已查源码] | L0 | 蓝图 §4.4 |
| E24 | 设计语言对齐：状态过渡用 `--ds-transition-duration*` 与 `--ds-ease-in-out`，装饰性扫光才用自有时长；插件功能字重 ≤500 | `base.css:14–17`；`dsh-client-ui-ux/SKILL.md:65`；现有 `theme-engine/styles.ts:32`（650）、`surface-css.ts:193`（600）[已查源码] | L0 | 蓝图 §2.4、§4.4 |

| E25 | 以社区 190 令牌普查作为蓝图 §2.2 的完备性核对表，仍只覆写有视觉需求的令牌 | §2.3 令牌普查 [已查源码] | L1 | 蓝图 §2.2 |
| E26 | ~~开发期一次性对比度复算（含 alpha 合成与表面栈），不进运行时、不做矩阵~~（**§5 D4 已拍板不建脚本，排除**） | `guiyuanyuanbao/dsh_theme_gallery@4503359:tools/verify.py:183–245`；skin-studio `packages/dsh-skin-studio/src/colors.ts:15–35` [已查源码] | L3 | 不并入蓝图（§5 D4 排除；改在评审与单测静态复算） |
| E27 | 注入的样式表保留归属标记；若将来启用官方隔离或需要可追溯归属，改走样式清单 | `ui-renderer/README.md:45、63`；meow-smooth `src/client.ts:2386、2494–2496`；`client style.ts:13–31` [已查源码] | L0 | 蓝图 §8.1 阶段 1 |
| E28 | 升级流程增加「语义锚点清单核对」（外层 `dsh-official-upgrade`），以构建期抓取宿主样式对账为思路 | deep-whale `scripts/capture-host-styles.mjs:36–66`；web-mobile `docs/debug/composer-tree-recon.md` [已查源码][已核实文档] | L1 | 外层升级技能，非本仓代码 |
| E29 | Canvas / SVG 需要墨色时读 `body` 计算样式，并先禁用自有样式表 | any-background `src/client/wallpaper.ts:178–219` [已查源码] | L1 | 蓝图 §3.2 范式 A 备注 |
| E30 | 向根元素投影设置前保存原值，退出时按租约还原 | deep-whale `maid-atelier/src/client/customization.ts:31–55` [已查源码] | L1 | 可选；现有 `engine store.ts:139–145` 卸载即移除 |

### 3.2 已锁定方案二对蓝图（v1.2）的改写清单

| 蓝图章节 | 并入的提案 | 改写内容 |
|---|---|---|
| 导言 / §1 | D1–D7 拍板 | 升级契约版本为 v1.2；锁定方案二及 D1–D7 决定，明确 E22/E26 排除、E16 非契约、D2 甲先行 |
| §2.1、§2.2 | E01、E03、E25、D6 | 明暗写法（v1.1 已完成）；霓虹与特效变量改随覆盖层下发、清零 CSS 字面色；补 190 令牌完备性核对表；维持 `--dsw-menu-surface-fill` / `backdrop-filter` 禁令 |
| §2.4 | E24、D4/D5、静态对齐 | 过渡时长 / 缓动对齐 `--ds-*`、功能字重 ≤500（含 Phase 7 四处样式）与 `html[data-agy-static="true"]` 一致性（含 `acp-tool-cards`、`telemetry`）；静态对比度门槛与不建脚本口径 |
| §3.2、§3.3 | E08、E11、E29 | 合成友好旋转高光（禁逐帧 `@property` 与常驻 `will-change`）；范式 C 单 `@keyframes` + 每元素自定义属性 + 仅首次/交互/会话 key 变化重播与即刻中断；`body` 禁表读色备注 |
| §4.2、§4.4 | E05、E14、E15、E16（标注非契约）、E18、E23 | 唯一确定性决策表、证据门控 `error-or-locked`、TTL 与退出规则；`WeakSet` 免定时器编辑意图捕获；`use*` 防御式嗅探与锚点 fail-open；`@container` / `(hover: hover)` / `(pointer: coarse)` 16px 地板 |
| §4.5、§5、§6 | E04、E06、E07（v1.1 已完成）、E09、E10、E12、E13 | 不透明范围扩到 dock 与 seat；`@supports not (mask-composite: exclude)` 实线回退；性能守护四件；`prefers-contrast: more` / `forced-colors: active` 分支；`prefers-reduced-transparency` 仅作渐进增强；更新风险 03/06/08 与新增风险 10–12 |
| §8 | E02（D2＝甲）、E19–E21、E24、E27、E30（已排除 E22、E26） | 阶段 1 解耦 `AgentPresetLabel`、移除无差别 `canvas { opacity: 0 }` 并落 D2 甲先行；阶段 2 增浮层四件套与设置反馈；阶段 4 增性能守护、强制颜色与 Phase 7 对齐；验收矩阵增 `elementFromPoint` 命中、强制颜色、相反明暗与静态一致 |

## 4. 85% 性价比权衡与直白纠偏

- **性价比折中点**：蓝图架构（官方覆盖层 + 插件自有属性 + overlay 槽投影状态 + 范式 C）已覆盖约 85% 的目标，本次调研没有发现需要推翻它的证据；方案二在这之上只补「做法」，不换「架构」。放弃的 15%：190 令牌全量覆写、三档材质系统（Liquid / Frosted / Matte）、8 表面独立不透明度、15 套变体、OKLCH 自动派生编辑器、命令面板、三档动效强度、WebGPU 背景。这些要么违反硬约束，要么是独立的大功能，不是「皮肤精致度」的必要条件。
- **对原设想的直接评估**：
  - 「注册为宿主一等主题」看着最正统，实际选了不记住、也不进官方外观行，而且全局只能有一个活动主题，和「每个引擎独立皮肤」正面冲突。
  - 「`conic-gradient + @property` 流动边框」视觉上成立，但它属于逐帧重绘：官方文档只承认 `transform` 与 `opacity` 可由合成器独立处理；现有实现还同时驱动 18px 模糊外晕，把它扩展到六个状态只会放大成本。
  - 「玻璃拟态」是社区主流，但与「输入区不透明」「减少动态 100% 退化」两条硬约束相抵；`prefers-reduced-transparency` 在 Safari 全系不可用，不能当兜底。
  - 「正文 4.5:1 就够」是全生态的通行口径；蓝图坚持 7:1 更严，现有六套色表正文已做到 ≥11.7:1，继续坚持不压缩可用空间，只要求新加的次级色逐色复算。
- **通俗原理翻译**：把官方主题服务想成大楼的总配电箱——它只负责「现在是亮是暗」和「哪些令牌被覆盖」，插件要做的只是在总闸之下接自己那一路的线（插件变量 + 根属性门控），而不是另拉一块电表（读 `body[data-ds-dark-theme]`、自建 `prefers-color-scheme`）。流光想省电，就让一个已经画好的小灯泡沿轨道「被搬着走」（`transform`），而不是每一帧重新画一遍灯泡（重绘渐变）。状态想不鬼畜，就把「什么算证据、多久算稳定」写成一张表，而不是到处 `if (error) return blocked`。

## 5. 拍板结果（已锁定方案二 · 2026-12-05）

已按默认建议锁定 **方案二（官方对齐 + 生态借力）**，D1–D7 拍板如下并已并入 [themes-visual-blueprint.md](themes-visual-blueprint.md) **v1.2**（E28 归外层 `dsh-official-upgrade` 流程，不改本仓源码）：

| # | 决策项 | 锁定结论 | 并入状态 |
|---|---|---|---|
| D1 | 采用哪个方案 | **方案二（官方对齐 + 生态借力）** | 已并入蓝图 v1.2 |
| D2 | Hero 自定义文案与标题渐变的结构选择器（蓝图风险 08、提案 E02） | **甲先行**（保持现有文案行为，改 DOM 前先核验锚点干净存在、找不到即不改；不再新增 `:has()`，既有迁往乙排入后续） | 已并入蓝图 §5 风险 08、§6 第 5 条、§8.1 阶段 1 |
| D3 | 是否注册「静态视觉」快捷键（E22） | **不做**（零先例、占用快捷键空间；静态开关已有设置入口且满足 WCAG 2.2.2） | 已排除（不进蓝图） |
| D4 | 是否建开发期对比度复算脚本（E26） | **不建**（实施时在评审与单元测试中按源码色对静态复算即可） | 已排除脚本；静态复算口径已入 §2.4、§8.1 阶段 2 |
| D5 | 正文对比度门槛 | **维持正文 ≥7:1**（次文 / 链接 / 注释 ≥4.5:1，控件边与焦点 ≥3:1） | 已并入蓝图 §2.4、§8.2 |
| D6 | `--dsw-menu-surface-fill` 与 `backdrop-filter` 禁令 | **维持禁令** | 已并入蓝图 §2.2、§8.1 阶段 2 |
| D7 | 是否补读未回收的 4 个主题仓与 bloom / lumina 全量 CSS | **不补**（需要时在实施阶段按 `@sha7` 定向读取） | 已在蓝图 §7 说明未重新取证 |

## 附录 A · 未核验与受阻检查

- **未回收结果**：`Xintao-H/Obsidian-Prism4DSH`、`ash-qw/dsh-theme-prts`、`TABmk/dsh-theme-ascetic`、`habaneraa/dsh-my-one-dark` 的源码级核验未在上报前返回，仅有元数据 [已检索元数据]；本文结论不依赖它们。
- **只读到文档或部分文件**：bloom 的 `src/css/glass.ts`、`starlight.ts`、`switcher.ts` 与其外部 `ui-craft` 对比度工具；codex-ui `palettes.ts`（2811 行，仅 grep 计数）；open-sea-skin 的着色器与快捷控制面板；deep-whale 根仓无 `package.json`、maid-atelier 是否另有常驻 rAF；cyberpunk 的逐条 CSS；transparent-ui 的 WebGL 生命周期与 6 个文件的减少动态策略；dsh-context 其余 22 个 CSS 的减少动态处理；dsh-ui-hub 的 host 半区。
- **宿主侧未读**：`dsh-client-ui-ux` 的 `references/alignment.md`、`icons.md` 正文；`docs/ui-design-review-cases.md`；`docs/subsystems/slots.md` 未逐行与席位卡交叉验证；`--dsw-elevation-soft` 与 `--dsw-menu-surface-fill` 的具体数值；`--dsw-alias-*` 全量令牌清单未穷举。
- **环境事实缺口**：仓库无 browserslist，Web 端最低浏览器版本与桌面端内核版本无法从源码得出；锁定提交是否仍有「认领无主 `<style>`」的规则未检索到。
- **方法学限制**：WCAG 2.2 单页全文抓取缺 2.4 段，改用 WAI Understanding 逐页取证（同一规范内容）；Magic UI Border Beam 的 `motion/react` 内部是否走合成线程未读。
- **运行期全部 NOT VERIFIED**：未安装、未构建、未运行任何插件；帧率、合成层数、产物体积增量、真实像素对比度、键鼠命中均未测。
- **BLOCKED：NONE**（`razvanilin/css-loaders` 不属受阻，是仓库不存在）。

## 附录 B · 外部仓库元数据（2026-12-05 采样 [已检索元数据]）

| 仓库 | 许可证 | ★ | pushed | engines.dsh |
|---|---|---|---|---|
| `deepseek-ai/deepseek-harness` | MIT | 291,040 | 2026-11-28 | 宿主本体 |
| `NoNameLeGo/dsh-catppuccin-theme` | MIT | 89 | 2026-12-02 | `>=0.1.7-rc.1` |
| `webkubor/dsh-bloom-theme` | MIT | 344 | 2026-12-04 | `>=0.2.2-rc.1` |
| `Tkingxiao/dsh-any-background` | MIT | 64 | 2026-12-02 | 枚举 `0.2.1-alpha.1 … 0.2.3-alpha.3` |
| `guiyuanyuanbao/dsh_theme_gallery` | MIT | 0 | 2026-10-18 | `>=0.2.0-rc.2 <0.3.0-0` |
| `LeemanCheung/dsh-skin-studio` | MIT | 2 | 2026-09-26 | `>=0.1.2-rc.1 <0.1.3-0` |
| `MichengAI/dsh-codex-ui` | Apache-2.0 | 323 | 2026-12-03 | `>=0.2.2-rc.1 <0.3.0-0` |
| `golddream-y/ratel-dsh-lumina` | MIT | 2 | 2026-11-20 | `>=0.2.1-rc.2 <0.3.0` |
| `devzer0o0/dsh-grok-buddy` | BSD-3（LICENSE 文件；gh 报 NOASSERTION） | 3 | 2026-11-24 | `>=0.2.1-rc.5` |
| `Small-tailqwq/dsh-deep-whale` | 未声明 | 3,170 | 2026-12-01 | 根仓未见；子包 `>=0.2.3-alpha.2 <0.2.4-0` |
| `AKS1st/dsh-cyber-particle` | MIT | 20 | 2026-08-18 | 未声明 |
| `d-dev0101/open-sea-skin` | MIT | 395 | 2026-11-21 | 无此字段 |
| `Yuuhann1999/dsh-bloub-mood` | MIT | 19 | 2026-08-22 | 未声明 |
| `WYH66666666/DSH-Transparent-UI-Plugin` | AGPL-3.0（package.json 自称 MIT） | 440 | 2026-08-22 | 未声明 |
| `Tommy00748/dsh-theme-cyberpunk2077` | 无 LICENSE 文件 | 42 | 2026-08-16 | 未声明 |
| `bitterSmilezzz/dsh-model-selector` | MIT | 3 | 2026-10-20 | `^0.2.1-rc.2` |
| `Microqian2th/dsh-codex-effort-slider` | MIT | 294 | 2026-12-04 | 未声明 |
| `drscrewdriver/dsh-input-traffic` | MIT | 7 | 2026-12-02 | `>=0.1.0-rc.2 <0.3.0-0` |
| `Phant0Meow/dsh-meow-smooth` | MIT | 68 | 2026-11-29 | 未声明 |
| `converk/dsh-tweaks` | MIT | 4 | 2026-10-17 | 未声明 |
| `0xsline/dsh-spotlight` | MIT | 23 | 2026-08-24 | 未声明 |
| `Han-1413141/dsh-ui-hub` | MIT | 4 | 2026-10-02 | 自定义 `dshhub.compatibility.dsh` |
| `weibaohui/dsh-settings-ui` | MIT | 6 | 2026-10-31 | `>=0.2.0-rc.2` |
| `mexiaosqwq/dsh-web-mobile` | MIT | 201 | 2026-12-04 | 未声明 |
| `bowenliang123/dsh-context` | Apache-2.0 | 5,657 | 2026-12-05 | 析取式写法，等价 `>=0.2.0-rc.2` |
| `magicuidesign/magicui` | MIT | 23,968 | 2026-12-01 | 非 DSH |
| `DavidHDev/react-bits` | MIT + Commons Clause（非 OSI） | 53,481 | 2026-12-03 | 非 DSH |
| `shadcn-ui/ui` | MIT | 129,995 | 2026-12-04 | 非 DSH |
