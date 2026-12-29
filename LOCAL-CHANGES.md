# 本地改动（相对上游）

> 修复上游兼容性问题时直接改这里；每次合并上游（`git subtree pull`）后核对以下改动是否仍需保留，上游已修复的条目就删除。

## agent-graph-tables

- **图表后接交互卡片（2026-12-25）**。图表围栏或独立视图标记先出现时，继续由图表插件分段。后续显式标为 `ui` 或 `app` 的围栏走 `gt-genui`，由对应主机的 GenUI 组件渲染。测试覆盖多卡片、流式闭合、普通代码示例、原会话回传和无匹配主机时的 Markdown 回退。GenUI 先出现时沿用旧规则。

- **让位 genui（2026-12-21）**：`shared/parser.ts` 新增 `genuiClaimsBeforeGraphTables()`；`client/timeline-transform.ts` 在回复的 ```ui/```app 围栏出现在任何本插件 view 围栏 / view token 之前时直接 `return`（即使是 Markdown 表格自动升级开启的消息也交给 genui）。解决 `Agent Graph & Tables` 抢占含 ```ui 卡片的回复、把卡片显示成源码的问题。
- **设置热更新（2026-12-21）**：`index.client.tsx` 通过 `client.paseo.observeEvents(["status.plugin_settings_changed"])` 监听设置变更并重新读取 `upgradeMarkdownTables`；读取返回前先按 `false` 处理，避免关闭该设置时启动瞬间误升级。切换开关不再需要手动 `paseo plugin reload`。
- 测试：`tests/timeline-transform.test.ts` 新增围栏先后顺序与设置相关用例。

## genui

- **手机端 HTML 报告一键全屏预览入口（2026-12-29）**：新增 `shared/html-links.ts`（`extractHtmlFilePaths` / `isHtmlFilePath`，自动提取回复正文与「文件清单」中的本地 `.html`/`.htm` 路径并忽略 HTTP(S) 链接与 `//` 协议相对链接）；`client/live-ui.tsx` 在非 Web 移动端放开 `<File>` 芯片点击并在 `TimelineTextItem` 下方自动生成紧凑的「全屏预览 xxx.html」按钮，经全局宿主桥 `globalThis.__beautifulChatHtmlPreviewV1` 调用 `beautiful-chat` 的 E2EE 全屏预览弹窗。测试：新增 `shared/html-links.test.ts`，vitest 44 文件 367 passed，`tsc --noEmit` 通过。

- **流程图支持引号内多行节点标签（2026-12-28）**：`shared/diagram/flowchart.ts` 原先直接按 `source.split("\n")` 拆行、且 `splitChain`/`normalizeEdgeLabels` 未跳过双引号内部，导致 Mermaid 节点标签含字面换行（如 `S1["第一行\n第二行"]`）或引号内含箭头/`%%` 时被腰斩，全部跳过并退回成灰色源码框（手机与桌面端同受影响）。新增 `splitFlowchartStatements`（仅在双引号外按换行拆句与去 `%%` 注释）及双引号感知的 `findNextOperator`/`mapOutsideDoubleQuotes`，保留原有单引号撇号（如 `User's`）兼容。测试：`shared/diagram/routes.test.ts` 新增多行中文标签与引号内箭头/注释用例，vitest 43 文件 365 passed，`tsc --noEmit` 通过。

- **按主机提供时间线嵌入组件（2026-12-25）**。按主机目录返回的本机 ID 注册各自绑定 RPC 的 Fence。图表插件订阅注册变化，支持后加载及热重载。保持 Tasks 原有接口。

