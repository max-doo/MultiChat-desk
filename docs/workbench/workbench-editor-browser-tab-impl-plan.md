> Created: 2026-12-05 22:33 (+08:00)

# 文档工作台编辑区浏览器标签页实施方案

## 目标与定位

文档工作台的右侧侧边栏已经可以打开浏览器，但侧边栏宽度有上限，双槽并存时每个槽位更窄。查资料这类“边写边看”的场景适合侧边栏；当网页本身就是工作对象时，例如在线编辑 Google 文档、预览本地开发中的 Web 应用，或让 Agent 在侧边栏对话、同时操作一个宽屏网页，窄面板就不够用。

本方案在文档工作台的主编辑区新增“网页标签”：一个网页就是编辑区标签栏里的一个标签，与 Markdown、代码、PDF 等文件标签并列，切换、关闭、固定、拖动排序的方式与文件标签一致。标签内部只有一条地址栏和网页内容，不再嵌套第二层浏览器标签条。

分工原则是：主编辑区放用户正在处理的对象，侧边栏放辅助内容。这与侧边栏设计稿中“侧边栏不做面板最大化”的决定一致（见 `docs/workbench/kb-sidebar-slots-redesign-impl-plan.md` 的“与自由组合的边界”一节）：本功能不是把侧边浏览器放大，而是让网页成为编辑区可以打开的一种内容。

本功能只属于文档工作台。自由组合模式已经有独立的浏览器面板，其文件面板虽然复用同一套工作台 store 与标签栏组件，但不得出现网页标签及其入口。

## 现状与可复用能力

浏览器内核已经完整可复用。自由组合的网页组件 `FreeWebTabView`、温备与卸载策略 `useWebTabLRU`、书签起始页 `BrowserStartPage`、历史记录桥 `markBrowserNavigation` 都通过 `src/renderer/src/components/free/web/webTabStoreContext.ts` 中的 `WebTabStoreBinding` 接口读写标签状态。侧边浏览器槽位正是靠 `src/renderer/src/components/workbench/kbBrowserSlotStore.ts` 中的适配器把 workbenchStore 的槽位状态包装成这个接口，从而零修改复用整套网页栈。编辑区网页标签采用同样做法，只需要再写一个适配器。

编辑区标签栏已有“虚拟标签”先例。`src/renderer/src/store/workbenchStore.ts` 中的新标签页使用 `__new_tab__:` 前缀路径（常量 `WORKBENCH_NEW_TAB_PREFIX`、判定函数 `isNewTabPath`），激活时清空当前文件状态，关闭时不进入“最近关闭”历史，持久化时被过滤。网页标签沿用这一机制，使用新的路径前缀。

侧边浏览器的完整界面（地址栏、后退前进刷新、复制链接、缩放弹层、书签按钮、系统浏览器按钮、网页池与起始页、页内链接路由、缩放手势）目前全部写在 `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx` 一个组件里。编辑区需要除标签条以外的全部内容，因此要先把这部分抽成共享组件，再由侧边栏与编辑区分别使用。

Browser use 的目标注册由 `FreeWebTabView` 完成，并且只有当前可见的标签会登记，失活即注销。主进程 `src/main/services/browserUse/BrowserUseService.ts` 用 `surfaceOfPane` 按面板编号前缀区分工作面：以 `kb-browser-` 开头的属于文档工作台，其余属于自由组合。编辑区网页标签使用以该前缀开头的面板编号，就自动归入文档工作台工作面。

## 用户可见行为

### 打开与浏览

用户在编辑区点“新标签页”后，空白页现有的“新建笔记”“打开文件”下方增加“打开网页”。点击后，当前这个新标签页原位变成网页标签，显示书签起始页；在地址栏输入网址或搜索词即可加载。网页标签的图标使用网站 favicon，标题使用网页标题；网页尚未加载时显示通用网页图标和“空白网页”。

网页标签内的普通链接在当前标签跳转；需要新窗口打开的链接（`target=_blank`、`window.open`）在当前网页标签右侧新开一个网页标签并激活。

切换到其他文件标签时，最近使用的网页保持运行，切回时不重新加载。编辑区网页最多同时保留 3 个实体网页（当前或最近使用的 1 个，加 2 个温备），更早的网页卸载为只保存网址的状态，再次点开时重新加载。这与侧边浏览器的现有策略一致。

