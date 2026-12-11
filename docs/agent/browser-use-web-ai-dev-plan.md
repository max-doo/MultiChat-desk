> Created: 2026-12-11 16:37 (+08:00)

# Agent `browser-use` 直接操控 Web AI 面板开发方案

> 本文档是「让 Agent 通过 `browser_*` 工具直接操控文档工作台与自由工作台中的 Web AI 面板，并补齐完整 `browser_wait_for` 与 `browser_type.submit` 能力」的权威实施规范与验收基准。总体 `browser-use` 契约见 [browser-use-impl-contract.md](browser-use-impl-contract.md)。

---

## 一、背景与设计目标

当前 MultiDeck 的 `browser_*` 工具组只注册了内置浏览器面板（`FreeWebTabView`），承载 ChatGPT、Claude、Gemini、DeepSeek 等 Web AI 平台的 `WebviewCard` 未接入注册表、无控制遮罩且缺少等待流式回答完成与回车提交的原语。

本期目标（一次性完整落地）：

1. **双工作台 Web AI 面板全接入**：同时打通**文档工作台侧边栏 AI 面板**（`WorkbenchAiSidebar`）与**自由工作台 AI 面板**（`FreePaneHost` 中的 `FreeAiPane`），复用统一的渲染层 Hook 与 `AgentControlOverlay` 控制演出与接管。
2. **严格的路由与导航安全隔离**：默认隐式解析（省略 `wcId`）优先且仅自动选择浏览器面板，绝不在打开外部 URL 时静默覆盖用户的 Web AI 对话；显式传入 `wcId` 可操控当前活动工作面的任意浏览器或 Web AI 面板，且禁止对 Web AI 面板执行跨域 `browser_navigate`。
3. **补齐完整 `browser_wait_for` 工具**：参照 `playwright-mcp` 最佳实践并增强流式稳定检测，支持 `time`、`text`、`textGone`、`untilStable`、`stableMs` 与 `wcId`，只读免审批，支持 `AbortSignal` 立即取消，等待期间不锁死用户键鼠。
4. **`browser_type` 支持 `submit?: boolean`**：在三层输入读回验证通过后派发 CDP `Enter` 提交，解决部分 Web AI 发送按钮为非标准 `<div>` 或无文案 SVG 按钮的问题。
5. **权限词表防误伤**：对 Web AI 面板放宽 `send message` 的 `humanOnly` 逐次强拦截（纳入正常域名授权记忆），同时保留删除、支付、发布等高危词条的人工确认。

---

## 二、总体架构与边界约束

```
[Renderer]
  hooks/useBrowserUseWebview.ts（公共 Hook：注册/注销 + overlay 状态 + 坐标换算 + 接管释放）
    ├─ components/free/web/FreeWebTabView.tsx
    │    └─ kind='browser', unregisterWhenHibernated=false
    └─ components/WebviewCard.tsx（可选 browserUse prop opt-in）
         ├─ components/free/FreePaneHost.tsx (FreeAiPane)
         │    └─ kind='ai', surface='free', visible=isLivePane, unregisterWhenHibernated=true
         └─ components/workbench/WorkbenchAiSidebar.tsx
              └─ kind='ai', surface='workbench', visible=(visible && shown), unregisterWhenHibernated=true

[Preload & IPC]
  browseruse:register-pane { paneId, wcId, url, kind?, surface?, label?, platformId? }

[Main]
  services/browserUse/BrowserUseService.ts
    ├─ PaneEntry / BrowserActionTarget / BrowserPaneInfo（显式 kind + surface + label + platformId）
    ├─ resolveTarget（browserOnlyWhenImplicit 隔离 + 无浏览器面板时列出可用 AI 面板）
    ├─ navigateTo / waitNavigationSettled（AI 面板禁止跨域跳转）
    ├─ waitFor（time / text / textGone / untilStable + AbortSignal + 轻量页面探针）
    └─ typeIntoElement（新增 submit?: boolean → CDP Enter + 快照刷新）
  services/browserUse/consequentialActions.ts（isAiPane 时豁免 'send message'）
  services/browserUse/browserUseTools.ts（8 → 9 个工具，新增 browser_wait_for，扩展 browser_type/browser_tabs/browser_navigate）
  services/permissionPolicy.ts（BUILTIN_TOOL_EFFECTS 登记 browser_wait_for 为 read）
  extensions/deferredToolsCatalog.ts（9 tools 目录更新）
```

### 硬性约束

