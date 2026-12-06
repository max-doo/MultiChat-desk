> Created: 2026-12-01 06:20 (UTC+8)

# Browser Use 实施契约（worker 协作边界）

本文档是 `feat/browser-use` 分支多 worker 并行开发的**唯一契约权威**。总体设计与选型见 `docs/agent/browser-use-design.md`，本文只定义模块边界、IPC 通道、数据形状与文件所有权。所有开发在 worktree `D:\Project\MultiChat-desk-browseruse` 进行，**禁止触碰主仓 `D:\Project\MultiChat-desk`**。

## 0. 行为变更补记（2026-12-02）：文档工作台槽位落地与工作面隔离

契约第一章「非自由组合模式下 browser 工具退化为『不可用』」已被以下行为取代（用户裁决，2026-12-02）：

1. **文档工作台支持自动开槽**：Agent 在文档工作台（productMode=`workbench`）触发 browser 工具且无可用目标时，`browseruse:create-pane` 仲裁由 `WorkbenchPage` 应答，按 `openExternalInBrowserSlot` 同款保守语义落地侧边槽位——已有浏览器槽位复用（空白起始页原地导航，其余情况追加新标签，不覆盖用户页面）、无槽位/单槽时创建或旁开、双槽已满时按 0.2 节规则落编辑区网页标签。自由工作台模式下仲裁仍由 `FreeWorkbenchPage` 应答；两侧按 productMode 路由互斥，同时只能一方应答。
2. **工作面隔离**：目标解析（含 `browser_tabs` 列表与域名授权推导）按活动 productMode 过滤——文档工作台只看见 `kb-browser-*` 槽位面板，自由工作台只看见自由面板；显式指定跨工作面 wcId 会被明确拒绝。这修复了「文档工作台模式下 Agent 静默接管后台不可见的自由面板」的契约违背。
3. **多标签歧义修复**：`browseruse` 注册表只登记标签的**活跃可见** webview；温备/隐藏标签失活即注销，回切重新登记。此前同一 paneId 的多个温备标签会全部登记，导致目标解析必然报多面板歧义，甚至把 Agent 引导到用户不可见的标签页。

IPC 通道面新增 dev-only 诊断通道 `browseruse:debug-create-pane`（端到端触发仲裁，`is.dev` 守卫，与 `debug-send-key` 同模式），用于槽位落地链路验收。

### 0.1 PDF 读取补记（2026-12-02 22:03）

Chromium 的 PDF 由 PDFium 绘制在插件/OOPIF 中，页面 DOM 只有查看器外壳；`browser_snapshot` 的 DOM 序列化无法读取正文。为此新增 `browser_read_pdf`，并在 `browser_navigate` / `browser_snapshot` 命中 PDF 时返回明确的转接提示，避免 Agent 用预训练记忆补全 PDF 内容。

实现约束：

1. PDF 字节经同一 `Session.fetch` 获取，共享 `persist:shared` Cookie 与 HTTP 缓存；默认在内存中解析，不落盘。单文件上限 40 MB。
2. 文本抽取复用项目已有的 `pdfjs-dist`（与 `WorkbenchPdfViewer` 同源），按页返回 `[第 N 页]` 文本；默认前 3 页 / 约 1.2 万字符，`pages` 支持 `1-3`、`4`、`10-`，`mode="outline"` 返回目录与页码。
3. 文本层为空时返回 `hasTextLayer=false`，提示改用 `browser_screenshot` + 视觉读取；不静默编造。
4. PDF 字节与页文本按 wcId 缓存，导航/面板销毁时清理；扫描件不做默认 OCR。
5. dev-only 诊断通道 `browseruse:debug-snapshot` / `browseruse:debug-read-pdf` 用于 CDP 端到端验收，生产构建不可达。

### 0.2 编辑区网页标签落地补记（2026-12-05）

文档工作台编辑区支持「网页标签」后（方案见 `docs/workbench/workbench-editor-browser-tab-impl-plan.md`），自动打开浏览器的落点顺序与工作面选择规则调整如下，并取代第 0 节第 1 条中「双槽已满时明确报错」的过时描述：