关闭应用或切换工作区时，网页标签按工作区保存，内容包括网址、标题、图标和缩放比例。重新进入工作区时恢复标签；只有用户当前停留的网页标签会立即加载，其余标签在点击时才加载。

### 标签操作

网页标签支持关闭、关闭其他、关闭右侧、关闭已保存、固定、拖动排序、Ctrl+Tab 最近标签切换。网页标签没有未保存状态，因此“关闭已保存标签”会把它们一并关闭。文件专属的右键菜单项（在文件树中定位、在资源管理器中显示、发送到右侧 AI 侧栏）对网页标签隐藏；网页标签的右键菜单增加“移到侧边栏”和“在系统浏览器中打开”。

侧边浏览器标签的右键菜单增加“移到编辑区”。两处“移动”的实际行为都是用同一网址在目标位置重新打开，然后关闭源标签；网页会重新加载，登录态因共享 Session 保留，页面内未提交的状态不保留。侧边栏槽位只剩最后一个标签时，“移到编辑区”把它重置为起始页，而不是关闭槽位。

## 外链路由规则

统一原则是：链接从哪里点击就回到哪里打开；用户显式选择去处时按用户选择；原来回退到系统浏览器的情况，在文档工作台中改为在编辑区新开网页标签。

| 来源 | 当前行为 | 新行为 |
| --- | --- | --- |
| 文档中的链接：Markdown 编辑器、文档属性区、Word 文档 | 优先在侧边浏览器槽位打开；侧边栏两个槽位都已占用且都不是浏览器时，交给系统浏览器 | 槽位规则不变；原来交给系统浏览器的情况改为在编辑区新开网页标签 |
| 侧边栏网页 AI 回复里的外链 | 有浏览器槽位或槽位未满时进侧边栏，否则交给系统浏览器 | 同上，满槽时改为编辑区网页标签 |
| 侧边浏览器网页内的链接 | 留在侧边栏 | 不变 |
| 编辑区网页标签内的链接 | 无 | 当前标签跳转或在右侧新开网页标签 |
| 模型供应商登录、MCP 授权等认证链接 | 系统浏览器 | 不变 |
| Google 登录类弹窗 | 主进程专用认证窗口逻辑 | 不变；编辑区网页同样挂在主窗口下，自动继承 |
| 自由组合模式中的所有链接 | 自由组合浏览器面板或系统浏览器 | 不变 |

文档中链接的默认去处保持侧边栏，是因为查资料时文档仍需留在主区；编辑区只承担侧边栏装不下时的兜底和用户显式选择的落点。

## Browser use 规则

### 自动打开浏览器的落点

Agent 调用浏览器工具时，如果当前工作面没有可用目标，主进程会发出 `browseruse:create-pane` 请求，文档工作台由 `src/renderer/src/pages/WorkbenchPage.tsx` 应答。当前实现在侧边栏双槽已满且没有浏览器槽位时，会把用户的一个槽位强行转成浏览器。新规则按以下顺序决定落点：

1. 侧边栏已有浏览器槽位：沿用现有逻辑复用该槽位，起始页原地导航，否则追加新标签。
2. 请求不带网址，且编辑区存在最近使用的网页标签：激活该网页标签，让它重新可见并登记。网址为空时直接回执面板编号；否则等待下一次登记拿到 wcId 后回执。
3. 其他情况：在编辑区新开一个网页标签并激活，历史来源记为 `agent`，回执规则同上。

不再转换用户的侧边栏槽位，因此 `ensureBrowserSlot` 的 `allowConvert` 选项和对应分支一并删除（该选项只有这一个调用方）。Agent 在文档工作台通常位于侧边栏，新开的浏览器落在主编辑区，正好形成“左侧对话、主区宽屏网页”的布局。

### 可见操作约束

现有约定要求 Agent 的浏览器操作必须发生在用户可见的页面上，用户可以随时接管。编辑区网页标签沿用 `FreeWebTabView` 的可见性登记：只有当前显示在编辑区的网页标签登记为 Browser use 目标；用户切到文件标签后，该网页注销，Agent 无法在后台操作它。Agent 下次需要浏览器时会再次触发创建请求，按上面第 2 条把最近使用的网页标签切回前台。

最近使用的网页标签在编辑区显示文件时仍保持挂载（见“编辑区宿主”一节），所以第 2 条的重新激活不会重新加载网页，只是恢复显示并重新登记。

