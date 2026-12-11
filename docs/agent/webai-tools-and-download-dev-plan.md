> Created: 2026-12-11 18:45 (+08:00)

# Web AI 专用工具组（`webai_*`）与 `browser_*` 受控下载开发方案

> 本文档定义双工具组协同架构的第一期实施方案：新增高层 Web AI 工具组 `webai_*`（复用 CLI/`AgentTaskService` 后台并发基建 + 双工作台前台面板打开/多开/直读），并将 `browser_*` 收敛为通用网页自动化与受控产物下载工具（`browser_click.expectDownload`）。前置基础见 [browser-use-web-ai-dev-plan.md](browser-use-web-ai-dev-plan.md)。

---

## 一、职责划分与协同关系

```
[webai_*（5 个 deferred 工具，面向 MultiDeck 13 个已适配平台）]
  ├─ webai_platforms     查询平台列表、登录态(signedIn)与能力(deepResearch/imageDownload/followUp)
  ├─ webai_list_panes    列出当前工作台已打开的前台 Web AI 面板（含 wcId/paneId/platform/url）
  ├─ webai_open          在工作台打开/多开指定平台 AI 面板（支持 url 直达会话），返回 wcId
  ├─ webai_ask           复用 AgentTaskService 后台并发提问/追问/深度研究/附图，可选 openInPanel 拉到前台
  └─ webai_read          使用 selectors.ts + generateGetLatestResponseScript 直读前台面板完整回复

                        ─── 通过 wcId 接力 ───▶

[browser_*（9 个 deferred 工具，聚焦通用网页自动化与非标 UI/产物下载）]
  ├─ 普通网页：导航、读 DOM/PDF、点击、输入（可选 Enter 提交）、滚动、等待、截图
  └─ 前台 AI 面板长尾操作：切换子模型、点击 Canvas/导出控件、expectDownload=true 受控下载产物
```

### 关键边界规则
1. **默认职责分离**：常规打开 AI 面板、发消息、等生成完成、读完整 Markdown 回复、深度研究全部走 `webai_*`；仅当需要操作 `webai_*` 未适配的页面控件或下载产物文件时，才拿 `wcId` 交由 `browser_*` 操作。
2. **安全下载护栏**：`browser_click` 默认 `expectDownload=false` 继续拦截意外下载并提示；只有显式传入 `expectDownload=true` 时才将下载文件落盘到工作区 `.multideck/downloads/`（或降级目录）并返回路径，且支持 ChatGPT/Grok 的 `blob:` 子窗口下载转回。

---

## 二、核心模块设计

### 1. 受控文件下载（`BrowserUseService` + `webviewManager` + `workbenchDownloadService`）

- **`BrowserUseService.ts`**：
  - 新增 `BrowserDownloadSavedItem` 与 per-`wcId` 的 `ControlledDownloadCtx`。
  - `isControlledDownloadActive(wcId)` / `isDownloadWatchActive(wcId)` 纳入受控下载上下文。
  - `will-download` 监听按优先级分流：
    1. `hasActiveNativeDownloadContext(sourceWcId)`（`ImageDownloadService` 生图批量下载）→ 让行直接返回；
    2. `this.controlledDownloads.get(sourceWcId)` → **不调用 `preventDefault()` / `cancel()`**，使用 `uniquePath(dir, safeFileName(...))` 调用 `item.setSavePath(targetPath)` 静默落盘，监听 `item.once('done')` 收集 `completed` 与 `errors`；
    3. 其他情况维持原有 `preventDefault()` + `item.cancel()` + `downloadNotices` 拦截。
  - `clickElement(target, element, options?)` 扩展 `{ expectDownload?, downloadDir?, downloadTimeoutMs? }`：
    - `cdpResponded` 判定把「已触发下载」纳入成功响应条件，防止下载按钮不改变 DOM 时被误判无响应而降级 `el.click()` 重复点击触发双份下载；
    - 触发下载后等待 `inFlight === 0`（单次触发等待 ≤ 4.5s，传输上限默认 30s），返回 `savedDownloads` 与 `downloadErrors`。
  - `buildPermissionVerdict` 在 `browser_click` 且 `expectDownload: true` 时在元素标签后附注 `（允许下载文件到工作区）`。
- **`webviewManager.ts`**：
  - `did-create-window` 的 `blob:`/`data:` 子窗口转回分支扩展为 `hasActiveNativeDownloadContext(webContents.id) || getBrowserUseService()?.isControlledDownloadActive(webContents.id)`。
- **`workbenchDownloadService.ts`**：
  - `will-download` 监听补充跳过 `getBrowserUseService()?.isDownloadWatchActive(webContents.id)`，防止 Agent 点击期间 AI 面板触发系统保存框。

### 2. 前台 AI 面板打开/多开与直读（Main ↔ Preload ↔ Renderer）

- **Main（`BrowserUseService.ts`）**：
  - 新增 `openAiPane(platform, { url?, newPane? })` 与 `handleAiPaneOpened(payload)`，通过 `'browseruse:open-ai-pane'` / `'browseruse:ai-pane-opened'` 与渲染层仲裁（超时 10s）。
  - 拿到渲染层回执的 `wcId` 后，轮询等待注册表 `panes.get(wcId)` 落位（4s）；若传入 `url` 且当前页面规范化地址与 `url` 不同，调用 `navigateTo(target, url)`（保留 AI 面板同站域名校验）。
  - 新增 `readAiPaneLatestReply(explicitWcId?)`：校验当前工作面的 `kind === 'ai'` 面板（支持显式 `wcId` 或唯一/`lastTargetWcId` 隐式命中），使用 `getSelectors(platformId)` + `generateGetLatestResponseScript(selectors, true)` 与 `generationStopSelectors[platformId]` 提取最新完整回复与 `busy` 状态（无配置时降级读 `document.body.innerText`）。