- **流程图路线高亮与回流标记（2026-12-23；2026-12-27 合并上游 v0.4.1 收敛）**：`Diagram` 支持 `routes` 命名路径（按空格分隔的完整节点序列高亮，回流时重复列出节点），并在 `flowchart.ts` 保留紧凑虚线条件语法（`-.文字.->`）；`layout.ts` 在合并上游 v0.4.1 后采用上游的 CJK 宽度测算、三遍分层绘制（线/箭头/标签）、`separateLabels` 与 `PopOut` 缩放弹窗，仅保留最小 `returnEdge` 标记供 `diagram.tsx` 用橙色（`#d97706`）区分回流边与高亮路径。测试：`shared/diagram/routes.test.ts` 与上游 `layout.test.ts` 同过（vitest 43 文件 364 passed）。
- **向 better-paseo 任务详情提供围栏嵌入桥（2026-12-23）**：better-paseo 的 Tasks 详情「最后回复消息」用自己的 MarkdownView 渲染原文，```ui/```app 围栏显示成源码。genui 新增 `client/embed-registry.ts`（在 `globalThis.__paseo_genui_fence_embed_v1` 发布 `{ apiVersion: 1, Fence }`，清理时仅在仍指向自己时删除）、`client/embed.tsx`（`createGenUiFenceEmbed(client, playAudio)`，复用 `SpecBlockView` / `AppBlockView`，绑定 genui 自己的 `client.rpc`）、`client/rpc-bridge.ts`（`useGenUiRpc`：嵌在别的插件 surface 时用 `GenUiRpcContext` 里的 genui RPC，否则走 SDK `useRpc`；`client/loaders.ts` 17 处换用）；`index.client.tsx` 在 contribute 时发布并在 cleanup 撤回。测试：新增 `client/embed-registry.test.ts`，vitest 19 文件 158 passed，`tsc --noEmit` 通过。