### 多个可见目标的选择

编辑区网页标签和侧边浏览器可能同时可见，此时注册表中有两个目标。`resolveTarget` 当前的顺序是：显式 wcId、上次操作的目标、唯一存活目标，多于一个时报错并要求 Agent 指定 wcId。新增一条仅对文档工作台工作面生效的选择规则：多个存活目标且没有上次目标时，选择“用户最近关注时间”最新的目标；所有目标都没有关注记录时，保持原来的报错。

“用户最近关注时间”在主进程 `PaneEntry` 中记录为 `attentionAt`，两个时机会更新它：新条目首次登记时（标签因用户切换而变为可见），以及该网页的 `webContents` 触发 `focus` 事件时（用户点击进入网页）。`focus` 监听要按 `webContents` 去重，只挂载一次，做法参照同文件的 `ensureDownloadHook`，避免标签反复显示和隐藏时重复挂监听。自由组合工作面的选择逻辑不变。

### 无需修改的部分

坐标换算按网页元素自身的 CSS 宽度计算，遮罩、指针动画、接管和键盘拦截都按 wcId 路由，页内链接由主进程按网页类型 `browser` 转发给渲染层。这些机制与网页位于侧边栏还是编辑区无关，编辑区网页标签直接继承。

## 数据模型

### 标签路径

在 `workbenchStore.ts` 中新增网页标签前缀，与新标签页前缀并列：

```ts
export const WORKBENCH_WEB_TAB_PREFIX = '__web_tab__:'
export function isWebTabPath(path: string | null | undefined): boolean
export function webTabPathOf(tabId: string): string
export function webTabIdOf(path: string): string
/** 新标签页或网页标签：都不对应磁盘文件 */
export function isVirtualTabPath(path: string | null | undefined): boolean
```

网页标签在 `openTabs` 中仍是普通的 `WorkbenchTabItem`，`path` 为 `__web_tab__:<tabId>`，`isPreview` 恒为 `false`，可以固定。

### 运行状态

pane store 新增三个字段：

```ts
/** 编辑区网页标签快照，键为 tabId；仅 legacy pane 使用 */
editorWebTabs: Record<string, KbBrowserTabSnapshot>
/** 最近激活的网页标签；编辑区显示文件时仍保留，用于保持该网页挂载 */
editorWebActiveId: string | null
/** legacy pane 为 true；自由组合文件面板为 false，界面据此隐藏网页入口 */
supportsWebTabs: boolean
```

快照类型直接复用 `KbBrowserTabSnapshot`，字段语义与侧边浏览器完全一致。

### 持久化

网页标签随现有的工作区标签快照 `workbench_workspaceTabs` 保存，不新增配置键。`PersistedWorkspaceTabs` 增加可选字段：

```ts
interface PersistedEditorWebTab {
  url: string
  title: string
  favicon?: string
  zoomFactor?: number
}

interface PersistedWorkspaceTabs {
  tabs: WorkbenchTabItem[]
  activePath: string | null
  webTabs?: Record<string, PersistedEditorWebTab>
}
```

写入时只保存网址为 http 或 https 的网页标签；网址为空的网页标签与新标签页一样不保存。读取时 `sanitizePersistedTabs` 只保留在 `webTabs` 中有合法记录的网页标签路径，并校验各字段类型。旧版本数据没有 `webTabs` 字段，按没有网页标签处理，不需要迁移。

标题、图标、网址这类元数据回流频繁，写盘使用约 400ms 的防抖，做法参照 `persistSidebarSlotsDebounced`；打开、关闭、排序等结构变化沿用现有的即时写入。

## 实施改动

### 1. 标签状态与持久化：`src/renderer/src/store/workbenchStore.ts`

新增动作：

- `openWebTab(url?, options?)`：仅 legacy pane 生效，非 legacy 返回 `null`。`options` 包含 `after`（插入到哪个标签之后，默认插到当前活动标签之后）、`replacePath`（原位替换一个新标签页）和 `source`（历史来源，默认 `user`）。实现时先写入快照和标签项，再调用 `activateTab` 激活，返回新标签路径。网址非空时调用 `markBrowserNavigation(EDITOR_BROWSER_PANE_KEY, tabId, source)`。
- `updateEditorWebTab(tabId, mutate)`：对单个快照做纯函数更新，没有变化时不写状态；有变化时触发防抖持久化。
- `tryOpenInBrowserSlot(url)`：现有 `openExternalInBrowserSlot` 的原逻辑，只尝试侧边栏槽位。
- `openExternalInBrowserSlot(url)`：保留名称和签名，所有现有调用点不用改。实现改为先调用 `tryOpenInBrowserSlot`，失败时执行 `void get().openWebTab(href)` 并返回 `true`；非 legacy pane 与非 http(s) 网址仍返回 `false`。