- **工作面与非工作台隔离**：仅接入工作台中的 Web AI（`FreeAiPane` 与 `WorkbenchAiSidebar`）；`MainPage`、`QuickPage`、`SummaryPanel`、`MindmapSidebarView` 不传 `browserUse` prop，保持零变更、零回归。
- **隐藏/休眠/退休门控**：
  - `WorkbenchAiSidebar` 通过 `mountedSidebarModels` 保活渲染多个平台卡，非当前卡为 `display: none`，必须传 `visible: visible && shown`，隐藏或侧栏收起时立即注销 `wcId`。
  - `FreeAiPane` 位于 `FreePanePool` 中，切预设退入退休温存池（`retiredPanes`）时仍挂载在 DOM 中，必须通过 `useFreeWorkbenchStore((s) => Boolean(s.panes[pane.id]))` 判定 `isLivePane`，退休期间立即注销 `wcId`。
  - Web AI 面板被 `webviewResourceGovernor` 休眠导航到 `about:blank` 时，`unregisterWhenHibernated: true` 驱动注销；唤醒后自动重新登记。
- **权限登记铁律**：`browser_wait_for` 必须在 `src/main/services/permissionPolicy.ts` 的 `BUILTIN_TOOL_EFFECTS` 中登记为 `kind: 'read'`；漏登会导致 `UNKNOWN_EFFECT` 并在 auto 模式下每次弹出审批卡。

---

## 三、模块级详细设计与实施规范

### 1. 目标模型与 IPC 契约扩展

#### 1.1 类型与服务层接口（`BrowserUseService.ts` & `index.ts`）

- 导出以下类型（并在 `src/main/services/browserUse/index.ts` 一并导出 `BrowserPaneKind`、`BrowserSurface`、`BrowserPaneMeta`、`BrowserWaitForOptions`、`BrowserWaitForOutcome`）：

```ts
export type BrowserPaneKind = 'browser' | 'ai'
export type BrowserSurface = 'workbench' | 'free'

export interface BrowserPaneMeta {
  kind?: BrowserPaneKind
  surface?: BrowserSurface
  label?: string
  platformId?: string
}

export interface BrowserPaneInfo {
  paneId: string
  wcId: number
  url: string
  kind: BrowserPaneKind
  surface: BrowserSurface
  label?: string
  platformId?: string
}
```

- `PaneEntry` 与 `BrowserActionTarget` 扩展：
  - `PaneEntry` 增加 `kind: BrowserPaneKind`、`surface: BrowserSurface`、`label?: string`、`platformId?: string`。
  - `BrowserActionTarget` 增加 `kind: BrowserPaneKind`、`label?: string`、`platformId?: string`。
- `registerPane(paneId: string, wcId: number, url: string, meta?: BrowserPaneMeta)`：
  - `kind` 缺省为 `'browser'`。
  - `surface` 缺省回退 `paneId.startsWith('kb-browser-') ? 'workbench' : 'free'`（向后兼容旧调用）。
  - `label` / `platformId` 做去空白归一化（空串转为 `undefined`）。
  - 当 `this.panes.get(wcId)` 已存在（`existing` 分支）时：
    - 同步更新 `existing.paneId`、`existing.url`（`url || existing.url`）、`existing.kind`、`existing.surface`、`existing.label`、`existing.platformId`；
    - 保留 D6 `this.sendToMainWindow('browseruse:overlay-state', { wcId, active: this.isOverlayActive(wcId) })` 重播逻辑。
- `listPanes(activeSurfaceOnly = true)`：
  - 过滤条件从 `surfaceOfPane(entry.paneId) === surface` 改为 `entry.surface === surface`。
  - 返回字段包含 `paneId`、`wcId`、`url`、`kind`、`surface`、`label`、`platformId`。

#### 1.2 IPC 与 Preload 契约同步

- `src/main/ipc/browser.ts`：
  - `browseruse:register-pane` 参数校验扩展为接收可选 `kind`（仅 `'browser' | 'ai'` 合法，否则回落 `'browser'`）、`surface`（仅 `'workbench' | 'free'` 合法，否则 `undefined` 交由服务回退）、`label`（string）、`platformId`（string），并透传给 `browserUseService.registerPane(paneId, wcId, url, meta)`。
- `src/preload/index.ts`：
  - `browserUseRegisterPane` 参数类型扩展为：
    ```ts
    browserUseRegisterPane: (payload: {
      paneId: string
      wcId: number
      url: string
      kind?: 'browser' | 'ai'
      surface?: 'workbench' | 'free'
      label?: string
      platformId?: string
    }) => Promise<{ success: boolean; error?: string }>
    ```
- `src/preload/index.d.ts` 与 `src/renderer/src/env.d.ts`：
  - 核对两者均为 `import type { API } from ...` 自动派生，无需维护重复手写接口。
- `src/renderer/src/services/browserUseBridge.ts`：
  - 导出 `BrowserUsePaneMeta` 类型，扩展 `registerBrowserUsePane(paneId: string, wcId: number, url: string, meta?: BrowserUsePaneMeta)` 透传给 `window.api.browserUseRegisterPane`。

#### 1.3 目标解析隔离（`BrowserUseService.resolveTarget`）

