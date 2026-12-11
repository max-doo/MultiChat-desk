> Created: 2026-12-09 16:19 (+08:00)

# 浏览器面板 Chrome 体验对齐开发方案

## 目标与范围

本方案让应用内浏览器在高频操作上和 Chrome 保持一致：用户凭 Chrome 的肌肉记忆按快捷键、在地址栏输入、右键点击、打开链接、下载文件、处理网站权限和全屏看视频时，结果应当与预期一致。范围只覆盖使用频率最高、收益最明确的能力，不追求浏览器功能全集。

应用内浏览器目前有三个宿主，它们共用同一个网页内核组件 `FreeWebTabView`：

| 宿主 | 界面组件 | 标签状态 |
| --- | --- | --- |
| 自由组合浏览器面板 | `FreeWebPaneContent` + `FreeWebTabStrip` | `freeWorkbenchStore` 的 `FreeWebPaneState` |
| 文档工作台侧边浏览器槽位 | `KbBrowserSurface` + `FreeWebTabStrip`（紧凑头部） | `kbBrowserPanelStore` 适配器 |
| 文档工作台编辑区网页标签 | `KbBrowserSurface`（无内层标签条） | `workbenchWebTabStore` 适配器，标签由 `WorkbenchTabBar` 管理 |

设计遵循三条原则。第一，行为按 Chrome，视觉按 `DESIGN.md`，界面上不为解释功能而增加文字。第二，能力尽量落在三者共享的层，包括 `FreeWebTabView`、共享地址栏、共享命令 hook 和主进程 `webviewManager`，一次实现，三个宿主同时生效。第三，AI 平台面板（`WebviewCard`）的行为不变，主进程新增的逻辑一律以 `getWebviewKind(wcId) === 'browser'` 为前提。

## 现状盘点

### 已具备的能力

浏览器基础设施已经比较完整。多标签管理配有 LRU 温备与休眠，切换标签不会频繁重载。地址栏支持输入网址或搜索词并自动补全协议，提供复制链接、后退、前进、刷新和在系统浏览器中打开。书签支持导入 Chrome/Edge 书签与 HTML 文件，带起始页快捷方式和星标收藏；历史记录有独立面板并支持保留期设置。页内查找 `Ctrl+F` 无论焦点在网页内还是宿主上都能触发。缩放与 Chrome 一致：`Ctrl+=/-/0`、`Ctrl+滚轮`、触控板捏合，缩放不为 100% 时地址栏会出现放大镜弹层。标签条支持中键关闭、溢出搜索和右键菜单（复制、刷新、复制链接、休眠、关闭其他、关闭右侧），发声标签会显示喇叭图标。`target=_blank` 和 `window.open` 打开的页面留在面板内以新标签呈现，PDF 可以在面板内直接渲染。网页右键菜单已经接入剪藏、标注、摘录、导图和侧边栏提问。

### 与 Chrome 的主要差距

| 场景 | 现状 | 用户感受到的差距 |
| --- | --- | --- |
| 快捷键 | 主进程 `before-input-event` 只把 `Ctrl+F`、`Esc` 和缩放键转发出网页；宿主侧只有自由面板处理 `Ctrl+W/F` 与缩放，侧边槽位没有焦点路由 | 焦点在网页里时，`Ctrl+T/W/L`、`Ctrl+Tab`、`Alt+←`、`F5`、`F12` 全部无效，这是最常被触发的落差 |
| 地址栏 | 只有纯输入框，没有任何联想 | 不能靠几个字母回到常去网站，书签和历史只能在面板里翻找 |
| 网页右键菜单 | 有选区、链接、图片和输入框相关项，但没有后退、前进、重新加载、在新标签页打开链接、搜索选中文字、检查 | 空白处右键几乎没有可用项，链接无法用右键在新标签打开 |
| 链接打开 | 注入脚本在页面主世界的捕获阶段拦截所有跨域链接点击，转成 store 导航；`Ctrl+点击` 只对跨域链接生效；新标签一律在末尾打开并立即激活 | 没有后台标签，新标签离来源标签很远；页面自身的链接点击处理被 `stopPropagation` 吞掉 |
| 链接预览 | 无 | 悬停时看不到链接要去哪里 |
| 加载状态 | 刷新按钮不会变成停止按钮；标签上没有加载指示，只有内容区顶部的悬浮转圈 | 加载慢的页面无法停止，后台标签是否加载完无从判断 |
| 标签操作 | 喇叭图标不可点击；没有重新打开已关闭标签；自由面板与侧边标签条不能拖动排序 | 关错标签找不回，吵闹的标签只能关掉 |
| 网站权限 | `persist:shared` 未设置 `setPermissionRequestHandler`，Electron 默认批准所有权限请求 | 任意网站可以静默调用摄像头、麦克风、定位和通知，既不安全也不符合 Chrome 的询问习惯 |
| 下载 | 走 Electron 默认保存对话框（文档工作台把默认目录指向工作区），下载开始后没有进度和入口 | 每次都弹对话框，下载完不知道文件在哪 |
| 全屏 | 未处理 `enter-html-full-screen` | 视频全屏的表现未经验证，需要预研确认 |

## 对既有建议清单的校准

此前有一份 P0/P1 建议清单。逐条核对代码后，结论如下：