修改现有动作：

- `activateTab`：现有新标签页分支扩展为虚拟标签分支（判定从 `isNewTabPath` 改为 `isVirtualTabPath`），保存当前文档、清空活动文件状态的逻辑不变；目标是网页标签时，在同一次 `set` 中写入 `editorWebActiveId`。
- `closeTab`：网页标签与新标签页一样跳过文档保存、标注同步和文档快照清理，不进入 `closedTabHistory`；同时删除 `editorWebTabs` 中的快照，被关闭的是 `editorWebActiveId` 时将其置空。
- `closeOtherTabs`、`closeRightTabs`：计算 `closedFiles` 时排除全部虚拟标签，并同步删除被关闭网页标签的快照。
- `setWorkspaceFolder`：切换前清空 `editorWebTabs` 和 `editorWebActiveId`；恢复时网页标签路径不经过文件树校验，而是检查快照中是否有记录，并据此重建 `editorWebTabs`；恢复出的活动路径是网页标签时调用 `activateTab`，不调用 `openFile`。启动恢复也走这个函数，不需要单独处理。
- `closeWorkspace` 以及其他把 `openTabs` 置空的位置：同时清空两个网页状态字段。
- `persistWorkspaceTabs`：包装函数从当前 pane store 读取 `editorWebTabs`，传给 `persistWorkspaceTabsImpl` 写入 `webTabs`。

现有 `isNewTabPath` 调用点要逐个归类。语义是“不对应磁盘文件”的，改为 `isVirtualTabPath`；语义是“空白新标签页的替换行为”的，保持不变：

| 位置 | 处理 |
| --- | --- |
| `persistWorkspaceTabsImpl` 的过滤 | 保持 `isNewTabPath`，网页标签需要保存 |
| `syncTabsOnOpen` 中替换新标签页的逻辑 | 保持 `isNewTabPath`，打开文件不替换网页标签 |
| `reconcileActiveFileWithTree` 中保留标签的判断 | 改为 `isVirtualTabPath`，否则网页标签会因不在文件树中被删除 |
| 关闭工作区或切换工作区时的 `clearDocSnapshot` 跳过判断 | 改为 `isVirtualTabPath` |
| `activateTab`、`closeTab`、`closeOtherTabs`、`closeRightTabs` | 改为 `isVirtualTabPath`，见上文 |
| `FreeFilePaneContent.tsx` 中序列化标签的过滤 | 改为 `isVirtualTabPath`，作为防御；自由组合文件面板本不会产生网页标签 |

### 2. 共享标签快照操作：新增 `src/renderer/src/components/workbench/kbBrowserTabOps.ts`

把 `kbBrowserSlotStore.ts` 中 `webNavigateTab`、`webUpdateTabMeta`、`webSetTabZoom`、`webSetTabHibernation` 对单个快照的变换提取为纯函数，例如 `navigateSnapshot(tab, url)`、`applySnapshotMeta(tab, meta)`。这些规则包括：显式导航丢弃休眠快照；跨域名导航或重定向时重置缩放和图标；回到起始页时清空标题和图标。没有变化时返回原对象，方便调用方判断是否写状态。侧边栏适配器改为调用这些函数，行为不变；编辑区适配器复用同一套函数，两边规则不会分叉。

### 3. 编辑区适配器：新增 `src/renderer/src/components/workbench/workbenchWebTabStore.ts`

导出常量 `EDITOR_BROWSER_PANE_KEY = 'kb-browser-editor'`。这个前缀是与主进程 `surfaceOfPane` 约定好的，不能更改。导出 `createEditorBrowserBinding(): WebTabStoreBinding`：