签名更新为：

```ts
public async resolveTarget(
  explicitWcId: number | undefined,
  allowCreate: boolean,
  initialUrl?: string,
  options?: { browserOnlyWhenImplicit?: boolean }
): Promise<TargetResolution>
```

解析顺序如下：

1. **显式指定 `explicitWcId`**：
   - 未在 `this.panes` 中或 `entry.wc.isDestroyed()`：返回错误，若有同 `surface` 备选提示，引导省略 `wcId` 或调用 `browser_tabs` 复制真实 `wcId`。
   - `entry.surface !== surface`：返回错误「`wcId ${explicitWcId} 属于另一个工作台工作面的面板（当前不在前台），不可操作。请省略 wcId 自动解析当前工作面的浏览器面板，或用 browser_tabs 查看可用面板`」。
   - 合法且同工作面：直接命中返回（`browser` 或 `ai` 均可）。
2. **未指定 `explicitWcId`（隐式解析）**：
   - 记 `browserOnly = options?.browserOnlyWhenImplicit === true`。
   - **步骤 A（上次目标 `lastTargetWcId`）**：若 `lastTargetWcId` 存在、未销毁、`entry.surface === surface`、且 `(!browserOnly || entry.kind === 'browser')`，直接返回。
     - 设计意图：Agent 先通过 `wcId` 显式选中一个 Web AI 面板后，后续连续的 `browser_snapshot`、`browser_type`、`browser_click`、`browser_wait_for`、`browser_scroll`、`browser_screenshot` 可省略 `wcId` 继续在同一 AI 面板执行；而调用 `browser_navigate`（`browserOnly = true`）时不会被上一次操作的 AI 面板劫持。
   - **步骤 B（优先匹配 `kind === 'browser'` 存活面板）**：
     - 过滤 `surfaceEntries` 中未销毁的 `browserEntries` 与 `aiEntries`。
     - 若 `browserEntries.length === 1` → 直接返回该浏览器面板。
     - 若 `browserEntries.length > 1`：
       - `surface === 'workbench'` → 选择 `attentionAt` 最大的浏览器面板（保留文档工作台多浏览器消歧规则）。
       - `surface === 'free'` → 返回歧义错误，列出所有存活面板（同时包含 `browserEntries` 与 `aiEntries` 的 `wcId`、`kind`、`label`、`url`），引导先调用 `browser_tabs` 或显式传 `wcId`。
   - **步骤 C（`browserEntries.length === 0` 且存在 `aiEntries`）**：
     - 若 `!browserOnly`（非 `browser_navigate` / 非需要新建浏览器的动作）：
       - **禁止静默创建空白浏览器面板**。直接返回明确引导错误，列出所有可用 Web AI 面板（含 `wcId`、`label`、`url`），提示「当前工作面没有已打开的浏览器面板，但检测到以下网页 AI 面板。如需操作网页 AI 请在工具参数中显式传入对应 wcId（或先调用 browser_tabs 查看）；如需打开普通网页请调用 browser_navigate」。
     - 若 `browserOnly`（如 `browser_navigate`）：跳过 `aiEntries`，继续执行步骤 D（自动创建浏览器面板）。
   - **步骤 D（`allowCreate` 兜底）**：
     - `!allowCreate` → 返回 `'当前没有可用的浏览器或网页 AI 面板'`。
     - `allowCreate` → 走原有 `requestCreatePane(initialUrl)` 创建浏览器面板并轮询等待注册。

> **注意**：`browser_tabs` 工具调用后不会改变 `lastTargetWcId`；其余工具经 `resolveTargetOrError` / `resolveExistingTargetOrError` 成功解析后都会调用 `noteTargetUsed(wcId)`。

#### 1.4 禁止 Web AI 面板跨域 `browser_navigate`

在 `BrowserUseService.navigateTo`（或同时在 `browserUseTools.ts` `browser_navigate` 入口校验）中增加守卫：
- 在 `resolveTargetOrError(params.wcId, url, { browserOnlyWhenImplicit: true })` 拿到 `target` 后：
- 若 `target.kind === 'ai'`：
  - 获取当前 URL：`const currentUrl = (() => { try { return target.wc.getURL() } catch { return '' } })()`。
  - 使用 `domainKeyOfUrl(url)` 与 `domainKeyOfUrl(currentUrl)`（来自 `domainGrants.ts`）提取 eTLD+1 域名。
  - 若两者均为非空域名且 `targetDomain !== currentDomain`：
    - 拒绝导航，返回失败结果：
      `目标 wcId=${target.wcId} 是网页 AI 面板（${target.label || target.platformId || target.paneId}），不允许导航到外部域名 ${targetDomain}（当前属于 ${currentDomain}）。如需打开普通网页，请省略 wcId 参数以使用浏览器面板。`
  - 若同域名（例如在同一平台下打开某个历史对话 URL），放行导航。