| 建议 | 结论 | 说明 |
| --- | --- | --- |
| 补齐浏览器快捷键 | 采纳并扩充 | 增加 `F5/Ctrl+R`、强制刷新、`Ctrl+1…9`、鼠标侧键；按 Chrome 保留键的规则区分页面内拦截范围，详见 P0-1 |
| 地址栏模糊联想 | 采纳并扩充 | 联想来源除书签和历史外，加入本面板已打开的标签，并提供域名内联补全 |
| 补齐网页右键菜单 | 采纳 | 按 Chrome 的分组与顺序补齐，菜单动作复用快捷键命令通道 |
| 悬停 URL 预览、中键/Ctrl 后台新开、标签一键静音 | 采纳 | 后台新开标签依赖“链接走原生导航”这一根因修复，详见 P0-4 |
| 用隔离世界 preload 替换主世界注入通信 | 部分采纳 | 隔离世界的 `src/preload/guest.ts` 已经存在。真正影响浏览体验的是主世界的链接拦截，本方案对浏览器面板直接取消链接拦截，比更换通信通道更彻底。guest preload 只新增页面优先快捷键所需的按键通道，见 P0-1 |
| `setPermissionRequestHandler` 管理站点权限 | 采纳，列为 P1 首项 | 当前默认全部放行，存在安全问题 |
| 下载进度与下载列表 | 采纳 | 列为 P1 |
| HTML5 全屏联动 | 采纳 | 先预研现状再决定修法 |
| 按需无痕隔离标签页 | 不采纳 | 需要独立 partition，与全局共享登录态的设计相悖，在本产品中使用频率低 |
| Electron 42 升级到 45.6.1 | 已完成 | `package.json` 中 Electron 已是 `^45.6.1`，不再列入 |

## 优先级与分期

P0 是高频、低成本、直接决定“像不像 Chrome”的能力；P1 是基础能力与安全补齐。

| 编号 | 能力 | 优先级 | 分期 |
| --- | --- | --- | --- |
| P0-1 | 浏览器快捷键（页面内与宿主双通道） | P0 | 阶段一 |
| P0-2 | 地址栏联想（Omnibox） | P0 | 阶段三 |
| P0-3 | 网页右键菜单补齐 | P0 | 阶段二 |
| P0-4 | 链接原生导航、后台标签与插入位置 | P0 | 阶段二 |
| P0-5 | 悬停链接预览 | P0 | 阶段一 |
| P0-6 | 刷新/停止切换与标签加载指示 | P0 | 阶段一 |
| P0-7 | 标签静音与重新打开已关闭标签 | P0 | 阶段一 |
| P1-1 | 网站权限询问与站点权限管理 | P1 | 阶段四 |
| P1-2 | 下载管理 | P1 | 阶段四 |
| P1-3 | HTML5 全屏 | P1 | 阶段四 |
| P1-4 | 标签拖动排序 | P1 | 阶段四 |

阶段一先抽出共享地址栏组件 `BrowserAddressBar` 和共享命令 hook `useBrowserCommands`。`FreeWebPaneContent` 与 `KbBrowserSurface` 目前各自维护一份几乎相同的地址栏、缩放和链接路由代码，抽取之后，后续所有能力只需实现一次。

## P0 功能设计

### P0-1 浏览器快捷键

#### 用户可见行为

| 按键 | 动作 | 自由面板 / 侧边浏览器 | 编辑区网页标签 |
| --- | --- | --- | --- |
| `Ctrl+T` | 新建标签页 | 在标签条末尾新建起始页标签，激活后聚焦地址栏 | 在当前网页标签右侧新建网页标签（起始页），激活后聚焦地址栏 |
| `Ctrl+W` | 关闭当前标签 | 沿用现有语义，最后一个标签复位为起始页 | 关闭编辑区当前标签，沿用现有 `requestCloseTab` |
| `Ctrl+Shift+T` | 重新打开最近关闭的标签 | 本面板的关闭栈，见 P0-7 | 编辑区 `reopenLastClosedTab`，扩展支持网页标签 |
| `Ctrl+Tab` / `Ctrl+PgDn` | 下一个标签 | 按标签条顺序循环 | `Ctrl+Tab` 沿用编辑区现有的最近使用切换；`Ctrl+PgDn` 不处理 |
| `Ctrl+Shift+Tab` / `Ctrl+PgUp` | 上一个标签 | 按标签条顺序循环 | 同上 |
| `Ctrl+1…8` / `Ctrl+9` | 切到第 n 个 / 最后一个标签 | 支持 | 不处理，编辑区没有这一语义 |
| `Ctrl+L` / `Alt+D` / `F6` | 聚焦地址栏并全选 | 支持 | 支持 |
| `Alt+←` / `Alt+→`、鼠标侧键 | 后退 / 前进 | 支持 | 支持 |
| `F5` / `Ctrl+R` | 刷新 | 支持 | 支持 |
| `Ctrl+F5` / `Shift+F5` / `Ctrl+Shift+R` | 强制刷新（忽略缓存） | 支持 | 支持 |
| `F12` / `Ctrl+Shift+I` | 打开或关闭开发者工具 | 支持 | 支持 |
| `Ctrl+D` | 收藏当前页（打开书签弹层） | 支持（页面优先） | 支持（页面优先） |

`Ctrl+F` 与 `Ctrl+=/-/0` 保持现状。焦点在网页内和焦点在地址栏、标签条上时，上述按键的效果一致；唯一的区别是“页面优先”按键在网页内会先交给网页处理（见下节）。AI 平台面板中按这些键不会产生任何新行为。Agent 控制网页期间，现有的键盘封锁优先于这里的所有快捷键。

编辑区网页标签的 `Ctrl+Tab` 沿用编辑区的最近使用切换。网页标签只是编辑区标签的一种，同一条标签栏如果因焦点位置不同而切换两种排序，用户会无法预判按键结果；而最近使用切换正好覆盖“在正在写的文档和参考网页之间来回切”这一最常见的场景。

两处实现期明确的取舍：`Ctrl+Shift+PgUp/PgDn` 在 Chrome 中是移动标签，本方案不覆盖移动标签能力，该组合退化为与无 `Shift` 相同的切换行为（未定义组合键的合理兜底）；编辑区网页标签不支持 `Ctrl+PgUp/PgDn` 切换（命令层用 `via` 字段区分来源键，编辑区对 PgUp/PgDn 来源不处理），因为编辑区有语义更强的最近使用切换可用。