- `reader.getPane()`：按 `openTabs` 中网页标签的顺序，从 `editorWebTabs` 取出快照组成 `tabs`；`activeTabId` 取 `editorWebActiveId ?? ''`。
- `webAddTab(url, source)`：调用 `openWebTab(url, { after: 当前网页标签路径, source })`。
- `webCloseTab(tabId)`：调用 `closeTab(webTabPathOf(tabId))`。
- `webActivateTab(tabId)`：调用 `activateTab(webTabPathOf(tabId))`。
- `webNavigateTab(tabId, url, source)`：先调用 `markBrowserNavigation`，再通过 `updateEditorWebTab` 应用 `navigateSnapshot`。
- `webUpdateTabMeta`、`webSetTabZoom`、`webSetTabHibernation`：通过 `updateEditorWebTab` 应用对应纯函数。

侧边栏适配器在激活和关闭时还会维护 `activeWebviewTimes` 打点与 Governor 强休标记。编辑区的激活和关闭主要从标签栏进入 store，而不是经过适配器，所以这部分运行时维护放在编辑区宿主组件里统一处理（见第 5 步）。

### 4. 共享浏览器界面：新增 `src/renderer/src/components/workbench/KbBrowserSurface.tsx`

把 `KbBrowserSlotContent.tsx` 中除 `FreeWebTabStrip` 以外的内容原样移入共享组件：标签与 wcId 的映射、页内链接订阅、导航状态缓存、图标与发声状态、地址栏、缩放手势与 Ctrl+滚轮缩放、缩放弹层、网页池和起始页。组件参数：

```ts
interface KbBrowserSurfaceProps {
  paneId: string
  binding: WebTabStoreBinding
  pane: FreeWebPaneState
  /** 宿主整体是否在屏；编辑区显示文件时为 false */
  surfaceVisible: boolean
  /** 侧边栏使用紧凑起始页 */
  compactStartPage: boolean
  /** 侧边栏注入标签条；编辑区不传 */
  renderTabStrip?: (ctx: {
    favicons: Record<string, string>
    audibleTabs: Record<string, boolean>
    getTabHandle: (tabId: string) => FreeWebTabViewHandle | undefined
    onTabFaviconError: (tabId: string) => void
  }) => React.ReactNode
}
```

每个 `FreeWebTabView` 的 `visible` 改为 `surfaceVisible && tab.id === pane.activeTabId`。`KbBrowserSlotContent` 改为构造自己的绑定和 pane，再渲染 `KbBrowserSurface`，传入 `surfaceVisible={true}`（侧边栏现有登记语义不变）、`compactStartPage={true}`，并通过 `renderTabStrip` 注入原来的 `FreeWebTabStrip`。这一步完成后，先单独回归侧边浏览器，确认行为与改造前一致，再继续后面的步骤。

### 5. 编辑区宿主：新增 `src/renderer/src/components/workbench/WorkbenchWebTabsHost.tsx`

宿主只在 legacy pane 中渲染，并且只有存在网页标签时才挂载 `KbBrowserSurface`，传入 `paneId={EDITOR_BROWSER_PANE_KEY}`、`surfaceVisible={isWebTabPath(activeTabPath)}`、`compactStartPage={false}`，不传标签条。宿主根节点为 `absolute inset-0`；当前活动标签不是网页标签时用 `display: none` 隐藏，但不卸载。侧边栏收起时也是这样保活网页，可以作为参照。

宿主负责两项运行时维护。第一，`editorWebActiveId` 变化时，在 `activeWebviewTimes` 中为 `${EDITOR_BROWSER_PANE_KEY}::${tabId}` 打点，并调用 `consumeGovernorHibernatedTab`。第二，网页标签集合减少时，删除被移除标签的打点和 `dropGovernorHibernatedMark` 标记。

`src/renderer/src/pages/WorkbenchPage.tsx` 的中栏容器增加 `relative`，在 `WorkbenchEditor` 旁边渲染 `WorkbenchWebTabsHost`。`src/renderer/src/components/workbench/WorkbenchEditor.tsx` 在活动标签为网页标签时直接返回 `null`，避免空态“未打开任何文档”闪现在网页下方。

### 6. 标签栏与新标签页入口

`src/renderer/src/components/workbench/WorkbenchTabBar.tsx` 增加一个本地辅助函数，统一给出标签的名称和图标：网页标签的名称依次取网页标题、域名、“空白网页”，图标复用侧边浏览器标签条的 favicon 渲染（把 `FreeWebTabStrip.tsx` 中的 `renderTabFaviconContent` 导出），悬停提示显示网址。标签胶囊、溢出列表的搜索与显示、Ctrl+Tab 最近标签弹窗都使用这个函数。同名文件消歧统计跳过全部虚拟标签。双击转常驻只对文件标签生效。