- **下一步动作按钮改浅蓝（2026-12-22）**：用户反馈 `FollowUps` 等「点选决定下一步动作」按钮灰底（`surface2`）不够突出。新增 `client/components/choice-colors.ts`（`choiceColors(theme)`，按 `surface0` 亮度区分亮/暗主题：亮色背景 `#dbeafe`、边框 `#93c5fd`、文字 `#1e40af`；暗色 `#bfdbfe` / `#60a5fa` / `#172554`）；`FollowUps` 药丸、`Button` 默认（secondary）变体、`Other…` 自由输入按钮统一应用；`primary` / `destructive` 不变。测试：新增 `client/components/choice-colors.test.ts`；vitest 17 文件 148 passed，`tsc --noEmit` 通过。
- **render_ui 改为只校验、不写时间线（2026-12-22）**：Paseo 0.22 桌面默认 `chatDisplay=collapseTurns` 会把 user_message 之后、最后一条 assistant_message 之前的全部时间线条目（工具调用、思考、工具 append 的 plugin 条目）折进轮次摘要；`render_ui` 原先 `timeline.append` 的 `genui-text` + `genui-block` 没有 `source`，在最终回复之前，于是桌面折叠时卡片整段消失（手机端正常）。本地 fork 将 `server/render-tool.ts` 改为纯校验：保留工具名 `render_ui` / 标题改为 Validate UI，`answer` 改为可选并弃用，校验通过后不再 append，只返回交付指令，要求 agent 把同一份 ```ui 块写进最终回复正文（genui transformer 从最后一条 assistant_message 拆出的条目带同一 `source`/messageId，折叠时保留）；纯按钮卡片由拒绝改为返回提示；同步修改 `shared/instructions.ts`（AGENT_INSTRUCTIONS）、`shared/fallback.ts` 注释、`README.md`、`OVERVIEW.md`、`index.server.ts` 权限注释。测试：新增 `server/render-tool.test.ts`（合法/非法/纯按钮/旧 answer 参数均零 timeline.append，指令文案）；vitest 16 文件 145 passed，`tsc --noEmit` 通过。
- **让位 agent-graph-tables（2026-12-21）**：`shared/segment.ts` 新增 `graphTablesClaimsFirst()`；当 `paseo-view` / `beluga-view` / `paseo-graph` / `beluga-graph` 围栏或独立 `<<paseo-view:…>>` token 出现在首个 ```ui/```app 围栏之前时，`splitTimelineMessage` 返回 `undefined`。两条回复混放时由**第一个围栏**决定归属，不依赖插件加载顺序。
- 测试：`shared/genui.test.ts` 新增先后顺序用例。

## better-paseo

- **HTML 文件面板新增全屏弹窗与自适应缩放（2026-12-29）**：`client/details/html-file-panel.tsx` 在既有「预览 / 源代码」右侧新增「全屏」按钮，弹出覆盖整屏的 React Native `Modal`（含「适应」屏宽自动缩放、`35%–300%` 步进/双指捏合缩放、预览/源码切换与关闭），保留行内预览与按钮顺序零回归。测试：`test/unit/html-file-panel.test.ts` 新增全屏弹窗与缩放脚本注入用例，`tsc --noEmit` 通过。

- **打开最早待查看会话时自动滚至最后提问顶部（2026-12-27）**：在 `⇧⌘U`（`tasks.open-oldest-review`）跳转后，并行调用目标主机 `timeline.refetch` 读取最后一条 `user_message`（`clientMessageId`、`messageId`、`seqStart` 与归一化 `textSnippet`；必要时按 `hasOlder` 最多向前翻 4 页）；`client/web.ts` 新增 `captureChatDomSnapshot`、`cancelPendingPromptScroll`、`scheduleScrollToLastUserPrompt`（`Platform.OS === "web"` 守卫，全局 `globalThis.__betterPaseoPromptScrollV1` 互抢取消）。通过 `[data-message-id]` → `textSnippet` → 切换后末尾 `[data-testid="user-message"]` 三级定位，并在减少 `scrollTop` 前先在 `[data-testid="agent-chat-scroll"]` 派发合成 `wheel`（`deltaY < 0`）解除 Paseo 0.22 `followOutput` 吸底，将最后提问对齐至视口顶部 `8px`（稳定 420ms 后退出，覆盖 Paseo 200ms 延迟吸底）；遇虚拟化未挂载时尝试点击 `chat-outline-tick-${seq}` 或分步上滑。任何真实用户 `wheel`、`pointerdown`、`touchstart` 或方向/翻页键立即取消。`params.ts` 与 `board-screen.tsx` 新增 `BoardOpenTarget.onOpened` 回调。测试：`tasks-open-oldest-review.test.tsx` 13 passed，`tsc --noEmit` 通过，DOM/隐私审计 clean。

- **一键打开最早待查看会话（2026-12-26）**：新增 `client/tasks/open-oldest-review.tsx`（在 `index.client.tsx` 独立注册 action `tasks.open-oldest-review`、默认快捷键 `Mod+Shift+U` / macOS `⇧⌘U` 与命令中心入口「打开最早待查看会话」/ `"Open earliest review task"`），聚合所有在线已连接主机 `review` 泳道中最早且可打开的非子任务会话；无待查看会话时原地 toast 提示「没有待查看的会话」（不跳出当前会话）；连按时通过跨主机 `globalThis` `visited` 表按签名顺序推进（卡片离开 `review` 或签名变化自动清理/重新纳入）；看板打开时由作用域处理器直接导航，侧边栏常驻处理器走 `openRequest` 令牌（`BoardBlank` 防闪屏）；`client/tasks/data/index.ts` 新增 `readTaskReviewSnapshot`/`ensureTaskReviewSnapshot`（冷启动临时订阅 `attention` 并在结算后释放）；`client/tasks/board/params.ts` 新增 `hasPendingBoardOpen` 与通配符 `hostId`；`client/web.ts` 新增 `currentRouteAgent` 与 `showWebFallbackToast`。测试：`test/unit/tasks-open-oldest-review.test.tsx`（7 passed）；`tsc --noEmit` 通过；相关既有套件（`tasks-chunk-schedule`、`tasks-board-render`、`tasks-all-hosts`、`tasks-board`）共 890 passed。

- **跨机交接（2026-12-25）**。会话命令 `/bp-handoff` 和命令中心的「跨机交接」共用客户端页面。用户选择已连接主机后，客户端从源时间线提取有限文字供审阅，不经过源模型。发送前复查消息版本及目标状态，可选择新建或复用同目录空闲会话。目标主机无需安装此插件。无后台自动转发、跨主机凭据或会话数据库复制。

- **Tasks 详情消息内渲染 Gen-UI 卡片（2026-12-23）**：新增 `client/components/markdown/render/genui-embed.tsx`（读取 genui 发布的 `globalThis.__paseo_genui_fence_embed_v1`，提供 `GenUiEmbedContext` 作用域与 `genuiStateKey` 稳定状态键）；`client/components/markdown/render/code-block.tsx` 在 `assistantReply` 且存在作用域、genui 已加载（apiVersion=1）时，把 ```ui/```app 围栏交给 genui 渲染（genui 缺失/版本不符/无作用域时仍退回原代码块）；`client/tasks/cards/detail-cards.tsx` 的 `TaskDetailCardsProps` 增加可选 `sendMessage`，`TimelineTextBody` 为 `detail-message` 提供 `GenUiEmbedContext`（受 `preferences.liveUiReplies` 控制）；`client/tasks/board/details-sidebar.tsx` 与 `client/tasks/board/phone-board.tsx` 通过 `cardApi(board.paseo, card).agents.ref(card.id).send(text, { activeTurnBehavior: "steer" })` 提供发送（交互按钮回传当前 agent）。测试：新增 `test/unit/markdown-genui-embed.test.tsx`（5 个用例）；`tsc --noEmit` 通过；better-paseo 单元套件 426 passed、1 个既有失败 `check-privacy.test.ts`（monorepo 下扫到其他 fork 的 home-path/email/private-ip，非本次文件）。
- **CJK 加粗修复（2026-12-21）**：新增 `client/components/markdown/cjk-emphasis.ts` 的 `cjkStrongTokenizer`，并在 `client/components/markdown/lex.ts` 的 inline 扩展首位注册。CommonMark 在结束 `**` 前是标点、后紧跟文字（如 `**滨江铂金岛最突出。**安全触板`）时不会闭合强调；该 tokenizer 只在「前是标点 + 后是 CJK 字母」这一 case 下补上闭合（`__` 同理），ASCII 与普通强调仍走 marked 原规则。
- 测试：`test/unit/markdown-cjk-strong.test.ts`（10 个用例）；`markdown-*` 全部 40 个单测通过。

## 说明

- 这些插件以**目录源**安装（`~/.paseo/config.json` 的 `plugins.<id>.path` 指向本仓库子目录），`paseo plugin update` 不会更新它们；改完 `paseo plugin reload <id>`（先 miniclaw 再 SMEC23-0004）。
- 相关运行配置（2026-12-21 已同步双机）：`upgradeMarkdownTables: true`（修复后重新开启）；`appendSystemPrompt` 的可视化分工说明已更新为不再禁用普通 Markdown 表格自动升级。

## better-paseo-antigravity

- **纳入（2026-12-25）**：上游 `robbin/paseo-antigravity` v0.15.0（`df25923c`）作为第 6 个 fork 纳入本仓库。
- **2026-12-27 合并上游 v0.18.0 + `#36`（`02eedfb2`）**：上游 `#36` 已正式修复 `remaining_fraction` 超界（`[0, 1]` 夹取）问题，本地补丁已退役移除，当前代码与上游 `02eedfb2` 完全一致（保留为目录源 fork 便于统一版本管理与双机自动同步）。