1. **落点顺序**：①侧边栏已有浏览器槽位——沿用复用逻辑（起始页原地导航，其余追加新标签）；②请求不带网址且编辑区存在最近使用的网页标签——激活该标签让它重新可见并登记（编辑区显示文件时网页仍保持挂载，激活只是恢复显示，不重新加载）；③其他情况——在编辑区新开网页标签并激活，历史来源记为 `agent`。**不再转换用户的侧边栏槽位**，`ensureBrowserSlot` 的 `allowConvert` 选项与转换分支已删除。
2. **编辑区面板编号**：`kb-browser-editor`（渲染层 `EDITOR_BROWSER_PANE_KEY`），与槽位编号同属 `kb-browser-` 前缀，`surfaceOfPane` 自动归入文档工作台工作面。编辑区网页沿用 FreeWebTabView 的可见性登记——只有当前显示在编辑区的网页标签登记为 browser-use 目标，用户切到文件标签即注销，Agent 无法在后台操作它。
3. **多目标选择规则**：编辑区网页与侧边浏览器可能同时可见。`resolveTarget` 在文档工作台工作面、存在多个存活目标且没有可用的上次目标时，选择 `attentionAt`（用户最近关注时间）最新的目标——该时间在条目首次登记时初始化、webContents `focus` 事件（用户点击进入网页）时刷新。自由工作台工作面的多目标报错语义不变。

## 一、本期范围（相对设计文档的调整）

用户明确要求的形态：**自由组合（free_workbench）模式下 Agent 与浏览器面板协同**——

1. Agent 感知当前布局中的 browser 面板后，直接在其中操作；
2. 没有 browser 面板时，Agent 通过工具自己创建一个；
3. Agent 操作期间，被操作的浏览器面板覆盖**边缘渐变遮罩**（中间透明），显示**专门设计的 Agent 鼠标指针**，遮罩拦截用户输入避免干扰；用户有明确的退出接管通道。

因此设计文档中「browser-use 专用后台隐藏窗口池」**不在本期范围**：操作目标就是用户可见的浏览器面板。非自由组合模式下 browser 工具退化为「不可用」错误说明。下载拦截、权限分级、scheme 白名单、审批叙事等安全要求**不变**。

## 二、架构与数据流

```
[Renderer 自由工作台]
  FreeWebPaneContent/FreeWebTabView
    ├─ webview 就绪 → invoke browseruse:register-pane {paneId, wcId, url}
    ├─ webview 销毁/LRU → invoke browseruse:unregister-pane {wcId}
    ├─ 监听 on browseruse:overlay-state → 渲染 AgentControlOverlay（W4）
    ├─ 监听 on browseruse:cursor-move → 更新指针位置
    └─ 监听 on browseruse:create-pane {requestId} → 创建 browser 面板
         → invoke browseruse:pane-created {requestId, paneId, wcId | error}

[Main]
  BrowserUseService（单例）
    ├─ 目标注册表：wcId → {paneId, url, WebContents 引用}
    ├─ 面板创建仲裁：发 browseruse:create-pane，等待 pane-created（超时 8s）
    ├─ 感知：注入 domSerializer → snapshot
    ├─ 动作：webContents.debugger CDP（Input/Runtime/Page）
    ├─ 演出：动作时广播 overlay-state / cursor-move
    └─ 权限：browser 工具登记 permissionPolicy，域名授权存储

  browserUseTools.ts → defineTool ×7 → customTools 注入 Agent 会话
```

## 三、IPC 契约（`browseruse:*` 通道族）

返回结构统一 `{ success, data?, error? }`（项目惯例）。

### Renderer → Main（invoke）

| 通道 | 参数 | 说明 |
|---|---|---|
| `browseruse:register-pane` | `{ paneId: string, wcId: number, url: string }` | browser 面板 webview 就绪登记 |
| `browseruse:unregister-pane` | `{ wcId: number }` | 面板销毁/LRU 注销 |
| `browseruse:pane-created` | `{ requestId: string, paneId?: string, wcId?: number, error?: string }` | 创建结果回执 |
| `browseruse:list-panes` | 无 | 调试用：返回注册表快照 |
| `browseruse:overlay-released` | `{ wcId: number }` | 用户接管回报（Esc/接管按钮）：main 立即结束控制会话窗口，键盘封锁与遮罩演出同步解除 |