右键菜单中，文件专属菜单项的显示条件从 `!isNewTabPath` 改为 `!isVirtualTabPath`。网页标签另起一组菜单项：“移到侧边栏”在“已有浏览器槽位或槽位未满”时可用，执行 `tryOpenInBrowserSlot(url)` 成功后关闭当前网页标签；“在系统浏览器中打开”调用 `window.api.openExternal`。两项都在网址为空时禁用。

`WorkbenchEditor.tsx` 的新标签页空态在 `supportsWebTabs` 为 true 时增加“打开网页”按钮，图标使用 `public`（与侧边栏浏览器类型一致），执行 `openWebTab('', { replacePath: activeTabPath })`。自由组合文件面板的新标签页不显示这个按钮。

### 7. 侧边栏“移到编辑区”

`FreeWebTabStrip.tsx` 增加可选参数 `onMoveToEditor?: (tab: FreeWebTab) => void`；传入时在右键菜单“在系统浏览器中打开”下方显示“移到编辑区”，网址为空时禁用。只有 `KbBrowserSlotContent` 传入这个参数，自由组合面板的菜单不变。处理逻辑是：调用 `openWebTab(tab.url)`；如果槽位还有多个标签，关闭源标签；如果只剩这一个，把它导航回起始页。

### 8. 外链路由：`src/renderer/src/App.tsx`

计算应用内浏览器名册的函数在 `productMode === 'workbench'` 时始终返回 `['workbench:browser-slot']`，因为编辑区标签任何时候都可以兜底。名册键名保持不变，以免牵动主进程；随之删除只为名册而订阅 `sidebarSlots` 的 `useWorkbenchStore.subscribe`，并更新注释。接收外链的 `onWebviewOpenBrowserPane` 处理函数不用改，它调用的 `openExternalInBrowserSlot` 已经内置编辑区兜底。

`linkInteractions.tsx`、`FrontmatterPanel.tsx`、`GenOfficeEditorShell.tsx` 也都通过 `openExternalInBrowserSlot` 打开链接，不需要改动。自由组合文件面板调用它时仍返回 `false`，继续回退系统浏览器。

### 9. Browser use

`WorkbenchPage.tsx` 中 `onBrowserUseCreatePane` 的处理按“自动打开浏览器的落点”一节的三条规则重写。复用侧边槽位的路径保持现有代码；编辑区路径在网址非空时使用 `waitForNextBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY, 6000)` 等待登记。之所以必须等“下一次”登记，是因为激活已有标签时，登记发生在它从隐藏变为可见的那一刻。

`workbenchStore.ts` 中删除 `ensureBrowserSlot` 的 `allowConvert` 选项、转换分支及其类型注释。

`BrowserUseService.ts` 中 `PaneEntry` 增加 `attentionAt: number`，在 `registerPane` 新建条目时写入当前时间，并按 `webContents` 去重挂载 `focus` 监听来更新它；`resolveTarget` 在文档工作台工作面、存在多个存活目标、没有可用的上次目标时，选择 `attentionAt` 最新的目标。`surfaceOfPane` 的注释补充编辑区面板编号 `kb-browser-editor`。

### 10. 文档同步

在 `docs/agent/browser-use-impl-contract.md` 的“行为变更补记”中增加一条：说明文档工作台自动打开浏览器的新落点顺序、不再转换用户槽位、编辑区面板编号，以及多个可见目标时的选择规则。原补记第 1 条写的是“双槽已满时明确报错”，与当前代码中的槽位转换并不一致；新补记以本方案落地后的行为为准，并替换掉这条过时描述。

## 开发顺序

按依赖关系分五步提交和验证，每一步完成后都要通过类型检查：

1. 第 1、2、3 步：标签状态、持久化、共享快照操作和编辑区适配器。可以先在开发态通过 `window.__workbenchStore` 调用 `openWebTab` 验证标签状态。
2. 第 4 步：抽取共享浏览器界面，并单独回归侧边浏览器的全部功能。
3. 第 5、6、7 步：编辑区宿主、标签栏、新标签页入口和侧边栏移动。
4. 第 8 步：外链路由。
5. 第 9、10 步：Browser use 与契约文档。

本方案不新增或修改 IPC 通道，也不新增依赖。

## 不在本次范围