#### 页面内拦截范围

Chrome 把按键分成两类。`Ctrl+T/W/Shift+T`、`Ctrl+Tab`、`Ctrl+PgUp/PgDn`、`Ctrl+1…9` 是浏览器保留键，网页拿不到；其余按键先交给网页，网页没有 `preventDefault` 时浏览器才处理。

本方案完整复刻这套规则，分为两类按键：

| 类别 | 按键 | 页面内处理方式 |
| --- | --- | --- |
| 保留键 | `Ctrl+T`、`Ctrl+W`、`Ctrl+Shift+T`、`Ctrl+Tab`、`Ctrl+Shift+Tab`、`Ctrl+PgUp/PgDn`、`Ctrl+1…9`、`F12`、`Ctrl+Shift+I` | 主进程 `before-input-event` 直接拦截，网页收不到 |
| 页面优先键 | `Ctrl+L`、`Alt+D`、`F6`、`F5`、`Ctrl+R`、`Ctrl+F5`、`Shift+F5`、`Ctrl+Shift+R`、`Alt+←/→`、`Ctrl+D`、鼠标侧键 | 先交给网页；网页调用了 `preventDefault` 时浏览器不动作，否则执行浏览器命令 |

选择页面优先，是因为它同时满足两类用户：普通网页上这些按键的效果与 Chrome 完全相同；在 vscode.dev、Codespaces、在线文档编辑器等占用了 `Ctrl+L`、`Ctrl+R`、`Ctrl+D` 的网页里，网页自己的快捷键继续有效，不会因为嵌在应用里就失灵。如果在主进程直接拦截这些键，Web IDE 用户会遇到“在 Chrome 里能用、在这里不能用”的问题，这恰好违背了对齐 Chrome 的目标。

焦点位于跨域 iframe 内时（例如网页里嵌入的第三方编辑器），guest preload 只在主框架运行，页面优先键交给网页处理，不触发浏览器命令；保留键不受影响。这是唯一的已知差异，在这种场景下用户仍可通过地址栏按钮和标签条完成同样的操作。

#### 实现

按键匹配写成纯函数，放在 `src/shared/utils/browserShortcuts.ts`，主进程和渲染层共用：

```ts
export type BrowserCommand =
  | { type: 'new-tab' } | { type: 'close-tab' } | { type: 'reopen-closed-tab' }
  | { type: 'next-tab' } | { type: 'prev-tab' } | { type: 'select-tab'; index: number | 'last' }
  | { type: 'focus-address' } | { type: 'back' } | { type: 'forward' }
  | { type: 'reload'; ignoreCache: boolean } | { type: 'toggle-devtools' } | { type: 'bookmark' }

export interface ShortcutInput {
  key: string; code: string; control: boolean; meta: boolean; alt: boolean; shift: boolean
}

/** scope='page' 只匹配允许在页面内拦截的按键，'host' 匹配全部 */
export function matchBrowserShortcut(input: ShortcutInput, scope: 'page' | 'host'): BrowserCommand | null
```

`matchBrowserShortcut` 的 `scope` 取值改为 `'reserved' | 'page-first' | 'host'`：`reserved` 只匹配保留键，`page-first` 只匹配页面优先键，`host` 匹配全部（宿主焦点下没有网页参与，所有按键直接执行）。

保留键通道：在 `registerWebviewHandlers` 的 `before-input-event` 中，Agent 键盘封锁判定之后、查找键处理之前，对浏览器型 webview 调用 `matchBrowserShortcut(input, 'reserved')`；命中后 `preventDefault`，再向宿主窗口发送 `webview:browser-command`，载荷为 `{ wcId, command }`。

页面优先通道：`src/preload/guest.ts` 在隔离世界里给 `window` 注册捕获阶段的 `keydown` 和 `mouseup` 监听。preload 先于页面脚本执行，所以这两个监听排在所有页面监听之前，页面调用 `stopPropagation` 也不会影响它们。监听函数先过滤 `isComposing`，对刷新类按键再过滤 `repeat`；然后用 `matchBrowserShortcut(…, 'page-first')` 匹配，鼠标 3/4 键直接映射为后退和前进。命中后通过 `setTimeout(0)` 等事件派发结束，若 `event.defaultPrevented` 仍为 `false`，就调用 `ipcRenderer.send('guest:browser-command', command)`。主进程在 `src/main/ipc/browser.ts` 中接收，校验 `event.sender` 是浏览器型 webview、命令在白名单内，再转成 `webview:browser-command` 发给宿主窗口。AI 平台面板的 guest 同样会发出这条消息，主进程按类型丢弃即可。整个通道不使用 `contextBridge`，不向网页暴露任何 API，符合 `guest.ts` 的最小权限约定。主窗口的 `app-command` 不再需要。

宿主通道：自由组合沿用 `FreeWorkbenchPage` 现有的捕获阶段监听与 `activeFocusedPaneId` 路由，把原来零散的 `free-web-zoom`、`free-web-close-tab`、`free-web-open-find` 收敛为一个 `free-web-command` 事件。文档工作台的两个宿主由 `KbBrowserSurface` 根节点的 `onKeyDown` 处理，只在焦点位于该浏览器界面内部时生效，不会抢编辑器的快捷键。

命令执行：新增 `useBrowserCommands` hook，供 `FreeWebPaneContent` 和 `KbBrowserSurface` 共用。它订阅 `webview:browser-command`，按现有的 `wcIdToTabRef` 判断命令是否属于本面板，再调用标签句柄或绑定动作。标签类命令（新建、关闭、重开、切换）由宿主注入实现：自由面板和侧边槽位走 `WebTabStoreBinding`；编辑区网页标签委托编辑区已有的动作，与 `WorkbenchTabBar` 的快捷键共用同一实现。编辑区从网页内转发来的 `Ctrl+Tab` 要先把焦点移回宿主文档，否则最近使用切换弹窗收不到松开 `Ctrl` 的事件。