## beautiful-chat

- **手机端跨目录全屏 E2EE HTML 预览（2026-12-29）**：新增服务端白名单 RPC `file.html_preview`（`shared/html-preview-rpc.ts` + `index.server.ts`，经 `realpath` 后严格限定 `.html`/`.htm` 且 ≤20 MiB，全程走 Paseo 原生 E2EE 通道、不暴露公网 HTTP）；新增 `client/components/html-preview-modal.tsx`（经 `addComposerItem` 挂载零日常 UI 的 `HtmlPreviewHost` 并按 `host.id` 发布跨插件桥 `globalThis.__beautifulChatHtmlPreviewV1`，内置宽屏报告/1600×900 演示稿自动适应屏宽、`35%–300%` 步进与双指捏合缩放、源码/预览切换）；`client/live-renderers.tsx` 在移动端点击任意 `.html`/`.htm` 链接（含 `paw` 跨工作区路径）直接拉起全屏弹窗，桌面端保持原交互不变。测试：新增 `test/html-preview.test.cjs`（含符号链接绕过 `.env` 拦截验证），全套 157 passed，`tsc --noEmit` 通过。

- **文档链接修饰键点击交互（2026-12-27）**：在 `client/components/path-link-menu.ts` 新增跨主机单一 `window` 捕获阶段 `click` 调度器（`globalThis.__beautifulChatPathModClickV2`，带 `handlerVersion` 升级保护），统一覆盖 Paseo 原生 Markdown 链接、`paseo-chat-polish` 文件芯片（`[data-cp-file-src]`）、`genui` `<File>` 与 `beautiful-chat` `[data-bcpath]`：① `⌘ + 左键`（`metaKey`）直接用系统默认应用打开文档/代码/报告/媒体（`shared/path-open-policy.ts` 新增 `isExecutableOpenPath`，仅 `.app`/`.sh`/`.command`/`.pkg`/`.dmg`/`.exe` 等可执行类型仍弹安全确认；经 `check: true` 解析符号链接后免弹窗打开）；② `⌥ + ⌘ + 左键`（`metaKey + altKey`）直接打开文件所在目录并在访达中高亮定位（`index.server.ts` 同步支持 `open`/`reveal` 剥离 `#L`/`:行号` 选择器，目录目标直接 `open`，并记录结构化 `[beautiful-chat] file.reveal` 日志）；③ 普通左键与 `http:`/`https:`/`mailto:`/`paseo:`/内部路由完全不受影响。多机连接时（Paseo 0.22 未向插件暴露 `useIsLocalDaemon` 且 `useHosts()` 不含连接类型），通过 `PathHostLocalityObserver`（`client.addComposerItem` 不可见观察者）+ `hosts.list()` 收集主机名称，首次修饰键点击弹出一次性「选择当前电脑」菜单并写入该端本地 `localStorage["bc:preferred-open-host"]`（右键路径菜单亦可随时切换）；此后访问远端会话中已同步到本机的路径时自动优先在本机探测并打开/定位，本机不存在再回退远端。测试：新增 `test/path-modifier-click.test.cjs`（8 用例），全套 154 passed，`tsc --noEmit` 通过。
- **纳入（2026-12-21）**：用户选「beautiful-chat 主导聊天」（方案 B）；作为第 5 个 fork 纳入本仓库，基于上游 v0.5.1（`2e6673d5`）。
- **Android 单行标题裁切修复**：移除所有 `selectable` + `numberOfLines={1}` 组合的 `selectable`（React Native Android 下可选中文本与单行截断组合会折行并被卡片高度裁切），涉及 `client/components/tool-callouts.tsx`、`paseo-tool-callouts.tsx`、`wait-callout.tsx`、`status-line.tsx`、`hub-callout.tsx`、`eval-callout.tsx`、`github-body.tsx`、`image-preview.tsx`（共 22 处）；truncated 工具标题样式补 `includeFontPadding: false`。
- **Android 多层灰框修复**：`client/components/theme-tokens.ts` 的 `surfaceGlass` / `surfaceCodeGlass` 仅在 `Platform.OS === "web"` 时使用半透明毛玻璃色（原生没有 backdrop-filter，半透明层叠会呈现多层灰框），原生改为不透明 surface；`tool-callouts.tsx` 的内嵌 `terminalWindow` / `evalOutput` 与 `syntax-highlight.tsx` 容器在原生端不再叠加 `boxShadow`。
- **文案修复**：`client/components/reasoning-trace.tsx` 的步数徽标改为 `1 step` / `N steps`。
- 测试：`node --test test/*.test.cjs` 146 passed；`tsc --noEmit` 通过。
- **主导聊天配置（两机）**：`beautiful-chat` 启用（目录源）；`better-paseo` 设 `chatEnabled=false`（保留 Tasks 看板、文件预览等，仅退出聊天时间线与聊天 DOM 附加，避免 C2 结构冲突）。