- 编辑区网页标签内部的第二层标签条。
- 编辑区内的文档与网页左右分屏；需要并排时使用侧边栏。
- 焦点在网页内部时的 Ctrl+W、Ctrl+F 等快捷键路由与页内查找；与侧边浏览器的现状一致。
- 用 Ctrl+Shift+T 重新打开已关闭的网页标签。
- 编辑区标签胶囊上的发声喇叭图标。
- 在侧边栏与编辑区之间拖拽网页标签，以及保留页面状态的实时迁移。
- 把文档工作台的网页纳入全局 Governor 配额；侧边浏览器目前也不受 Governor 管理，编辑区网页的内存上限由每个宿主最多 3 个实体网页保证。
- 把当前网页内容自动作为 Agent 或网页 AI 的“当前文档”上下文。

## 验收标准

自动检查：`pnpm run lint`、`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false`、`npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`、`pnpm run build` 全部通过。本功能不涉及现有 vitest 覆盖的范围。

以下行为在 `pnpm run dev` 中实际触发验证，可以通过远程调试端口 9223 用 CDP 检查页面状态，并通过 `window.__workbenchStore` 读取真实 store。开发完成后，由一个独立 worker 对照本文档逐条审查实现是否完整、有无偏离，再由另一个独立 worker 在开发环境完成实机验收并留存截图或日志证据；发现的问题返修后复核。

1. 新标签页点“打开网页”后原位变成网页标签并显示起始页；输入网址后加载完成，标签显示网站图标和标题。自由组合文件面板的新标签页没有该按钮。
2. 在网页中写入一个探针变量，切到文件标签再切回，探针仍在，说明网页没有重新加载。连续打开 4 个网页标签后，最早使用的网页卸载；再次点开时按保存的网址恢复。
3. 重启应用后网页标签按工作区恢复，标题、图标、缩放比例正确；当前不在前台的网页标签在点击前不创建网页实例。切换到另一个工作区后网页标签随之替换，切回后恢复。
4. 网页内普通链接在当前标签跳转；`target=_blank` 链接在当前网页标签右侧新开标签。
5. 侧边栏有可用槽位时，Markdown 文档中的链接仍进入侧边浏览器；侧边栏两个槽位都是非浏览器类型时，同样的链接进入编辑区新网页标签，不再打开系统浏览器。侧边栏网页 AI 回复中的外链遵循相同规则。认证类链接仍打开系统浏览器。
6. 侧边浏览器标签“移到编辑区”、编辑区网页标签“移到侧边栏”都在目标位置打开同一网址，并按规则关闭或重置源标签；条件不满足时菜单项禁用。
7. 侧边栏没有浏览器槽位时，Agent 调用 `browser_navigate` 会在编辑区新开网页标签并完成操作，侧边栏槽位类型不变。可以用开发态通道 `browserUseDebugCreatePane` 触发同一条路径。侧边栏已有浏览器槽位时仍复用槽位。
8. 侧边栏没有浏览器槽位、编辑区显示文件时，`browser_tabs` 看不到编辑区网页；此时 Agent 调用不带网址的浏览器工具，编辑区会切回最近的网页标签，且网页不重新加载。
9. 编辑区网页与侧边浏览器同时可见、用户点击编辑区网页后，Agent 不指定 wcId 调用浏览器工具，操作落在编辑区网页上。
10. 在宽屏编辑区网页上，Agent 点击坐标准确，遮罩、指针动画和用户接管正常。
11. 自由组合模式的浏览器面板、文件面板标签栏和外链行为与改造前一致。

## 实施时需要确认的风险

`webContents` 的 `focus` 事件在 webview 宿主下的触发情况需要在开发环境实测。如果它不能稳定反映用户点击，就退回到只用首次登记时间作为关注时间；这仍然能覆盖“用户刚切到哪个浏览器”的主要场景，并且不需要新增 IPC。

编辑区显示网页标签时 `activeFilePath` 为空，依赖当前文档的功能（目录、状态胶囊、侧栏 AI 的当前文档上下文）会像停在新标签页时一样处于空态。开发时需要在网页标签下检查这些入口，确认没有报错，也没有残留上一份文档的内容。

抽取 `KbBrowserSurface` 会改动侧边浏览器的组件结构。导航、缩放、书签、休眠唤醒、页内链接和 Browser use 登记都要在第 2 步单独回归，不要等到编辑区功能完成后再一起排查。