需要扩充的接口如下。`FreeWebTabViewHandle` 增加 `stop()`、`reloadIgnoringCache()`、`toggleDevTools()`。`WebTabActions` 的 `webAddTab` 增加 `{ activate?: boolean; openerTabId?: string }` 选项，并新增 `webReopenClosedTab`、`webSetTabMuted`、`webMoveTab`（P1-4 使用）。`freeWorkbenchStore`、`kbBrowserPanelStore` 和编辑区适配器三处实现同步补齐。

### P0-2 地址栏联想（Omnibox）

#### 用户可见行为

用户开始输入后，地址栏下方弹出联想列表，宽度与输入框一致，最多 8 行。输入框为空时不弹出。

第一行固定是对当前输入的默认动作：输入像网址时为“打开该网址”，否则为“用当前搜索引擎搜索”，两者用地球和放大镜图标区分，行内只显示用户的输入。其余各行依次来自本面板已打开的标签、书签和历史记录，每行显示网站图标、标题和灰色的域名加路径。书签行在行首图标位用星形标识来源，行尾不再重复；已打开标签行右侧有一个只带图标的“切换到此标签页”按钮，选中该行按 `Enter` 时切换到那个标签，而不是在当前标签重新打开。

内联补全：用户在输入框末尾逐字输入时，如果排名第一的历史或书签候选的域名（去掉 `www.`）以当前输入开头，就把剩余部分补进输入框并保持选中状态。例如输入 `git` 时显示 `git` 加选中的 `hub.com`，按 `Enter` 直接打开。`Backspace` 删除补全部分；粘贴、输入法组合输入、输入中含空格时不做补全。本期只补全到域名一级。

| 操作 | 效果 |
| --- | --- |
| `↑` / `↓` | 移动选中项，输入框同步预览该项的网址 |
| `Enter` | 打开选中项，默认是第一行 |
| `Alt+Enter` | 在新的前台标签打开选中项 |
| `Shift+Delete` | 选中项是历史记录时，删除这条记录，该行随即消失 |
| `Esc` | 第一次恢复用户输入的原文并收起列表；第二次恢复当前页面地址并失焦 |
| 鼠标点击 / 中键 | 点击在当前标签打开；中键在后台新标签打开 |

按 `Enter` 时如果输入法正处于组合状态（`isComposing`），不执行打开。点击网页区域会让输入框失焦，列表随之收起，不需要全屏遮罩。行元素在 `onMouseDown` 中调用 `preventDefault`，避免点击前输入框先失焦。起始页的搜索框复用同一个联想列表组件。

#### 数据与排序

历史记录新增主进程接口 `browser-history:suggest`，参数为 `{ query, limit }`，由 `BrowserHistoryService.suggest` 完成筛选和初排，最多返回 12 条，并附带网站图标。现有的 `list` 接口是按时间排序的子串分页查询，无法优先返回域名前缀匹配，所以不复用。书签直接从渲染层的 `browserBookmarksStore` 展开筛选，已打开标签从 `binding.reader` 读取。

合并排序写成纯函数 `rankOmniboxSuggestions`。打分规则：域名前缀匹配 100，标题单词前缀匹配 60，网址子串匹配 40，标题子串匹配 30；书签加 25，已打开标签加 15；最近访问加分，1 天内加 20，7 天内加 10。按规范化网址去重（去掉末尾斜杠和 hash）。输入防抖 50ms，用请求序号丢弃过期的响应。

### P0-3 网页右键菜单

以下菜单只在浏览器型 webview 中生效，按右键位置上下文组装，分组顺序参照 Chrome：

| 右键位置 | 菜单项（竖线表示分隔线） |
| --- | --- |
| 页面空白处 | 后退、前进、重新加载 │ 发送到 AI/Agent、保存网页为笔记 │ 检查 |
| 链接 | 在新标签页中打开链接、在系统浏览器中打开链接、复制链接地址 │ 检查 |
| 图片 | 在新标签页中打开图片、复制图片、复制图片地址、图片另存为 │ 检查 |
| 选中文字 | 复制、使用{当前搜索引擎}搜索“{选中文字，超过 12 字截断}” │ 标注、摘录为文档、加入当前导图、在侧边栏中提问 │ 检查 |
| 输入框 | 剪切、复制、粘贴、全选 │ 检查 |

右键位置同时是链接和图片时，按链接组、图片组、选区组的顺序合并。后退和前进按 `wc.navigationHistory.canGoBack()` / `canGoForward()` 设置禁用态。“在新标签页中打开图片”只对 http(s) 图片显示。

动作执行分三类：

- **导航类**：后退、前进、重新加载由主进程发送 `webview:browser-command`，与快捷键共用同一条执行链。这样历史记录的“用户导航”标记（`markBrowserNavigation`）与地址栏按钮的行为保持一致。
- **开标签类**：“在新标签页中打开链接”和“在新标签页中打开图片”由主进程发送 `webview:open-link-internal`，载荷为 `{ newTab: true, background: true }`，与 Chrome 一样在后台打开。搜索选中文字需要读取渲染层的搜索引擎设置，因此由 `CustomContextMenu` 改写菜单文案并拼出搜索网址，再调用 `executeWebviewContextMenuAction(wcId, 'open_url_new_tab', { url })`。主进程校验协议为 http(s) 后以前台新标签打开。
- **主进程直接执行**：“检查”调用 `wc.inspectElement(params.x, params.y)`，“复制图片地址”写入剪贴板，“在系统浏览器中打开链接”复用现有的系统浏览器打开函数。

AI 平台面板的右键菜单保持不变。

### P0-4 链接原生导航、后台标签与插入位置