---

### 2. 完整 `browser_wait_for` 工具

#### 2.1 参数 Schema 与语义（`browserUseTools.ts`）

新增第 9 个 deferred 工具 `browser_wait_for`：

```ts
parameters: Type.Object({
  time: Type.Optional(
    Type.Number({
      description:
        '等待时长（秒，1-30）。仅传 time 时做固定等待；与 text/textGone/untilStable 合用时表示最大超时秒数（条件模式缺省默认 15 秒，上限 30 秒）',
      minimum: 0.5,
      maximum: 30
    })
  ),
  text: Type.Optional(Type.String({ description: '等待页面可见文本中出现该子串（不区分大小写）' })),
  textGone: Type.Optional(Type.String({ description: '等待页面可见文本中该子串消失（不区分大小写，如“正在思考”“停止生成”）' })),
  untilStable: Type.Optional(
    Type.Boolean({
      description: '是否等待页面可见文本停止变化（推荐在向 Web AI 发送消息后设为 true，用于等待流式回复结束）'
    })
  ),
  stableMs: Type.Optional(
    Type.Number({
      description: '配合 untilStable 使用：页面文本连续无变化的判定时长（毫秒，默认 2000，范围 500-5000）',
      minimum: 500,
      maximum: 5000
    })
  ),
  wcId: Type.Optional(
    Type.Number({
      description: '目标面板 wcId；只能从 browser_tabs 输出或之前的工具结果中复制，禁止猜测编造。缺省自动解析，通常不传'
    })
  )
})
```

`outputSchema`：
```ts
outputSchema: Type.Object({
  matched: Type.Boolean(),
  reason: Type.String(),
  elapsedMs: Type.Number()
})
```

参数校验：
- 归一化 `text = params.text?.trim() || undefined`、`textGone = params.textGone?.trim() || undefined`、`untilStable = params.untilStable === true`、`hasTime = typeof params.time === 'number' && Number.isFinite(params.time)`。
- 若 `!hasTime && !text && !textGone && !untilStable` → 返回 `fail('至少提供 time、text、textGone 或 untilStable 之一')`。
- 解析目标走 `resolveExistingTargetOrError(params.wcId)`（纯等待不自动创建空白浏览器面板）。
- 透传 `execute` 第 3 个参数 `signal: AbortSignal | undefined` 到 `service.waitFor(...)`。

#### 2.2 `BrowserUseService.waitFor` 核心实现

```ts
export interface BrowserWaitForOptions {
  timeSeconds?: number
  text?: string
  textGone?: string
  untilStable?: boolean
  stableMs?: number
  signal?: AbortSignal
}

export interface BrowserWaitForOutcome {
  success: boolean
  matched: boolean
  reason: 'time' | 'text' | 'textGone' | 'stable' | 'stable-unchanged' | 'timeout' | 'aborted' | 'error'
  elapsedMs: number
  changed?: boolean
  error?: string
}
```

关键实现细节：

1. **绝不调用 `noteOverlayActivity(wcId)`**：等待是纯只读观测（与 `takeSnapshot` 一致），等待期间不弹出遮罩、不封锁用户键盘鼠标。
2. **可中断睡眠 `sleepAbortable(ms, signal)`**：每次轮询或固定等待若 `signal?.aborted`，立即清理定时器并返回 `{ success: false, matched: false, reason: 'aborted', elapsedMs, error: '等待已取消' }`。
3. **超时与稳定窗口归一化**：
   - `clampedTimeMs = hasTime ? Math.round(Math.min(30, Math.max(0.5, timeSeconds)) * 1000) : undefined`
   - 纯定时模式（无 `text`、`textGone`、`untilStable`）：等满 `clampedTimeMs`（必须周期检查 `wc.isDestroyed()` 与 `signal`），结束返回 `{ success: true, matched: true, reason: 'time', elapsedMs }`。
   - 条件模式超时：`timeoutMs = clampedTimeMs ?? 15_000`（上限 `30_000`ms）。
   - `stableMs`：`Math.round(Math.min(5000, Math.max(500, options.stableMs ?? 2000)))`。
4. **轻量页面探针脚本（页面内计算子串与 FNV-1a 哈希，不回传整页文本）**：
   - 脚本在 `wc` 中执行（`evaluateInPage`，超时仍受 5s 保护）：
     - 取 `var raw = (document.body && (document.body.innerText || document.body.textContent)) || ''`。
     - 计算规范化小写串用于子串匹配（仅当传入 `text` 或 `textGone` 时）：`var lower = raw.toLowerCase()`，`hasText = text ? lower.indexOf(textLower) !== -1 : false`，`hasTextGone = textGone ? lower.indexOf(textGoneLower) !== -1 : false`。
     - 计算 FNV-1a 32 位哈希（`raw.length` 一并拼接输出如 `h.toString(36) + ':' + raw.length`）。
     - 返回 `{ hasText, hasTextGone, hash, len: raw.length }`。