### Main → Renderer（send/on）

| 通道 | 负载 | 说明 |
|---|---|---|
| `browseruse:create-pane` | `{ requestId: string }` | 请求自由工作台创建 browser 面板 |
| `browseruse:overlay-state` | `{ wcId: number, active: boolean }` | 控制开始/结束（渲染遮罩） |
| `browseruse:cursor-move` | `{ wcId: number, x: number, y: number, vw: number, vh: number, kind: 'move' \| 'click' \| 'type' }` | 指针演出。x/y 为页面视口 CSS 坐标，vw/vh 为当时视口尺寸；渲染层按 webview 元素尺寸换算缩放 |

坐标换算契约：渲染层 `scale = webview元素CSS宽度 / vw`，元素内偏移 `(x*scale, y*scale)`。vw/vh 由 main 在动作时实测（`window.innerWidth/innerHeight`）。

## 四、工具集（customTools，注入 Agent 会话）

**注册形态（2026-12-02 起：deferred 懒加载）**：8 个工具统一以 `exposure: 'deferred'` 注册——常驻注册但不声明进系统提示词，避免约 1k+ tokens 的 schema 固定开销。发现与激活链路：`shellToolModifiers()` 追加 `+tool_search` 激活 pi 内核的 tool-search 扩展；`extensions/deferredToolsCatalog.ts`（注册顺序必须在 system-prompt-trim 之前）向系统提示词写入 `<deferred_tools>` 英文目录（名称+用途+搜索词），模型经 `tool_search("browser")` 一次激活整组（BM25 名称权重最高，中文查询亦可靠命中），激活当轮即可调用，激活记录进 transcript、resume/fork 后保持。目录在工具激活后自消除。worker 显式 allowlist 会话未注册 browser 工具时目录不出现。`tool_search` 本身在 `permissionPolicy` 登记为 control 级（只改变会话工具声明集）。

未来陷阱：deferred 工具**不能**通过 worker 类型定义的显式 allowlist（`allowedTools` 数组）直接激活——内核 `_isDeclarable` 只对 direct/model-only 曝光放行。若未来某类 worker 需要开箱即用的浏览器能力，正确姿势是在会话装配后调 `session.setActiveToolsByName()` 追加，或让其走 tool_search 自助检索（`tools: null` 的 worker 自动具备此路径）。

**实测确认（2026-12-02，dev 实例 CDP 端到端）**：dev 实例上以真实 LLM 会话验证通过——首轮 prompt 中模型主动 `tool_search("browser")` 激活整组并当轮调用 `browser_navigate`，webview 真实加载 example.com（标题 Example Domain）；下一回合开头的 system patch 中 `deferred_tools` 以 null 补丁自消除，且 browser 工具激活跨回合保持、无需重新声明。两点行为备忘：

1. **auto 权限模式下无人值守会话的写类浏览器操作会挂起审批**（PermissionEngine 10 分钟超时后报错拒绝），这是设计行为——`browser_navigate` 等写类操作按契约走逐次审批，bypass 模式直通。自动化测试/脚本化驱动会话须先置 bypass，或接受审批挂起。
2. **排队消息不重触发 before_agent_start**：在 run 未结束时发送的 prompt 会以 steer 方式并入当前 run，`<deferred_tools>` 目录等 sections 不会重算——catalog 自消除只在「回合完全结束后的下一个 run 开头」发生，这是内核语义而非缺陷。