#### 根因

`getWebviewClickInterceptorScript` 会注入所有 webview 的页面主世界。它在 `window` 捕获阶段拦截跨域链接点击，执行 `preventDefault` 和 `stopPropagation`，再经 `console.log('__OPEN_LINK__:…')` 通知主进程，最后由渲染层写 store 完成导航。这套机制是为 AI 平台面板“外链转出”设计的，对浏览器面板却有三个副作用：页面自己的链接点击处理被吞掉；`Ctrl+点击` 只对跨域链接生效；新标签无法区分前台和后台。浏览器面板本来就希望链接留在面板内，Chromium 的原生导航已经满足这一点，不需要拦截。

#### 修改

注入脚本增加模式参数。浏览器型 webview 使用 `browser` 模式，只保留 `Ctrl+滚轮` 缩放捕获，不安装链接拦截。`tryInject` 在注入时读取 `getWebviewKind`。为防止渲染层还没登记类型就先以 `ai` 模式注入，`registerWebviewKind(wcId, 'browser')` 时如果当前文档已经注入过，主进程再执行一行脚本设置关闭标记，点击处理函数读到标记后直接放行。实际上，`FreeWebTabView` 会先在 `about:blank` 的 `dom-ready` 时登记类型，再加载真实网址，所以这个竞态几乎不会发生。

链接改走原生导航后，普通点击由 Chromium 在当前标签导航，`did-navigate` 回流 store 的现有逻辑不变。预研项 1 的实测结论：webview guest 没有浏览器外壳的「Ctrl/中键点击 → window-open」逻辑，`setWindowOpenHandler` 拿不到这些点击的 `disposition`，因此修饰键点击改由统一注入脚本在页面侧拦截（冒泡末段判定，页面 `preventDefault` 过的事件完全放行）：`Ctrl+点击` 与中键点击后台打开，`Ctrl+Shift+点击` 前台打开；`target=_blank` 与 `window.open` 仍然走 `setWindowOpenHandler` 的 `disposition` 通道前台打开。两条通道汇入同一个 `webview:open-link-internal` 渲染层路由事件，由此得到与 Chrome 一致的结果。Google 登录链接原本就不经过拦截脚本，`will-navigate` 中的风控回退逻辑不受影响。

#### 新标签的插入位置与关闭回退

从页面打开的新标签插入在来源标签右侧，并排在同一来源已打开的连续子标签之后。用 `Ctrl+T` 或加号新建的标签放到末尾。为此 `FreeWebTab` 增加运行时字段 `openerTabId`，该字段不持久化。关闭一个由来源标签打开、且当前处于激活状态的标签时，如果来源标签还在，就回到来源标签；否则沿用现有的“优先激活右侧邻居”规则。

### P0-5 悬停链接预览

`FreeWebTabView` 监听 webview 的 `update-target-url` 事件。网址非空时，在网页左下角显示一个单行胶囊，内容是解码后的网址；网址变空后延迟 120ms 隐藏，避免在相邻链接间移动时闪烁。胶囊最大宽度为 `min(60%, 520px)`，超出部分截断，不响应鼠标事件。样式使用 `text-caption text-text-secondary`、白色 95% 不透明底、细描边，右上角圆角，左下角贴边。标签不可见、休眠或加载出错时不显示。胶囊里只显示网址，不加其他文字。

### P0-6 刷新/停止切换与标签加载指示

当前标签加载期间，地址栏的刷新按钮变成停止按钮（关闭图标），点击调用 `stop()`；加载结束后恢复为刷新按钮。

加载中、未休眠的标签，其网站图标位置显示 14px 的转圈指示。自由面板与侧边标签条的数据来自现有的各标签导航状态缓存 `navCacheRef`，像 `audibleTabs` 一样提升为 `loadingTabs`，只在状态变化时更新。编辑区网页标签在 pane store 中增加不持久化的 `editorWebLoading` 映射，由 `WorkbenchTabBar` 渲染同样的转圈指示。

有了标签指示和停止按钮之后，网页内容区顶部那个“已有内容后的悬浮加载胶囊”与它们表达的信息重复，予以移除。首次加载时的整页遮罩保持不变。

### P0-7 标签静音与重新打开已关闭标签

#### 静音

标签上的喇叭图标改为按钮，点击即切换静音，点击不会激活该标签。静音的标签始终显示灰色的 `volume_off` 图标，即使页面当前没有声音，用户也能看出静音状态；未静音且正在发声的标签显示现有的 `volume_up` 图标。标签右键菜单增加“将此标签页静音”和“取消此标签页静音”。

实现上，`FreeWebTab` 与 `KbBrowserTabSnapshot` 增加 `audioMuted?: boolean`，随标签快照保存。`FreeWebTabView` 在该值变化时以及每次 `dom-ready` 时调用 `setAudioMuted` 重新应用，做法与缩放的重放一致，因此 LRU 卸载和休眠重建后静音状态仍然有效。编辑区网页标签的图标规则与此相同；如果编辑区当前还没有显示发声图标，本期一并补上。

#### 重新打开已关闭标签

自由面板和侧边槽位各自维护一个运行时关闭栈，不持久化，最多 20 条。每条记录网址、标题、网站图标、缩放、静音状态和原位置。关闭有网址的标签时入栈，最后一个标签被复位为起始页时同样入栈。`Ctrl+Shift+T` 或标签右键菜单的“重新打开关闭的标签页”会在原位置（超出范围时取边界）恢复该标签并激活。如果面板此时只剩一个起始页标签，就直接在这个标签里导航，不再另建标签。webview 无法恢复会话内的后退历史，恢复后的标签从该网址重新开始。