- **IPC / Preload**：
  - `src/main/ipc/browser.ts` 注册 `browseruse:ai-pane-opened`；
  - `src/preload/index.ts` 暴露 `browserUseAiPaneOpened` 与 `onBrowserUseOpenAiPane`。
- **Renderer 互斥应答**：
  - `FreeWorkbenchPage.tsx`（仅 `productMode === 'free_workbench'`）：`newPane=false` 时优先复用已有同平台面板（休眠态先挂 `waitForNextBrowserUsePaneWcId` 再 `resume()`，就绪态直接取 `wcId`）；`newPane=true` 或无既有面板时调用 `addPane('ai', platform)` 多开并等待 `waitForBrowserUsePaneWcId` 回执。
  - `WorkbenchPage.tsx`（仅 `productMode === 'workbench'`）：`newPane=true` 或当前尚无该平台实例时调用 `createKbPanel('ai', { platform, place: 'secondary' })` 在副栏新建独立实例并激活（按平台独立占 dock 图标，不顶替已有平台）；`newPane=false` 且已有该平台实例时调用 `routeKbPanel('ai', { platform })` 激活复用；按 `kbAiWebviewInstanceId` 获取或等待 `wcId` 回执（统一由主进程拿到 `wcId` 后完成同站导航，避免双重导航竞态）。

### 3. `webai_*` 工具组与目录/权限接线

- 新建 `src/main/services/webAiTools.ts`（`createWebAiTools(workspaceCwd?)`）：注册 `webai_platforms`、`webai_list_panes`、`webai_open`、`webai_ask`、`webai_read`（全部 `exposure: 'deferred'`）。
- `src/main/services/permissionPolicy.ts`：`BUILTIN_TOOL_EFFECTS` 登记上述 5 个工具（`webai_open` 为 `control`，其余 4 个为 `read`）。
- `src/main/extensions/deferredToolsCatalog.ts`：拆分为 `browser_*`（9 tools）与 `webai_*`（5 tools）两个独立探针、各自自消除的目录项。
- `src/main/services/AgentSessionService.ts`：全部 4 处工具装配点透传 `cwd` 给 `createBrowserUseTools` 并接入 `createWebAiTools(cwd)`。

---

## 三、涉及文件清单

| 文件 | 变更类型 | 说明 |
|---|---|---|
| `src/main/services/webAiTools.ts` | 新建 | 5 个 `webai_*` deferred 工具实现 |
| `src/main/services/browserUse/BrowserUseService.ts` | 修改 | 受控下载上下文、`openAiPane`、`readAiPaneLatestReply`、`clickElement` 防双点 |
| `src/main/services/browserUse/index.ts` | 修改 | 重导出新增类型 |
| `src/main/services/browserUse/browserUseTools.ts` | 修改 | `browser_click.expectDownload`、工作区下载目录、职责边界文案 |
| `src/main/webviewManager.ts` | 修改 | 受控下载期转回 `blob:`/`data:` 子窗口下载 |
| `src/main/services/workbenchDownloadService.ts` | 修改 | Agent 下载观察窗跳过保存框 |
| `src/main/ipc/browser.ts` | 修改 | 新增 `browseruse:ai-pane-opened` |
| `src/preload/index.ts` | 修改 | 暴露 `browserUseAiPaneOpened` / `onBrowserUseOpenAiPane` |
| `src/renderer/src/pages/FreeWorkbenchPage.tsx` | 修改 | 自由工作台 `onBrowserUseOpenAiPane` 复用/多开落地 |
| `src/renderer/src/pages/WorkbenchPage.tsx` | 修改 | 文档工作台 `onBrowserUseOpenAiPane` 侧栏落地 |
| `src/main/services/permissionPolicy.ts` | 修改 | 登记 5 个 `webai_*` 工具 effect |
| `src/main/extensions/deferredToolsCatalog.ts` | 修改 | 双工具组独立自消除目录 |
| `src/main/services/AgentSessionService.ts` | 修改 | 4 处工具装配点接入 `createWebAiTools` 并透传 `cwd` |

---

## 四、验收标准

1. `pnpm run lint`、`tsconfig.node.json`、`tsconfig.web.json`、`pnpm run build` 全部通过（exit code 0）。
2. `webai_*` 5 个工具全部在 `BUILTIN_TOOL_EFFECTS` 登记，全部 4 处 `AgentSessionService` 装配点同步挂载。
3. `browser_click(expectDownload: false)` 继续拦截下载；`expectDownload: true` 可落盘且不触发 `el.click()` 双份下载。
4. `pnpm run dev` 桌面实测：后台 `webai_ask` 多平台并发 + `openInPanel: true` 打开前台、`webai_open({ newPane: true })` 多开、`webai_read` 直读完整回复、`browser_click({ expectDownload: true })` 下载产物文件到 `.multideck/downloads/`。