5. **条件判定状态机**（轮询间隔 `450ms`）：
   - 每次循环先检查 `signal?.aborted` 和 `wc.isDestroyed()`（销毁时返回 `{ success: false, matched: false, reason: 'error', elapsedMs, error: '目标面板页面已销毁' }`）。
   - 采样探针结果若为 `null`（可能正在导航中），跳过本轮判定继续等直到超时。
   - 优先级检查：
     - 若有 `text` 且 `probe.hasText === true` → 返回 `{ success: true, matched: true, reason: 'text', elapsedMs }`。
     - 若有 `textGone` 且 `probe.hasTextGone === false` → 返回 `{ success: true, matched: true, reason: 'textGone', elapsedMs }`。
     - 若 `untilStable`：
       - 首次有效采样初始化 `lastHash = probe.hash`，`lastChangeAt = Date.now()`，`sawChange = false`。
       - 后续若 `probe.hash !== lastHash`：`lastHash = probe.hash`，`lastChangeAt = now`，`sawChange = true`。
       - 若 `sawChange && now - lastChangeAt >= stableMs` → 返回 `{ success: true, matched: true, reason: 'stable', elapsedMs, changed: true }`。
       - 若 `!sawChange && now - startTime >= Math.max(stableMs, Math.min(timeoutMs, 5000))` → 返回 `{ success: true, matched: true, reason: 'stable-unchanged', elapsedMs, changed: false }`。
   - 超出 `timeoutMs` 仍未满足：
     - 返回 `{ success: true, matched: false, reason: 'timeout', elapsedMs }`（注意 `browserUseTools.ts` 对 `matched: false` 不设 `isError: true`，而是返回友好提示让 Agent `browser_snapshot` 检查进度或继续调用 `browser_wait_for`）。

#### 2.3 权限登记

在 `src/main/services/permissionPolicy.ts` 的 `BUILTIN_TOOL_EFFECTS` 中紧邻 `browser_scroll` 添加：

```ts
browser_wait_for: {
  kind: 'read',
  paths: 'none',
  reversible: true,
  description: '等待页面满足指定文本条件、内容稳定或经过固定时长，无页面写入副作用。'
},
```

---

### 3. `browser_type` 支持 `submit?: boolean`

- `BrowserUseService.typeIntoElement` 签名改为：
  `public async typeIntoElement(target: BrowserActionTarget, element: SerializedElement, text: string, clear: boolean, submit = false)`
- 返回类型增加 `submitted?: boolean`、`domChanged?: boolean`。
- 逻辑：
  - 在原有三层输入（`insertText` → `execCommand` → `value-injection`）读回验证通过后：
  - 若 `!submit`：保持原有 `takeSnapshot(wcId)` 与返回。
  - 若 `submit === true`：
    - 获取输入前（或输入后提交前）缓存的 `hashBefore = this.snapshots.get(wcId)?.hash`；
    - 通过 `this.withDebugger(wc, ...)` 派发 `Enter` 键：
      ```ts
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        text: '\r'
      })
      await sleep(30)
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13
      })
      ```
    - 若 CDP `Enter` 抛错，返回 `{ success: false, error: '文本已输入，但按 Enter 提交失败: ...' }`。
    - `this.noteOverlayActivity(wcId)`，等待 `350ms`，执行 `const refreshed = await this.takeSnapshot(wcId)`，`domChanged = refreshed ? hashText(refreshed.llmText) !== hashBefore : undefined`，续期 `noteWriteAction(wcId)`，返回 `submitted: true`、`domChanged`、`snapshotId`。
- `browserUseTools.ts` 中 `browser_type`：
  - `parameters` 新增 `submit: Type.Optional(Type.Boolean({ description: '输入完成后按 Enter 提交，默认 false；Web AI 对话框或搜索框推荐开启' }))`。
  - `outputSchema` 可保持兼容或新增可选字段，向 `typeIntoElement` 传入 `params.submit === true`。
  - 返回文本区分是否提交：如 `已输入「...」并按 Enter 提交（方式: ...，读回验证通过，快照代际 #...）`。

---

### 4. 权限词表与域名推导适配

#### 4.1 `consequentialActions.ts`

- 修改 `detectConsequentialAction` 签名：
  ```ts
  export function detectConsequentialAction(
    text: string | undefined | null,
    options?: { isAiPane?: boolean }
  ): ConsequentialMatch | null
  ```
- 当 `options?.isAiPane === true` 时，跳过 `term === 'send message'`（允许在 Web AI 面板内将发送对话消息纳入普通域名授权记忆，避免每次提问都被 `humanOnly` 弹窗打断）。
- 其余全部高危词条（`delete`、`删除`、`支付`、`publish`、`post now`、`tweet`、`send email` 等）对 AI 面板依然有效。