编辑区目前的 `closedTabHistory` 只记录文件路径，网页标签作为虚拟标签被排除在外。本期在关闭网页标签时也把路径压入 `closedTabHistory`，同时把快照存入 `closedWebTabSnapshots: Record<path, KbBrowserTabSnapshot>`，两者的生命周期与容量保持一致。`reopenLastClosedTab` 遇到网页标签路径时，用快照重建网页标签。

## P1 功能设计

### P1-1 网站权限

#### 策略

在 `persist:shared` 上设置 `setPermissionRequestHandler`。这个 Session 同时承载 AI 平台面板，按照会话约束必须评估全局影响，因此请求来源不是浏览器型 webview 时，显式返回允许，保持现有行为不变。主窗口自身的渲染进程不使用该 Session，不受影响。

| 权限 | 浏览器面板策略 |
| --- | --- |
| `media`（摄像头、麦克风） | 询问，按 `details.mediaTypes` 显示具体设备 |
| `geolocation` | 询问 |
| `notifications` | 询问 |
| `clipboard-read` | 询问 |
| `openExternal`（`mailto:`、`zoommtg:` 等外部协议） | 询问，显示将要打开的协议 |
| `fullscreen`、`pointerLock`、`clipboard-sanitized-write` | 直接允许 |
| `hid`、`serial`、`usb`、`midiSysex` 及其他 | 直接拒绝 |

#### 交互

浏览器面板收到需要询问的请求时，地址栏左下方弹出一个权限气泡，宽约 300px。气泡内容是网站域名加“请求使用麦克风”这样的一行说明，下方有“禁止”和“允许”两个按钮，“允许”为主按钮。同一标签的多个请求排队，逐个显示。气泡归属于发起请求的标签，切走时隐藏，切回时再次出现。标签关闭、页面跨源导航或 webview 销毁时，未处理的请求按拒绝处理。用户的选择按“源 + 权限”记住，本期不提供“仅这一次”。

当前网站存在已保存的权限决定时，地址栏输入框左侧显示一个站点设置图标。点击后弹出的面板列出该网站已决定的权限，每项都有允许/禁止开关，底部有“重置权限”。修改设置后，面板内出现“重新加载”按钮，方便用户立即生效。

#### 实现

主进程新增 `BrowserSitePermissionService`，数据保存在用户数据目录下的 `browser/site-permissions.json`，与书签、历史文件放在同一 `browser` 目录。IPC 归入 `src/main/ipc/browser.ts`：事件 `browser-permissions:request`（主进程发往渲染层，载荷为 `{ requestId, wcId, origin, permission, mediaTypes }`），以及 `browser-permissions:respond`、`browser-permissions:list-origin`、`browser-permissions:set`、`browser-permissions:reset-origin`。主进程广播请求事件，持有该 `wcId` 的浏览器界面认领请求，并按 `tabId` 暂存；LRU 温备标签的界面始终挂载，因此能够认领。主进程在 webview 主框架跨源提交导航或 `destroyed` 时，对未决请求执行 `callback(false)`。`setPermissionCheckHandler` 的返回值会影响 `navigator.permissions.query` 和 `Notification.permission` 的状态，具体映射规则在预研项 3 实测后确定。

### P1-2 下载管理

#### 用户可见行为

下载分为两种。网页直接触发的下载，包括附件响应、带 `download` 属性的链接、网页用 JavaScript 生成的 blob/data 导出，以及 PDF 查看器里的下载按钮，都不弹对话框，直接存入系统“下载”文件夹（`app.getPath('downloads')`），同名文件自动编号，与 Chrome 默认行为一致。用户明确选择“另存为”的操作，例如右键菜单的“图片另存为”，继续弹出保存对话框。网页通过 File System Access API（`showSaveFilePicker`）调起的系统文件选择器由 Chromium 自行处理，不属于下载流程，保持原样。

这样划分的理由如下。直接触发的下载如果每次都弹对话框，会打断浏览，而且和 Chrome 的肌肉记忆不符；“另存为”本身就表达了“我要选位置”的意图，弹对话框才符合预期。文档工作台中也不把文件静默存进工作区，因为工作区是用户的笔记库和 Git 仓库，静默写入会混入无关文件，同一个下载在两种模式下落到不同位置也会让人找不到文件。需要把文件放进工作区时，用户可以从下载气泡里打开所在文件夹再移动。“下载”文件夹不存在时先创建；创建失败时，这一次下载回退为保存对话框。

本次运行出现第一个下载后，地址栏右侧的按钮组（位于剪藏按钮之后、系统浏览器按钮之前）出现下载按钮。有进行中的下载时，按钮外圈显示总体进度环；清空下载列表后按钮消失。

下载开始时，发起下载的那个浏览器界面自动展开下载气泡，5 秒后自动收起，鼠标悬停时不收起。自动展开时不挂遮罩，以免挡住网页操作。用户点击按钮手动展开时，挂全屏透明捕获层负责“点外部关闭”，这是 webview 区域点击不冒泡到宿主文档时的既有做法。

气泡列出本次运行最近的下载。每行显示文件类型图标、文件名（过长时中间截断）和一行状态：进行中显示“已下载 / 总大小”，完成后显示文件大小，失败显示“失败”，取消显示“已取消”。鼠标悬停在行上时出现图标按钮：完成的行有“在文件夹中显示”，进行中的行有“取消”，失败或已取消的行有“重试”。点击已完成的行会打开文件。气泡底部有“打开下载文件夹”和清除列表两个按钮。

#### 实现

主进程新增 `BrowserDownloadService`，监听 `persist:shared` 的 `will-download`，只处理来源为浏览器型 webview 的下载，在监听函数中同步调用 `setSavePath`。文件名清洗和同名编号复用 `workbenchDownloadService` 中现有的 `safeFileName`、`uniquePath`，把这两个函数导出共用。为与其他下载监听共存，遇到以下情况跳过：`item.getSavePath()` 已有值（例如图片另存为已经指定了路径）、`hasActiveNativeDownloadContext(wcId)` 为真、Agent 下载观察窗口处于激活状态（把 `BrowserUseService` 的 `isDownloadWatchActive` 改为公开方法）。`workbenchDownloadService` 增加判断，浏览器型来源直接跳过，只保留对 AI 侧 webview 的接管。