| 工具 | 参数 | 关键行为 |
|---|---|---|
| `browser_tabs` | — | 列出已注册 browser 面板（paneId/wcId/url/title/视口尺寸） |
| `browser_navigate` | `{ url, wcId? }` | 仅 http/https；无目标时先创建面板；返回标题+快照摘要 |
| `browser_snapshot` | `{ wcId?, mode? }` | 返回序列化 DOM + snapshotId + stats；PDF 返回短提示，正文转 `browser_read_pdf` |
| `browser_read_pdf` | `{ wcId?, pages?, maxChars?, mode? }` | 同 Session 取 PDF 字节，`pdfjs` 按页抽文本；支持目录；扫描件返回 `hasTextLayer=false` |
| `browser_click` | `{ index, snapshotId?, wcId? }` | scrollIntoView→重取坐标→CDP 鼠标事件；无响应降级 el.click() |
| `browser_type` | `{ index, text, clear?, wcId? }` | 分层输入 + 读回验证 |
| `browser_scroll` | `{ direction, amount?, wcId? }` | mouseWheel，索引失效重编 |
| `browser_screenshot` | `{ wcId? }` | JPEG 内联随结果返回（模型支持图片时）；同时落盘，路径供用户引用 |

目标解析顺序：显式 wcId → 上次操作目标 → 唯一现存面板 → 多面板时报错要求指定（`browser_tabs` 引导）→ 无面板时自动创建。

**截图语义**：`browser_screenshot` 在 CDP 截图后直接把 JPEG 作为 image block 附在工具结果里，Agent 无需再 `read` 落盘文件，少一次工具往返。是否内联取决于当前模型的输入模态（`ctx.model.input` 含 `image`）；不支持图片的模型只返回文字与路径。落盘仍保留，作为用户可引用的产物，落盘失败不影响已捕获图片的返回。

旧截图不设独立的清理策略，与普通工具结果共用上下文压缩的 L2 链路：上下文占用达到 `triggerPercent` 时，在 `turn_end` 一次性把 `keepRecentToolCalls` 窗口之外的图片结果替换为「保留文字 + 落盘路径 + 回看提示」的文本占位符。批量清理而非每回合只留最近几张，是为了避免每回合改写上下文前缀导致 prompt cache 反复失效。`context_edit` 只改模型投影，原始 base64 仍留在会话文件中，磁盘占用不会因此减少。

**PDF 工具语义**：`browser_read_pdf` 不自动创建面板（无目标时要求先 `browser_navigate`）；默认只读前 3 页，长文档由 Agent 用 `pages` 分段读取，或先 `mode="outline"` 定位章节。返回内容包裹不可信内容边界；扫描件只返回文本层缺失提示，不猜测正文。

**权限**：`click`/`type`/`navigate`（写与导航类）登记进 `permissionPolicy` 的 `BUILTIN_TOOL_EFFECTS`，走既有审批流；域名维度授权存储于 electron-store（`browseruse_domain_grants`）；审批叙事须含「站点 + 元素语义」；`browser_type` 文本在日志/叙事中脱敏（超过 12 字符只留首尾各 2）。

**动作语义分级（2026-12 用户拍板调整，取代原「敏感域名强制逐次确认」）**：

1. 域名授权记忆对敏感域名同样生效——「允许」会话内放行、「总是允许」永久放行、bypass 模式直通；解决知乎/微博等常用站点反复审批的打扰问题。
2. 决定性动作词表（`consequentialActions.ts`，中英双语）按动作语义而非域名拦截：click/type 目标元素文本/aria-label 命中「支付/发布/删除/授权/交易」类词汇时，**豁免域名记忆与 bypass 直通**，逐次确认不可豁免（审批卡不显示「总是允许」）。语义精确到元素文本——用户在 zhihu.com 点「关注」畅通，点「发布」必确认。
3. 弱后果社交动作（关注/点赞/收藏/Like/Follow）不入词表，防止审批疲劳稀释真确认的注意力。

**下载**：Agent 控制期间（overlay active）目标 pane 的 `will-download` 拦截并向 Agent 返回结构化说明；非控制期间不干预用户正常下载。

**快照代际**：每次 snapshot 或动作后重索引递增 snapshotId；动作工具携带过期 snapshotId 拒绝执行。索引定位：序号 + xpath 双备，detach 后按 xpath 重找。

## 五、Worker 分工与文件所有权

### W1 感知内核（wave 1）