#### 4.2 `BrowserUseService.ts` 权限目标解析修复

- 检查 `resolveUrlForToolArgs` 与 `buildPermissionVerdict`：
  - 统一使用 `entry.surface === surface` 判定（取代旧 `surfaceOfPane`）。
  - 对于 `browser_navigate` 省略 `wcId` 的情况，`lastTargetWcId` 若是 `kind === 'ai'`，**不得把该 AI 面板的 URL 当作当前操作 URL**（与 `resolveTarget` 的 `browserOnlyWhenImplicit` 规则严格一致）。
  - 提取当前操作对应的目标条目 `targetEntry`，把 `{ isAiPane: targetEntry?.kind === 'ai' }` 传入 `detectConsequentialAction`。
  - 同理，`recordGrantDecision` 若 `browser_navigate` 省略 `wcId`（带 `args.url`），直接记录 `args.url`；其他写入工具按匹配到的目标 URL 记录。

---

### 5. 渲染层公共 Hook 与双工作台接入

#### 5.1 新建 `src/renderer/src/hooks/useBrowserUseWebview.ts`

将 `FreeWebTabView.tsx` 中的 browser-use 生命周期和遮罩演出逻辑抽取为可复用 Hook：

```ts
export interface UseBrowserUseWebviewOptions {
  enabled: boolean
  paneId: string
  webviewRef: RefObject<Electron.WebviewTag>
  visible: boolean
  isHibernated: boolean
  unregisterWhenHibernated?: boolean
  kind: 'browser' | 'ai'
  surface: 'workbench' | 'free'
  label?: string
  platformId?: string
  getUrl: () => string
  onNavigationIntent?: () => void
  onOverlayActive?: () => void
}

export interface UseBrowserUseWebviewResult {
  reportWebviewReady: (wcId: number) => void
  overlayActive: boolean
  overlayCursor: AgentControlCursorState | null
  handleOverlayRelease: () => void
  wcIdRef: React.MutableRefObject<number | null>
}
```

必须满足以下生命周期不变量：
1. `shouldBeRegistered = enabled && visible && (!unregisterWhenHibernated || !isHibernated)`。
2. **`reportWebviewReady(wcId)`**：
   - 若 `wcIdRef.current !== null && wcIdRef.current !== wcId`（guest 进程崩溃重建）：若此前已注册，先用旧 `paneId` + 旧 `wcId` 调用 `unregisterBrowserUsePane`，重置 `registeredRef.current = false`。
   - 更新 `wcIdRef.current = wcId`。
   - 若 `shouldBeRegistered` 为真且尚未以当前 `(paneId, wcId, kind, surface, label, platformId)` 登记，调用 `registerBrowserUsePane(paneId, wcId, getUrl(), { kind, surface, label, platformId })` 并记下最新元数据签名。
3. **响应式同步 effect**：
   - 依赖 `[enabled, visible, isHibernated, unregisterWhenHibernated, paneId, kind, surface, label, platformId]`。
   - 若 `wcId === null` 直接返回。
   - 若 `shouldBeRegistered` 为假：若 `registeredRef.current` 为真，用已登记的 `lastRegisteredPaneIdRef.current` 和 `wcId` 注销并复位 `registeredRef.current = false`、`setOverlayActive(false)`、`setOverlayCursor(null)`。
   - 若 `shouldBeRegistered` 为真：若未登记或元数据签名（`paneId/kind/surface/label/platformId`）变化，调用 `registerBrowserUsePane` 登记/刷新；若仅 `paneId` 发生变化，确保先注销旧 `wcId` 再用新 `paneId` 登记，或由 `registerPane` 的 `existing` 分支覆盖更新（后者更稳，避免注销-注册瞬态窗口丢失）。
4. **卸载 cleanup effect**：
   - 组件卸载时若 `wcIdRef.current !== null && registeredRef.current`，调用 `unregisterBrowserUsePane(lastRegisteredPaneIdRef.current || paneId, wcIdRef.current)` 并清空 ref。
5. **事件订阅**（仅 `enabled` 为真时挂载）：
   - `window.api.onBrowserUseOverlayState`：匹配 `wcIdRef.current`；上升沿重置 `overlayReleasedRef.current = false`；触发 `onOverlayActive?.()`；更新 `overlayActive` 与 `overlayCursor`。
   - `window.api.onBrowserUseCursorMove`：匹配 `wcIdRef.current` 且 `!overlayReleasedRef.current`；用 `scale = webview.clientWidth / vw` 换算坐标；`elementWidth <= 0` 时忽略。
   - `window.api.onBrowserUseOverlayRelease`：匹配 `wcIdRef.current` 时触发 `handleOverlayRelease()`。
   - `window.api.onBrowserUseNavigationIntent`：若传入 `onNavigationIntent`，匹配 `wcIdRef.current` 时调用。