下载服务在内存中保存最近 100 条记录，不跨重启持久化。进度变化经节流（200ms）后通过 `browser-downloads:changed` 推送。IPC 为 `browser-downloads:list`、`open`、`show-in-folder`、`cancel`、`retry`、`clear`。重试使用 `session.downloadURL(url)`，不依赖原来的 webContents 是否存活。PDF 查看器里的下载按钮同样会触发 `will-download`，自然走这条流程。

### P1-3 HTML5 全屏

目标行为：网页请求全屏（典型场景是视频全屏按钮）时，网页内容铺满整个屏幕，应用窗口进入系统全屏，标签条、地址栏和工作台布局全部隐藏；按 `Esc` 或网页主动退出时，恢复窗口原来的状态和布局。

`<webview>` 的 HTML 全屏在 Electron 45 上的实际表现尚未验证，因此先做预研项 4：分别在自由面板、侧边槽位和编辑区三个宿主里，用视频网站的全屏按钮记录窗口状态与 webview 尺寸。如果视频只在面板范围内放大，就由 `FreeWebTabView` 监听 webview 的 `enter-html-full-screen` / `leave-html-full-screen` 事件，给内容容器切换 `fixed inset-0` 的最高层级样式，同时在 `body` 上标记全屏态，隐藏查找框、悬停预览和 Agent 遮罩。webview 不能通过 portal 移动 DOM 位置，否则会重新加载，所以这里只能改 CSS。承载 webview 的祖先节点不得常驻 `transform`、`will-change`、`backdrop-filter` 等会形成包含块的属性，这与知识库中的既有约束一致。

### P1-4 标签拖动排序

在自由面板和侧边标签条中，按住标签横向拖动即可排序，落点用 2px 主色竖线提示，复用现有 `editorDropHint` 的视觉样式；拖到标签条两端时自动横向滚动。拖动标签条空白处仍然是移动整个面板，标签所在的滚动区已经标记为 `data-no-pane-drag`，两种手势不会冲突。侧边槽位现有的“拖到编辑区标签栏即移入编辑区”行为保持不变。本期不支持把标签拖到另一个浏览器面板或拖出成新面板。拖动排序新增 MIME `WEB_TAB_REORDER_MIME`，载荷为 `{ paneId, tabId }`，store 侧新增 `webMoveTab(tabId, toIndex)`。

## 不纳入本期的能力

| 能力 | 原因 |
| --- | --- |
| 无痕或隔离标签页 | 需要独立 partition，与全局共享登录态的产品设计相悖，使用频率低 |
| 扩展程序、多用户资料、同步 | 超出“应用内浏览器”的定位，成本高 |
| 密码保存与自动填充、翻译、阅读模式 | Electron 没有现成实现，需要自建，收益与成本不成比例 |
| 标签分组、跨面板拖动标签、拖出成新面板 | 频率较低，可在拖动排序稳定后再评估 |
| 打印、网页另存为、投屏 | 在本产品的使用场景中频率低 |
| 主世界注入通道全面迁移到 guest preload | 不直接改善用户体验；guest preload 只承担页面优先快捷键通道 |
| Electron 内核升级 | 已在 `^45.6.1` |

## 改动落点汇总

| 层 | 文件 | 改动 |
| --- | --- | --- |
| shared | `src/shared/utils/browserShortcuts.ts`（新增） | 命令类型与按键匹配纯函数 |
| shared | `src/shared/types/freeWorkbench.ts`、`browserHistory.ts` | `FreeWebTab` 增加 `audioMuted`、`openerTabId`；新增联想接口类型 |
| shared | `src/shared/types/browserDownloads.ts`、`browserPermissions.ts`（新增） | 下载与权限的 IPC 契约 |
| main | `src/main/webviewManager.ts` | 快捷键转发、右键菜单扩充、注入脚本模式、`disposition` 透传、类型登记后关闭链接拦截 |
| main | `src/main/services/BrowserHistoryService.ts` | 新增 `suggest` |
| main | `src/main/services/BrowserDownloadService.ts`、`BrowserSitePermissionService.ts`（新增） | 下载接管与站点权限 |
| main | `src/main/services/workbenchDownloadService.ts`、`browserUse/BrowserUseService.ts` | 跳过浏览器型来源；公开下载观察窗口判定 |
| main | `src/main/ipc/browser.ts`、`src/main/ipcHandlers.ts` | 新通道注册与服务接线 |
| preload | `src/preload/index.ts`、`src/preload/guest.ts` | 新事件与调用，`index.d.ts` 与 `env.d.ts` 从 `API` 类型派生，不另写重复接口；guest 增加页面优先按键与鼠标侧键通道 |
| renderer | `free/web/BrowserAddressBar.tsx`、`OmniboxDropdown.tsx`、`useBrowserCommands.ts`（新增） | 共享地址栏、联想列表、命令执行 |
| renderer | `free/web/BrowserDownloadsButton.tsx`、`BrowserPermissionPrompt.tsx`、`BrowserSiteInfoPopover.tsx`（新增） | 下载与权限界面 |
| renderer | `FreeWebPaneContent.tsx`、`workbench/KbBrowserSurface.tsx` | 改用共享地址栏与命令 hook，删除重复代码 |
| renderer | `FreeWebTabView.tsx` | 悬停预览、全屏、静音重放，句柄增加停止、强制刷新、开发者工具 |
| renderer | `FreeWebTabStrip.tsx` | 加载指示、静音按钮、拖动排序、菜单新增项 |
| renderer | `FreeWorkbenchPage.tsx`、`CustomContextMenu.tsx` | 宿主快捷键收敛为单一事件；搜索选中文字 |
| renderer | `freeWorkbenchStore.ts`、`kbBrowserPanelStore.ts`、`workbenchWebTabStore.ts`、`workbenchStore.ts`、`WorkbenchTabBar.tsx` | 新绑定动作、关闭栈、编辑区网页标签的重开、加载与静音显示 |

