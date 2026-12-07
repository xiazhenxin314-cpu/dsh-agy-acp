# 2026-12-07 GPU 恢复卡死与新会话引擎回退

## 事故恢复（已执行）
- 目标实例：3182 / dsh-nihanbing / web；仅该 profile 卸下 @xiaoxia/dsh-agy-acp。
- 官方命令：`DSH_HOME=<3182 home> npm_config_ignore_scripts=true dsh plugin --profile web remove @xiaoxia/dsh-agy-acp`，退出 0。
- 依赖与 bundles 选择均移除；配置、会话、插件源码保留。
- 卸载前 package.json、cordis.patch.yml、锁文件备份于 3182 profile 的 backups/20261207-1359-agy-freeze/。
- 运行生效：认证主页面 HTTP 200；/api/agy-acp/status 与 /api/agy-acp-themes/status 均为 404。
- 真实浏览器原生页面可访问，AGY 开关消失；另有头像插件 /message-avatar/manifest 400，与本次修复分开记录。
- 本代理未重启 3181/3182。用户另行重启 3181，systemd 启动时间为 14:10:48。

## 已确定的代码缺陷
- useHeroCopySync.ts 的 MutationObserver 观察整棵会话内容子树。
- 标题尚在折叠动画中时，外部 DOM 变异触发 apply(false)，它移除并追加同一观察范围内的 caret。
- caret 变异再次触发观察器；标题提交依赖 rAF，而微任务队列无法排空，导致主线程饿死。
- 子代理运行同一份 TypeScript 编译产物与真实 MutationObserver 的最小探针：安静切换可完成；仅增加一次外部变异即超时。
- 3182 的条件包含：AGY、自定义 Hero 文案、解除静态模式；静态分支不建动画 caret。
- 不将每次切换都必现或现场 CPU 采样全部归因于该缺陷；尚无 3182 的现场堆栈。

## 新会话回退的根因与修复
- DSH 的新会话入口可能复用 workspace 首个 blank；尚未写引擎 hint 的 blank 投影 family=null，插件会按默认模型推导为 DSH，之前不会发送引擎变更请求。
- 候选只为离开 AGY 后进入的未指派、未锁定 blank 补一次既有引擎切换请求；显式 DSH/AGY、已有 AGY 路由、无可用 AGY 模型和其他在途切换均不覆盖。
- 首份投影和 status 晚到都等待；status 完成后唤醒判定。一会话只尝试一次，失败不自重试。
- carry 判定提取到 blank-engine-carry.ts，store.ts 保持 500 行；没有删既有注释或放宽门禁。

## 验证边界
- 生产恢复与源码修复分离；3182 保持卸载，不作实验。
- 主仓当前基线 ad774d5；候选分支 fix/gpu-resume-and-new-session。
- 候选构建只写 .staging-freeze/dsh-agy-acp/lib，不覆盖主仓共享 lib。
- 3080 使用全新隔离 profile；浏览器测试须使用外部限时保护。
- 旧 /tmp 探针随 3181 重启丢失；后续关键证据放隔离副本持久目录。

## 当前验证进展
- 旧主仓已有测试：394 通过，0 失败，0 跳过；直接执行测试，未触发共享 lib 重建。
- Hero 真 React / happy-dom 生命周期回归：原源码死锁场景为红；首版守卫 4 通过。独立审查补出展开期 caret 消失的丢更新场景，首版 4绿1红，最终 animating + pendingResync 后 5/5 通过。每场景由子进程 8 秒硬超时保护。
- 测试以真实 effect/动画条件就绪替代 40ms 猜测；未删除或削弱断言。Hero 独立复核 APPROVE，5/5 与 client 类型检查通过；提交 1da2efb。
- 静态 store/controller 探针：每次翻转恰好 1 次 POST、2 次状态发射，空闲零活动；未发现独立状态回环。
- 新会话真实 store / 协议回归：pristine 源码 8绿5红；最终 13/13 通过，覆盖投影/status 晚到、显式归属、失败单次、AGY-looking blank 防反向写及空模型列表。最终独立复核 APPROVED：另跑 13/13、144 源文件门禁及 host/client 类型检查全部通过，无阻塞项。
- 真实 3080 / Gemini 4 Hydrogen / High：发送最小提示并收到 OK（Completed in 7s）；随后点击 New Session，原生 host 引擎接口返回 200，body 为 AGY + Hydrogen + High，新会话开关保持 AGY。
- 3182 最终组合核验：目标 profile --dump-config 退出 0，组合内 AGY entry 数为 0。残留 plain id 覆盖行只产生 entry-not-found 警告，不是 insert，不能自行重新挂载。
- 软链接残留不等于插件激活；不据此删除文件或重启生产实例。