#### 5.2 重构 `FreeWebTabView.tsx`

- 用 `useBrowserUseWebview` 替换第 147-193 行与 608-676 行的手写逻辑。
- 传入：`enabled: true`、`kind: 'browser'`、`surface: paneId.startsWith('kb-browser-') ? 'workbench' : 'free'`、`unregisterWhenHibernated: false`、`getUrl: () => { const pane = binding.reader.getPane(); return pane?.tabs.find((t) => t.id === tab.id)?.url || '' }`。
- `onNavigationIntent`：`agentHistorySuppressedRef.current = true; markBrowserNavigation(paneId, tab.id, 'agent')`。
- `onOverlayActive`：`agentHistorySuppressedRef.current = true`。
- `onWebviewReady` 中调用 `browserUse.reportWebviewReady(wcId)`，保持 `waitForBrowserUsePaneWcId` / `waitForNextBrowserUsePaneWcId` 时序零变化。

#### 5.3 改造 `WebviewCard.tsx`

- `WebviewCardProps` 新增可选字段：
  ```ts
  browserUse?: {
    paneId: string
    surface: 'workbench' | 'free'
    visible: boolean
    label: string
    platformId: string
  }
  ```
- 在 `useWebviewLifecycle` 之后调用 `useBrowserUseWebview`（需要用到 `isHibernated`）。
- 为避免改变 `useWebviewLifecycle` 的回调引用稳定性导致 effect 重挂，将外部 `onWebviewReady` 存入 ref，给 `useWebviewLifecycle` 传稳定回调：
  ```ts
  const handleWebviewReadyForLifecycle = useCallback((wcId: number): void => {
    reportBrowserUseReady(wcId)
    onWebviewReadyRef.current?.(wcId)
  }, [reportBrowserUseReady])
  ```
- 在 `<webview ... />` 和 `<ExternalAuthOverlay webviewRef={webviewRef} />` 之后（位于 `<div className="flex-1 relative min-h-0">` 容器内）渲染遮罩：
  ```tsx
  {browserUse && (
    <AgentControlOverlay
      active={browserUseOverlayActive}
      cursor={browserUseOverlayCursor}
      onRelease={handleBrowserUseOverlayRelease}
    />
  )}
  ```
  - 核实该容器为 `relative`，且 `AgentControlOverlay` 在 DOM 顺序上位于 `<webview>` 之后、`z-20`，与 `FreeWebTabView` 一致。

#### 5.4 接入自由工作台 AI 面板（`FreePaneHost.tsx`）

- 在 `FreeAiPane` 组件内订阅：
  `const isLivePane = useFreeWorkbenchStore((s) => Boolean(s.panes[pane.id]))`
  （防止 `FreePanePool` 退休温存池内的透明折叠面板被注册为可操作目标）。
- 传给 `<WebviewCard>`：
  ```tsx
  browserUse={{
    paneId: pane.id,
    surface: 'free',
    visible: isLivePane,
    label: model.name,
    platformId: model.id
  }}
  ```

#### 5.5 接入文档工作台侧边栏 AI 面板（`WorkbenchAiSidebar.tsx`）

- 在 `mountedSidebarModels.map((modelId) => ...)` 中，传给 `<WebviewCard>`：
  ```tsx
  browserUse={{
    paneId: governorKey,
    surface: 'workbench',
    visible: visible && shown,
    label: cardModel.name,
    platformId: cardModel.id
  }}
  ```
  - `visible` 已是 `visibleProp && sidebarOpen`（侧栏收起或不在当前可见槽时为 `false`）；
  - `shown` 是 `modelId === currentModel?.id`（同面板保活的旧平台卡为 `false`）。

---

### 6. 工具文案与目录更新

- `src/main/services/browserUse/browserUseTools.ts`：
  - `browser_tabs`：
    - `description`：明确说明可列出当前活动工作台中所有已注册的**浏览器面板**和**网页 AI 面板**（ChatGPT/Claude/Gemini/DeepSeek 等）。
    - 输出行格式清晰区分：`[浏览器]` 与 `[网页AI · <label>]`，并提示：如无浏览器面板但有网页 AI 面板，需要显式传 `wcId` 操作网页 AI。
  - `browser_navigate`：`description` 与 `promptGuidelines` 明确不能对网页 AI 面板导航到外部域名（要打开普通网页需省略 `wcId`）。
  - `browser_type`：更新 `promptGuidelines`，建议在 Web AI 输入框中传 `submit: true` 提交，随后调用 `browser_wait_for({ untilStable: true })` 等待流式回复完成。
  - `browser_snapshot` / `browser_click` / `browser_scroll` / `browser_screenshot`：文案由“仅浏览器面板”统一更新为“浏览器面板或网页 AI 面板”。