## 风险与预研项

以下各项在对应阶段开工前，先用 `scratch/` 下的一次性探针在 `pnpm run dev` 中实测确认：

1. **新窗口的 `disposition`**：确认 Electron 45 中 webview guest 的 `Ctrl+点击`、中键点击、`Ctrl+Shift+点击` 能以 `background-tab` / `foreground-tab` 到达 `setWindowOpenHandler`。如果拿不到，后台标签退化为前台打开，其余改动照常进行。
2. **页面优先通道**：确认沙箱化的 webview guest preload 可以使用 `ipcRenderer.send`，主进程能通过 `event.sender` 拿到对应的 guest webContents；确认 preload 的 `window` 捕获监听排在页面监听之前，`setTimeout(0)` 时 `defaultPrevented` 能反映页面的处理结果；确认 Chromium 不会自行响应鼠标侧键，避免一次点击后退两步。分别用 vscode.dev（`Ctrl+L`、`Ctrl+R` 被页面占用）和普通网页验证两种分支。
3. **权限检查处理器**：确认 `setPermissionCheckHandler` 对未决权限返回 `false` 时，`Notification.permission` 是否显示为 `denied` 从而让网站不再发起请求，以及 `getUserMedia` 是否仍然走请求处理器。根据结果确定未决状态下检查处理器的返回值。
4. **HTML 全屏现状**：在三个宿主中记录窗口状态与 webview 尺寸，再决定是否需要 CSS 方案。
5. **`will-download` 监听顺序**：多个监听器按注册顺序同步执行，需要验证图片另存为、生图批量下载、Agent 下载拦截与新下载服务同时存在时互不覆盖。
6. **全局 Session 影响**：权限处理器挂在 `persist:shared` 上，需要回归验证 AI 平台面板的语音输入（麦克风）和剪贴板功能。

## 已定决策

1. **下载**：网页直接触发的下载不弹对话框，存入系统“下载”文件夹；“另存为”类操作保留对话框；文档工作台不静默写入工作区。详见 P1-2。
2. **`Ctrl+L`、`Ctrl+R`、`F5` 等非保留键**：采用 Chrome 的页面优先规则，网页未消费时才执行浏览器命令；保留键由主进程直接拦截。详见 P0-1。
3. **AI 平台面板的权限**：保持全部允许，不纳入权限询问。
4. **编辑区网页标签的 `Ctrl+Tab`**：沿用编辑区的最近使用切换。

## 验收清单

每个阶段完成后都执行 `pnpm run lint`、`pnpm run build`，以及 `tsconfig.node.json` 和 `tsconfig.web.json` 的定向类型检查，然后在 `pnpm run dev` 中通过 CDP 或手动方式完成以下验证。

**快捷键**

- 在自由面板、侧边槽位、编辑区网页标签三个宿主中，分别在“焦点位于网页内”和“焦点位于地址栏”两种状态下，逐一验证快捷键表中的每个按键。
- 在 AI 平台面板中按 `Ctrl+T/W/L`、`F5`，行为与改动前一致。
- 在 vscode.dev 中按 `Ctrl+L`、`Ctrl+R`，由网页处理，不触发聚焦地址栏或刷新；在普通网页中按同样的键，触发浏览器命令。
- 中文输入法组合输入期间按页面优先键，不触发浏览器命令；按住 `F5` 不会连续刷新。
- Agent 控制网页期间，所有按键仍被封锁，`Esc` 仍然用于接管。

**地址栏联想**

- 有 github.com 历史记录时，输入 `git` 出现内联补全，按 `Enter` 直接打开。
- `↑/↓`、`Alt+Enter`、`Shift+Delete`、两次 `Esc` 的行为与交互表一致。
- 中文输入法组合输入时按 `Enter` 不会触发打开。
- 选中已打开标签的联想行后，切换到该标签，而不是新建标签。

**右键菜单与链接**

- 五类右键位置的菜单项与顺序符合规格；后退、前进的禁用态正确。
- 通过右键“重新加载”后，历史记录行为与点击地址栏刷新按钮一致。
- 跨域和同域链接的 `Ctrl+点击`、中键点击都在后台打开，新标签紧邻来源标签；`target=_blank` 在前台打开。
- 关闭由来源标签打开的激活标签后，回到来源标签。
- 页面自身绑定的链接点击处理不再被吞掉。

**预览、加载与标签**

- 悬停链接时左下角显示网址，在相邻链接之间移动不闪烁。
- 加载中可以点击停止；后台标签显示加载转圈，加载完成后恢复网站图标。
- 静音状态在 LRU 卸载、休眠唤醒和重启后仍然有效。
- `Ctrl+Shift+T` 能恢复普通标签、复位前的最后一个标签，以及编辑区网页标签。

**P1**

- 网站请求麦克风时弹出权限气泡，选择会被记住，站点设置面板可以修改和重置；AI 平台面板的语音输入不受影响。
- 附件链接、`download` 属性链接、blob 导出和 PDF 下载按钮都不弹对话框，文件存入“下载”文件夹且同名自动编号；进度环、气泡、打开文件、在文件夹中显示、取消和重试都能正常工作；“图片另存为”仍弹对话框；生图批量下载与文档工作台中 AI 侧的下载行为不受影响。
- 视频全屏铺满屏幕，退出后窗口与布局恢复。
- 自由面板和侧边标签条可以拖动排序，拖动空白处仍然移动面板。