- 拥有：`src/main/services/browserUse/domSerializer.ts`（注入脚本源码，模板字符串导出）、`src/main/services/browserUse/serializerTypes.ts`
- 在 spike 阶段验证过的 DOM 提取脚本基础上进化：xpath 双索引、shadow DOM 穿透（参考 `src/shared/utils/webviewScripts.ts` TreeWalker 经验）、同源 iframe 穿透（含 frame 偏移坐标记录 frameX/frameY）、token 三道闸（视口优先/80 字符截断/分页）、`data-browseruse-idx` 标记
- 验收：worktree 内 spike 脚本对 dev 实例 browser 面板实测，chatgpt.com 与一个密集页面提取指标不劣于 spike 基线（104 tokens/12 元素）

### W4 遮罩 UI（wave 1，与 W1 并行）

- 拥有：`src/renderer/src/components/free/web/AgentControlOverlay.tsx`、`src/renderer/src/components/free/web/agentCursorSvg.ts`（或内联）
- 专门设计 Agent 指针图标：SVG，风格遵循 DESIGN.md token，视觉上与普通鼠标明确区分（建议机器人/星芒徽章+箭头组合），深色浅色底都可辨
- 遮罩：四边缘渐变（中间透明）、全量拦截 pointer/keyboard 事件、右上角或顶边的「退出接管」小控件（点击或 Esc 释放）。释放语义：停止当前控制会话的演出与输入封锁、不中止 Agent 任务本身（中止走既有 agent abort）；Agent 的下一个动作会开启新的控制会话，演出自动恢复。接管实现要点：键盘封锁发生在 main 侧 `before-input-event`（webview 聚焦时按键到不了宿主遮罩），故释放必须经 `browseruse:overlay-released` 回报 main 结束会话窗口，否则接管后鼠标已自由、键盘仍被吞。
- 指针动画：监听 `browseruse:cursor-move`，平滑移动（CSS transition），click 时有点击反馈动画，type 时图标微变
- 纯展示组件：props 驱动；可先以 dev 实例手动验证。**不碰** FreeWebPaneContent 的挂载点（集成由 W3 完成），但需给出挂载说明（组件 props/使用方式写文件头注释）

### W2 服务与工具（wave 2，依赖 W1）

- 拥有：`src/main/services/browserUse/BrowserUseService.ts`、`browserUseTools.ts`、`domainGrants.ts`、`src/main/services/browserUse/index.ts`；修改 `src/main/ipcHandlers.ts`（注册通道）、`src/main/services/permissionPolicy.ts`（登记工具效果）
- customTools 接入点：参照 `webFetchTool.ts` 模式，在 `AgentSessionService` customTools 数组追加（三个注册点）——**该文件修改幅度控制在最小**，追加数组元素即可
- 审批叙事扩展：`narrateApproval` 增加 browser 工具分支（站点+元素语义）
- 验收：CDP 行为级脚本全链路（navigate→snapshot→click→type→读回）

### W3 渲染层桥接（wave 2，与 W2 并行）

- 拥有：`src/preload/index.ts` + `src/preload/index.d.ts`（API 类型派生）、renderer 侧注册逻辑（`FreeWebTabView.tsx`/`FreeWebPaneContent.tsx` 的 register/unregister 接线）、`browseruse:create-pane` 监听与面板创建（复用 `freeWorkbenchStore.addPane('browser')` 路径）、overlay-state/cursor-move 事件订阅分发、AgentControlOverlay 挂载（W4 产出）
- 注意 preload 的 API 类型契约：`src/preload/index.d.ts` 与 `src/renderer/src/env.d.ts` 均从 preload 导出类型派生，不维护重复接口
- 创建面板时的初始 URL：tool 指定的 url 直接导航，未指定则保持面板默认起始页

## 六、共同约束

- TypeScript strict，禁 any；eslint 零警告（按文件过滤自查）
- 定向类型检查：`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 与 `tsconfig.web.json` 同理
- 不改无关文件；worker 间交叉文件（ipcHandlers/preload）按所有权划分，冲突留给主控集成
- 每个 worker 完成时：报告改动文件清单、验证证据（命令输出）、未决问题
- 提交规范：worker 不自行 git commit，主控统一验收后提交