- `src/main/extensions/deferredToolsCatalog.ts`：
  - 更新 `CATALOG_SECTION` 为 `9 tools`，明确提及 Web AI 面板与 `browser_wait_for` / `submit` 能力。

---

## 四、涉及文件清单

| 文件 | 变更类型 | 说明 |
|---|---|---|
| `src/main/services/browserUse/BrowserUseService.ts` | 修改 | 扩展 `PaneEntry/BrowserActionTarget/BrowserPaneInfo`、`surface/kind` 隔离、禁止 AI 跨域导航、`waitFor`、`typeIntoElement.submit`、权限目标解析修复 |
| `src/main/services/browserUse/index.ts` | 修改 | 导出新增类型 |
| `src/main/services/browserUse/consequentialActions.ts` | 修改 | 支持 `options.isAiPane` 豁免 `send message` |
| `src/main/services/browserUse/browserUseTools.ts` | 修改 | 新增 `browser_wait_for`、`browser_type.submit`、更新 `browser_tabs` 等文案 |
| `src/main/services/permissionPolicy.ts` | 修改 | `BUILTIN_TOOL_EFFECTS` 登记 `browser_wait_for` |
| `src/main/extensions/deferredToolsCatalog.ts` | 修改 | 更新 `browser_*` 工具组数量与说明 |
| `src/main/ipc/browser.ts` | 修改 | 扩展 `browseruse:register-pane` 参数校验与透传 |
| `src/preload/index.ts` | 修改 | 扩展 `browserUseRegisterPane` 类型签名 |
| `src/renderer/src/services/browserUseBridge.ts` | 修改 | 扩展 `registerBrowserUsePane` 元数据透传 |
| `src/renderer/src/hooks/useBrowserUseWebview.ts` | 新建 | 抽取可复用的 webview browser-use 注册与遮罩控制 Hook |
| `src/renderer/src/components/free/web/FreeWebTabView.tsx` | 修改 | 改用 `useBrowserUseWebview` |
| `src/renderer/src/components/WebviewCard.tsx` | 修改 | 新增 `browserUse` opt-in prop，接入 Hook 与 `AgentControlOverlay` |
| `src/renderer/src/components/free/FreePaneHost.tsx` | 修改 | `FreeAiPane` 接入 `browserUse`（含 `isLivePane` 门控） |
| `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx` | 修改 | 侧边栏 AI 面板接入 `browserUse`（含 `visible && shown` 门控） |

---

## 五、验收标准

### 静态验收（必须全部通过）
1. `pnpm run lint` 零报错。
2. `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 零报错。
3. `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false` 零报错。
4. `pnpm run build` 打包成功。
5. 契约检查：
   - `browser_wait_for` 已在 `BUILTIN_TOOL_EFFECTS` 登记为 `read`；
   - `browser_wait_for` 轮询绝不调用 `noteOverlayActivity` 且支持 `AbortSignal`；
   - `resolveTarget` 在省略 `wcId` 时不自动命中或导航覆写 AI 面板；
   - `WebviewCard` 未破坏原有 `onWebviewReady` 回调、休眠恢复与非工作台调用方；
   - `FreeWebTabView` 原有 `waitForBrowserUsePaneWcId` 与历史抑制行为零回归。

### 桌面端手动验证清单（`pnpm run dev`）
1. **文档工作台侧边栏 Web AI**：打开文档工作台与侧边 AI（如 DeepSeek/ChatGPT）和 Agent 面板，让 Agent 调用 `browser_tabs`，确认能看到 `[网页AI · ...]` 及其 `wcId`；让 Agent 向该 `wcId` `browser_type(..., submit: true)` + `browser_wait_for({ untilStable: true })` + `browser_snapshot`，确认控制遮罩与指针正常显示、Esc/接管按钮有效、等待结束后能读取完整回答。
2. **多平台切换 & 侧栏折叠门控**：在侧边栏切换平台或折叠侧边栏后调 `browser_tabs`，确认隐藏/未激活的平台卡已注销，不会出现重复或幽灵 `wcId`。
3. **自由工作台 Web AI + 路由隔离**：在自由工作台仅打开一个 AI 面板（无浏览器面板），让 Agent 调用 `browser_navigate("https://example.com")`（不传 `wcId`），确认自动新开浏览器面板而不是覆盖 AI 面板；再让 Agent 对 AI 面板的 `wcId` 调用 `browser_navigate("https://example.com")`，确认被明确拒绝。
4. **权限提示验证**：在 `auto` 模式下让 Agent 点击 Web AI 的发送按钮（`aria-label="Send message"`），确认首次授权域名后可记忆放行，不会触发 `humanOnly` 无限弹窗；但若尝试删除会话（含 `删除` / `delete`）仍需人工逐次确认。