## 已知边界与部署限制
- 继承只保证未指派 blank 的最终引擎；status 回程之前可能短暂显示 DSH。没有新增全局默认引擎或乐观外观状态机。
- 快速连续导航时，既有在途切换保护可能使第二个 blank 需手选；跨 tab 改动 profile 的 AGY 默认后，继承来自最新 profile 默认，不保证复制来源会话的独立模型。
- 密集 ASCII 建场和 CSS/Canvas 并行仍可能掉帧；本次修复死循环，不以删除视觉效果掩盖负载。未做主题矩阵或全面性能优化。
- 独立复核另列非阻塞低概率边界：双 retain 交接窗会清 pending；若 sessions 注入在同一个未重建 store 中被替换，carry 的终止态不会自动重置。正常新会话顺序和插件整体重建不命中这些路径，本轮不扩构。
- 0-GPU 恢复/再关闭的私有 Chrome 验收使用独立浏览器进程组与浏览器外部超时回收；不能把页面内定时器或 CDP 抢救当作可靠硬兜底。
- 最终集成门禁：`pnpm run typecheck && pnpm run verify && pnpm run build && pnpm test` 退出 0；verify 为 144 个源文件、0 错误；测试为 412 通过、0 失败、0 跳过。
- 最终私有 Chrome 验收 PASS：0-GPU 起点 0 Canvas，恢复 GPU 后 4 Canvas；宿主文本/DOM 变异后文案回到目标值，页内任务心跳继续；关闭动效后 Canvas=0，400ms 稳定窗口应用 rAF 计数 109→109（增量 0），任务心跳 79→83。
- 看门狗只管理一次性私有 Chrome 进程组，不触碰共享 Playwright 或在线实例。初期脚本/引导遮罩校准失败没有记成产品通过；以最终构建的 PASS 结果为准。
- 分步提交：`1da2efb fix(hero)`、`435d79a fix(engine)`；审查与验收记录单独提交，避免混入功能补丁。

## 实际部署记录（2026-12-07 15:08–15:22）
- 主仓从 `ad774d5` 快进合入 `011f33d`；`verify:plugin` 0 错误，`build` 重建 host 与 client（`lib/client.js` 352.88 kB），`verify` 144 源文件 0 错误。
- 3182：按用户要求完整卸载 AGY（依赖已清零）；认证访问两个插件接口均返回 404，说明宿主已卸载、无需重启；未改动任何会话日志与数据，未重启该实例。node_modules 中留有历史 `link:` 孤儿软链，不参与加载。
- 3181：备份 profile 后安装同一产物；`/api/agy-acp/status` 与主题接口均为 200，8 个 AGY 模型。
- 3181 实测：新建会话切 AGY，POST 200 且 1500ms 后开关仍保持开启；再点新会话复用同一 AGY 空白会话并保持 AGY；0-GPU 开→关切换 `data-agy-static` true/false，Canvas 4→0→4，全程页面响应；Console 0 错误。
- 3181 服务未重启（MainPID 与启动时间不变），client 产物为本次构建。
- 未提供 `plugin_manager` 的 `application` 回执；激活证据为接口 200、槽位渲染与真实交互，关闭前请保持该限制说明。
- 未合并、未推送、未恢复任何在线实例的 AGY 插件；普通共享 lib 保持原样。
