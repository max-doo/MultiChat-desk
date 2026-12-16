> Created: 2026-12-16 21:31 (+08:00)

# 暗黑模式开发方案

视觉依据为 [深色模式原型](../prototypes/dark-mode-prototype.html)。本方案把原型中的配色、层级和设置入口落到现有 Electron + React + Tailwind 架构中，并明确应用外观、阅读画布、独立渲染器和外部网页的主题边界。

## 目标与范围

首版交付一套完整的应用级深浅外观：

- 设置中可选浅色、深色、跟随系统，选择立即生效并跨重启保存。
- 深色模式提供「晴蓝融粉」「流波微倾」「浅雾柔和」三套底部渐变，应用其余深色 token 共用一套中性锌灰体系。
- 主窗口、快捷窗口、划词窗口和诊断窗口保持同一应用外观；窗口底色、标题栏控制区和首帧显示不出现浅色闪烁。
- 应用壳层、弹窗、菜单、历史抽屉、工作台外框、Agent 区域和主要内嵌视图完成深浅适配。
- 工作台的 Markdown、PDF 和 PPTX 阅读画布保留自己的主题；新增「跟随应用外观」，与用户显式选择的纸白、羊皮纸、护眼绿和暗色独立。
- 内嵌 AI 网页通过 `nativeTheme` 获得正确的 `prefers-color-scheme`，支持该协议的站点会自行切换；应用不注入或改写第三方页面 DOM。

首版不包含：

- 不强制给 ChatGPT、Gemini 等网页换肤，也不为单个站点维护深色选择器。
- 应用外观层不用 CSS `filter`、`mix-blend-mode` 或批量改色反转图片、用户 HTML 成品、Drawio 图稿和 Office 文档。已有的 PDF 阅读反色等显式内容选项仍按自己的开关工作，不随应用深色自动开启。第三方页面或 vendored 渲染器可能响应 `prefers-color-scheme`、使用自己的主题偏好，或启用已经存在的页面反色能力；这些行为不由应用外观层接管。
- 不重写 vendored `genoffice` 引擎，不新增生产依赖，不新建独立测试框架。
- 不实现「独立关闭网页深色同步」开关。`nativeTheme` 是全局设置，无法可靠地按单个 webview 独立覆盖而不与应用现有 CDP 自动化冲突；保留一个名不副实的开关比不提供更差。站点自身保存的浅色偏好不属于本功能能控制的范围。
- 不把 DOCX 纳入阅读画布「跟随应用外观」。GenOffice 的编辑界面跟随应用外观，文档页由当前 UI 主题和 GenOffice 自己的 dark-page 偏好共同决定。

## 现状依据

| 现状 | 对本方案的影响 |
| --- | --- |
| `tailwind.config.js` 已配置 `darkMode: 'class'`，但应用从不给根节点添加 `.dark`。 | `dark:` 样式目前主要是工作台局部暗色画布在用，不能直接当作应用主题开关。 |
| 渲染层 TSX 中已有 167 个文件使用 `dark:`，共 2135 处；主/次文字和主色也已大量使用语义 token。 | 不需要逐个组件从零配色，但也不能只换根选择器：阅读岛内的 `dark:` 必须隔离并迁移到正向阅读作用域。 |
| `package.json` 声明 Tailwind `^3.3.6`，当前锁文件和安装版本为 `3.4.18`。`darkMode: ['variant', ...]` 是 3.4 能力，3.3.6 不会注册该变体。 | 不引入新包，只把现有依赖下限对齐到已经安装和锁定的 `^3.4.18`，并同步锁文件中的 specifier。不能一边保留 3.3.6 兼容承诺一边使用该配置。 |
| `src/main/index.ts` 固定 `nativeTheme.themeSource = 'light'`，主窗口和辅助窗口的 `backgroundColor` 写死为浅色。 | 需要主进程主题服务和多窗口同步，否则会闪白，系统跟随也不会生效。 |
| `glass-panel` / `glass-panel-heavy` 只有浅色定义，在 17 个文件中有 48 处使用。 | 补齐共享玻璃样式的深色定义即可覆盖大量常驻面板。 |
| `WorkbenchFileSurface` 根据阅读主题给编辑器局部容器添加 `.dark`；Markdown/BlockNote、CodeMirror、PDF、PPTX、Drawio 和部分 XLSX 视图各自用局部暗色状态。 | 必须拆开「应用外观」和「阅读画布」两个作用域。即使根节点换成 `data-app-theme`，应用深色仍会沿 DOM 后代命中阅读岛内的 `dark:`，所以还要给阅读岛正向作用域和排除规则。 |
| `genoffice-docs` 在没有显式 `data-theme` 时读取 `prefers-color-scheme`；页面主题由 UI 主题和自身 dark-page 偏好共同计算，深色 UI 且未设置偏好时默认使用深色页面，并映射文档颜色。 | GenOffice 宿主界面跟随应用外观，但 DOCX 页面不能同时宣称「不受应用主题影响」又依赖媒体查询。保留引擎真实规则，不把它包装成阅读画布 `auto`。 |
| `src/renderer/public/drawio/viewer.html` 的本地预览固定白色页面背景；远程编辑使用 `embed.diagrams.net` iframe。 | 本地预览可以通过消息或参数同步主题，远程编辑 iframe 不能由宿主 CSS 穿透；两者必须分开处理，且不能为换肤重载有未保存修改的编辑 iframe。 |
| 网页 AI、快速窗口和自由工作台均按多窗口、多实例使用。 | 主题状态必须由主进程统一持有并向所有窗口广播；不能只保存在某一个渲染页面的 store 中。 |

## 核心模型

### 互不替代的主题维度

| 维度 | 描述 | 作用范围 | 权威状态 |
| --- | --- | --- | --- |
| 应用外观 | 浅色、深色或跟随系统，解析出当前有效的 `light`/`dark` | 标题栏、导航、面板外框、文件树、标签页、设置、历史、弹窗、菜单、Agent 和自由工作台壳层 | 主进程 `AppThemeService` |
| 阅读画布 | 纸白、羊皮纸、护眼绿、暗色或跟随应用 | Markdown 正文、编辑器和关联弹层，PDF/PPTX 画布及其工具栏 | `workbenchStore` 的阅读主题偏好，加上当前解析结果 |
| 独立文档渲染器 | 自己有 UI 主题或页面主题的引擎 | GenOffice DOCX/XLSX、Drawio 本地预览与远程编辑 | 引擎自身偏好；宿主只控制可传入的参数和外层背景 |
| 用户内容 | 文档、图片、网页、图表自身的颜色 | 用户 HTML、图片、媒体、工作簿单元格样式、Office 内容和 Drawio 图稿 | 用户内容或第三方站点，不由应用外观覆盖 |

统一规则：

1. 应用根节点只使用 `data-app-theme="light|dark"`，不添加全局 `.dark`。
2. 应用壳层的 `dark:` 变体只响应 `data-app-theme="dark"`，并显式排除 `[data-reader-scope]` 及其后代。不能只写成 `[data-app-theme="dark"] *`，否则应用深色会命中浅色阅读岛里的 `dark:`。
3. 每个阅读岛和它的 portal 根节点始终带正向标记 `[data-reader-scope][data-reader-theme="light|dark"][data-reader-canvas="paper|sepia|green|dark"]`。即使选择纸白、羊皮纸或护眼绿，也明确写 `data-reader-theme="light"`，不能靠“没有深色标记”表示浅色。保留现有 `data-reader-canvas` 作为唯一的表面属性，不另造 `data-reader-surface` 双轨状态。
4. 阅读作用域内定义独立的 `--reader-*` 颜色、表面、边框、文字和 `color-scheme`，不继承应用壳层的 CSS 颜色变量。阅读组件只消费 `reader-*` 变量、`reader-dark:` 变体或显式主题参数。
5. 阅读岛内的工具栏、菜单和 portal 与当前阅读画布同主题；文件树、标签栏、侧栏等外层工作台 chrome 随应用外观。
6. 应用不用 CSS 滤镜或强制改色改变用户内容。GenOffice 等引擎按自己的媒体查询或偏好切换时，属于渲染器自身行为，不由应用外观伪造，也不纳入阅读画布解析。

### 应用主题偏好

新增共享类型，供主进程、preload、渲染层和备份白名单共用：

- `AppThemePreference = 'light' | 'dark' | 'system'`
- `ResolvedAppTheme = 'light' | 'dark'`
- `DarkGradientPalette = 'horizon-silk' | 'horizon-wave' | 'horizon-mist'`
- `AppThemeState = { preference, resolvedTheme, palette, revision }`

持久化键：

- `appearanceTheme`，默认 `light`。保留现有用户看到的浅色外观，首次升级不因操作系统处于深色而突然换肤。
- `appearanceDarkGradient`，默认 `horizon-silk`。

`system` 只持久化偏好，不持久化解析结果。有效主题始终根据 `nativeTheme.shouldUseDarkColors` 计算。系统外观变化时，只更新 `resolvedTheme` 并广播，不覆盖用户的 `system` 选择。

`revision` 由主进程在状态实际变化时递增，用于丢弃拉取与广播乱序到达的旧状态。它不是持久化数据，也不参与排序以外的业务判断。

### 阅读主题解析与跟随应用

`ReaderBackgroundTheme` 增加 `auto`：

```text
ReaderBackgroundTheme = 'auto' | 'light' | 'sepia' | 'green' | 'dark'
```

新增唯一的 `resolveReaderTheme(preference, resolvedAppTheme)`，返回完整解析结果：

| 偏好 | 应用浅色 | 应用深色 | 语义 |
| --- | --- | --- | --- |
| `auto` | `light` / `paper` | `dark` / `dark` | 跟随应用解析结果 |
| `light` | `light` / `paper` | `light` / `paper` | 显式纸白 |
| `sepia` | `light` / `sepia` | `light` / `sepia` | 浅色语义，羊皮纸表面 |
| `green` | `light` / `green` | `light` / `green` | 浅色语义，护眼绿表面 |
| `dark` | `dark` / `dark` | `dark` / `dark` | 显式暗色画布 |

解析结果是 `{ mode: 'light' | 'dark', surface: 'paper' | 'sepia' | 'green' | 'dark' }`。`mode` 写 `data-reader-theme`，决定文字、控件和 `color-scheme` 的极性；`surface` 写现有 `data-reader-canvas`，决定实际画布底色。旧值 `light` 改名为 `paper`，旧值 `dark` 保留，所有选择器在同一次迁移里换成新枚举，不留下对应旧值的兼容双轨。`sepia` 和 `green` 始终是浅色语义，不因应用为深色而变成深色文字配羊皮纸背景。

行为约束：

- `auto` 偏好原样保存，不在应用换肤时写回 `light` 或 `dark`。
- 新安装的 Markdown、PDF、PPTX 默认偏好为 `auto`，在浅色应用中仍呈现原来的纸白。
- 阅读主题选择器、文章工具栏、PDF/PPTX 工具栏、CodeMirror、Prism、Drawio 和 markmap 都只消费 `resolveReaderTheme` 的结果，不能自行比较 `preference === 'dark'`。选项是否选中按用户保存的偏好判断；图标、预览和当前画布样式按解析后的 `mode`/`surface` 判断。
- `WorkbenchReaderThemePicker` 增加 `auto` 选项，按钮和菜单的明暗按解析后的 `mode` 计算，勾选态仍按保存的偏好计算；`WorkbenchPptxPreview` 的可选值从 `light|dark` 扩为完整阅读枚举并同样走统一解析。
- 首版只让当前活跃的 Markdown、PDF 和 PPTX 背景设置支持 `auto`。图片背景继续使用棋盘格、浅色、暗色三档；DOCX 不纳入本轮独立画布切换。
- 已有安装由主进程在创建窗口前执行一次迁移：若 `workbench_readerThemeAutoVersion` 不存在，把 `workbench_markdownBgTheme`、`workbench_pdfBgTheme`、`workbench_pptxBgTheme` 中仍保存为旧默认值 `light` 的值改为 `auto`，缺失值保持缺失并由新默认值解析为 `auto`，其他值保持不变，最后写入版本 `1`。
- 迁移在单线程启动阶段完成，避免多个工作台 pane 并发判断。版本键存在时不再执行；用户之后显式选择并保存「纸白」会保留 `light`。备份白名单包含三个偏好键和版本键。恢复不能只覆盖备份里出现的键：备份含版本键时原样恢复且不迁移；备份不含版本键时先显式删除本机已有版本键，再对新恢复的偏好执行一次迁移。这样即使本机已经运行过 `1`，恢复旧备份也能按旧安装规则迁移一次。

## 架构与实现边界

### 主进程主题服务

新增 `src/main/services/AppThemeService.ts`，作为应用外观的唯一写入和广播入口。

职责：

1. 读取并校验 `appearanceTheme`、`appearanceDarkGradient`，无效值回退默认值。
2. 在创建任何 `BrowserWindow` 之前设置 `nativeTheme.themeSource`，并注册一次 `nativeTheme.on('updated')`。
3. 提供 `getState()`、`setPreference()`、`setPalette()`、`reloadFromStore()` 和状态变更订阅。`reloadFromStore()` 用于备份恢复后重新读取已写入的偏好，更新 `nativeTheme`、窗口和 `revision` 并广播，不要求用户重启。
4. 状态变化时递增 `revision` 并向所有存活窗口广播 `appearance:changed`；完整状态不变时不重复广播。
5. 按窗口类型提供当前窗口底色，不把所有浅色窗口统一刷成蓝色：主窗口浅色沿用 `#EBF4FF`，快捷窗口和诊断窗口浅色保留现有 `#FFFFFF`，所有非透明窗口深色使用 `#101115`，划词工具窗继续透明。
6. 更新各窗口的实际背景；Linux 主窗口同步更新 `titleBarOverlay` 的颜色和符号色。Windows 自绘标题栏与 macOS 原生交通灯分别随 DOM token 和 `nativeTheme` 更新。

服务采用项目已有的模块单例装配方式，在 `main/index.ts` 中紧跟 `store` 初始化得到实例，在 `app.whenReady()` 内、`createWindow()` 之前完成主题设置。`webviewManager.ts` 创建主窗口、快捷窗口、诊断窗口时从服务读取底色，不再写死浅色。

`main/index.ts` 删除固定的 `nativeTheme.themeSource = 'light'`。`nativeTheme.themeSource` 始终等于应用外观偏好，因此兼容站点会收到正确的系统配色信号。

同一启动阶段还负责阅读主题的一次性迁移。迁移只写本地配置，不依赖渲染层 store 已完成初始化；版本键和三个偏好键都纳入备份恢复白名单。

### IPC 与 preload 契约

通道归入 `windowShell` 域的 `appearance:*` 族，由 `src/main/ipc/windowShell.ts` 注册：

- `appearance:get-state` → `{ success, data: AppThemeState }`
- `appearance:set-theme` → 传入 `AppThemePreference`，返回更新后的状态
- `appearance:set-palette` → 传入 `DarkGradientPalette`，返回更新后的状态
- `appearance:get-state-sync` → 仅供 preload 在窗口启动时同步取得当前完整状态
- 主进程推送 `appearance:changed`，payload 为完整 `AppThemeState`

普通请求全部返回 `{ success, data?, error? }`。`set-theme` 和 `set-palette` 在服务入口严格校验联合类型，非法值返回失败且不改变状态；广播只由服务在写入成功后发出。同步通道只做一次内存状态读取，不读磁盘、不写配置；它必须在首个窗口创建前注册。

`src/preload/index.ts` 增加：

- `appearanceGetInitialState()`：同步返回 preload 启动时缓存的完整状态，不暴露 `ipcRenderer`
- `appearanceGetState()`
- `appearanceSetTheme(preference)`
- `appearanceSetPalette(palette)`
- `onAppearanceChanged(listener)`，返回解绑函数

`API` 类型继续由 preload 导出，`src/preload/index.d.ts` 和 `src/renderer/src/env.d.ts` 的派生声明不重复手写接口。

通用 `store-set` 和 `store-delete` 都增加对 `appearanceTheme`、`appearanceDarkGradient` 的保护性拒绝，避免组件绕过服务直接写或删配置，导致 `nativeTheme`、窗口底色和已打开窗口状态不同步。备份恢复和主进程服务本身就是合法写入路径，不经过这些通用 IPC。

备份恢复仍由 `backupService.ts` 写主存储，因此它需要显式接入主题生命周期，而不是把 `store.set()` 当作完成：白名单加入 `appearanceTheme`、`appearanceDarkGradient` 和阅读迁移版本键；偏好及版本键处理完成后调用 `AppThemeService.reloadFromStore()`，再向渲染层报告恢复成功。应用外观必须在进程继续运行时立即同步，不能等下次启动；已缓存在 `workbenchStore` 的阅读偏好沿用现有恢复流程的“重启后生效”提示，不为这一次恢复新增跨 store 广播。重启后工作台从存储读取恢复值，并按版本键规则完成或跳过迁移。

### 渲染层启动与状态

新增轻量 `appearanceStore`，只管理应用外观，不并入业务状态很多的 `appStore`。

启动流程：

1. 主进程在创建窗口前确定 `nativeTheme` 和当前状态。preload 执行时通过 `appearance:get-state-sync` 取得并缓存它，对外只提供同步的 `appearanceGetInitialState()`。
2. `src/renderer/src/assets/index.css` 提供首屏兜底层：根节点还没有 `data-app-theme` 时，基础画布、文字和 `color-scheme` 通过 `@media (prefers-color-scheme: dark)` 跟随主进程刚设置好的 `nativeTheme`。这覆盖 HTML 已绘制但 React 尚未挂载的间隔。
3. `src/renderer/src/main.tsx` 在 `createRoot` 之前同步调用 `appearanceGetInitialState()`，写入 store，并把 `data-app-theme`、`data-grad-palette` 应用到 `document.documentElement`。这里不等待 Promise，因此 React 第一帧已经拥有明确的应用主题。
4. 根属性生效后再注册一次 `appearance:changed` 监听，随后调用异步 `appearance:get-state` 做一次对账。每次应用状态都经过 `applyAppearanceState()`，只接受不小于当前 `revision` 的状态，重复或过期的返回值不产生样式变化。若对账失败，保留同步初始状态并继续渲染，不显示空白窗口。
5. 模块因 HMR 重载时先解绑旧监听，避免重复触发。React StrictMode 不承担该订阅生命周期。
6. 设置页通过 store 读取当前偏好，调用 preload 的类型化方法；IPC 返回值与广播都走同一个幂等应用入口。

所有非透明窗口都走同一启动流程，并在 `ready-to-show` 前保持隐藏。主窗口继续使用现有隐藏启动。快捷窗口和诊断窗口改为 `show: false`；`quick:show` 在窗口尚未 ready 时只记录待显示请求，等 `ready-to-show` 后统一执行，避免业务代码提前把窗口显示成主题就绪前的空页。待显示请求设置约 1.2 秒兜底，超时也只在窗口已用正确主题底色创建后显示，不能让异常加载永久卡住快捷入口。划词工具栏保持透明背景，不套用不透明兜底色。

## 视觉系统与 CSS 落地

### 应用主题变体

先把现有 `tailwindcss` 下限从 `^3.3.6` 对齐到锁文件已经安装的 `^3.4.18`，同步锁文件 specifier；不新增包，也不升级实际安装版本。随后 `tailwind.config.js` 使用 3.4 的 `variant` 策略，并让应用深色显式排除阅读作用域：

```js
darkMode: [
  'variant',
  '&:where([data-app-theme="dark"], [data-app-theme="dark"] *):not([data-reader-scope]):not([data-reader-scope] *)',
]
```

现有应用组件的 `dark:` 类因此继续可用，但不会被工作台局部 `.dark` 激活，也不会在应用深色时命中浅色阅读岛。两个连续的 `:not(...)` 分别排除阅读岛根自身和阅读岛内后代。

通过 Tailwind 插件增加只在正向阅读作用域内生效、且排除内层浅色阅读作用域的 `reader-dark:` 变体：

```text
&:where([data-reader-scope][data-reader-theme="dark"], [data-reader-scope][data-reader-theme="dark"] *):not([data-reader-scope][data-reader-theme="light"]):not([data-reader-scope][data-reader-theme="light"] *)
```

阅读岛内原本依赖局部 `.dark` 的 Tailwind 类改为 `reader-dark:`；应用 chrome 继续用 `dark:`。一个共享组件确实同时出现在两种环境时，可以同时声明两个变体：在阅读岛内 `dark:` 被排除，只由 `reader-dark:` 决定；在应用壳层 `reader-dark:` 不满足作用域，只有 `dark:` 生效。涉及 JavaScript 分支的主题值走显式参数，不靠探测 DOM class。

允许嵌套一个正向阅读作用域作为内容级覆盖，例如深色阅读岛中的纸白 HTML 预览。内层带 `data-reader-scope` 和 `data-reader-theme="light"` 后会重新定义 `--reader-*` 与 `color-scheme`；`reader-dark:` 的连续 `:not(...)` 分别排除内层根和其后代，因此外层深色不会穿透。除这个受控场景外，不把任意普通容器当作主题边界。

### Token 层次

不把所有旧类一次性改成新名字。先建立一套 CSS 变量和少量语义 token，再覆盖共享类与主要表面。浅色列以当前生产界面为准；原型浅色值只用于核对，不趁暗黑模式功能顺便改变现有浅色设计。深色采用原型的中性锌灰体系：

| 类别 | 浅色 / 深色 | 用途 |
| --- | --- | --- |
| 应用画布 | 现有底部椭圆渐变 / 原型三套底部渐变 | `body` 与窗口透明区域的背景 |
| `surface-solid` | `#FFFFFF` / `#18181B` | 卡片、实色面板、编辑器外框 |
| `surface-elevated` | `#F8FAFC` / 半透明白 | 次级块与抬升层 |
| `surface-code` | `#F1F4F8` / `#111114` | 代码区、输入区和嵌入式说明块 |
| `surface-subtle` / `surface-hover` / `surface-input` | 低透明度中性层 / 深色低透明度白层 | 分段控件、悬停、输入框 |
| `border-subtle` / `border-strong` | 中性黑透明 / 白色透明 | 分隔线、控件描边 |
| `text-primary` / `text-secondary` / `text-muted` | 灰阶 / `#F4F4F5`、`#A1A1AA`、`#71717A` | 正文、次要文字、占位符 |
| `primary` | `#3B82F6` / `#60A5FA` | 链接、图标、描边和浅底选中文字等前景用途 |
| `primary-fill` / `primary-fill-hover` | `#3B82F6` / `#2563EB`；深色同为填充色 `#3B82F6` / `#4F92FA` | 实心主按钮、开关激活底等大面积填充 |
| `primary-soft-bg` / `primary-soft-border` | 现有浅蓝选中底 / 原型 `rgba(59,130,246,.18)` 与 `rgba(96,165,250,.42)` | 选中项、弱主色容器 |
| 分段、状态与标记 | 保留现有浅色 / 原型分段底、绿色与琥珀色 badge、开关关闭底、mark 高亮 | 只替换已有对应控件；不新增没有使用处的配色类 |
| 玻璃与阴影 | 现有浅色值 / 原型锌灰半透明、边框和高光 | `glass-panel`、`liquid-glass-*`、浮层和模态 |

`primary` 不能继续同时承担前景色和实心按钮色。深色下浅蓝 `#60A5FA` 用作文字和图标时有足够对比度，大面积按钮则应保持更稳的 `#3B82F6`，所以要把现有 `bg-primary` 逐个区分为 `bg-primary-fill`，只把文字、边框和图标保留为 `primary`。同类状态统一使用 `primary-fill-hover` 和 soft 变量，避免每个组件自行挑蓝色。

`tailwind.config.js` 的 `primary`、`primary-fill`、`app`、`sidebar`、`text-primary`、`text-secondary` 改为引用 CSS RGB 通道变量，以支持现有透明度修饰。例如 `primary` 使用 `rgb(var(--color-primary-rgb) / <alpha-value>)`。现有样式里已有裸的 `--text-primary`，Tailwind 通道变量必须另起名字如 `--color-text-primary-rgb`，不能把“CSS 原始文字色”和“Tailwind `text-primary` 颜色键”混成同一个变量。灰度映射仍指向 Tailwind `neutral`；新增 surface/border token 只用于需要对齐原型的表面，不强制迁移所有零散颜色类。

### 三套渐变

浅色画布沿用现有 `--app-bg`。深色画布使用原型的三组完整背景值，通过 `html[data-app-theme="dark"][data-grad-palette="..."]` 切换：

- `horizon-silk`：晴蓝融粉，默认。
- `horizon-wave`：流波微倾，上下两层径向融合。
- `horizon-mist`：浅雾柔和，整体更克制的蓝粉过渡。

三组值集中在 `src/renderer/src/assets/index.css`，不复制成三套组件色板，也不做追帧或位移动画。渐变只作用于最底层画布，玻璃面板继续使用自己的半透明表面；顶部保持原型要求的纯深炭灰，颜色主要从底部透出。

原型还在应用最底层叠加了一层静态、约 1.2% 透明度的 SVG 噪点，用来压住大面积渐变的色带。首版可以按同样方式实现为应用背景伪元素：`pointer-events: none`，位于面板下方，只在 `data-app-theme="dark"` 时出现，不进入阅读画布和用户内容，不做动画、不做全局混合模式。若现有 CSP 不允许 data URI，使用一张本地静态纹理资源，不为噪点放宽 CSP。

### 共享样式

以下样式在共享层一次补齐，组件只消费：

- `glass-panel`、`glass-panel-heavy` 增加深色背景、边框和内高光。
- `liquid-glass-menu`、`liquid-glass-modal`、`composer-autocomplete-menu`、`agent-solid-menu`、`md-solid-menu` 的暗色从现有偏蓝灰统一到原型中性锌灰，并通过共享变量取值。
- `shadow-soft`、`shadow-float` 与模态阴影在深色下降低泛光、增加黑位和下压感。
- 滚动条、`::selection`、焦点环、禁用态、输入框占位符和 `color-scheme` 在深色下同步；根节点负责应用壳层语义，阅读作用域必须在自身节点重新声明 `color-scheme`，否则应用深色中的浅色阅读岛仍会出现暗色原生滚动条或表单控件。
- 应用内容里的 Tailwind Typography `.prose` 变量按应用主题切换；阅读岛内的排版继续由阅读主题控制。

不增加全局 `* { transition: color/background }`。切换主题时直接替换变量和类，避免大面积合成、卡顿和首帧过渡闪烁。现有控件自己的 hover/focus 过渡保持不动；不新增 `backdrop-filter` 或扩大模糊区域。

## 主题作用域迁移

### 应用壳层与共享组件

这一层只跟随应用主题：

- `Layout`、模式切换、标题栏、窗口按钮、设置页、历史抽屉、更新与引导弹窗。
- `ControlBar`、`WebviewCard`、任务分配、辩论、总结页面。
- 工作台文件树、标签栏、Git 面板、搜索、状态栏、工作台设置、右侧 Agent 侧栏外框。
- 自由工作台顶栏、窗格宿主、统一底栏、布局菜单和浏览器起始页外壳。
- 已有 `dark:` 变体按新选择器继续生效；仍写死浅色且没有暗色配对的表面逐项改成语义 token 或补深色类。

### 阅读作用域与共享编辑器

`WorkbenchFileSurface` 不再给编辑器容器追加 `.dark`，而是调用 `resolveReaderTheme`，在阅读岛根节点同时写入 `data-reader-scope`、解析后的 `data-reader-theme` 和 `data-reader-canvas`。`MarkdownDarkCanvasProvider` 继续负责把解析结果传给 portal；每个 portal 根节点都重复这三个属性，不能只改 portal 内的文字颜色却仍让它继承应用根变量。

阅读变量定义在 `[data-reader-scope]` 自身上，覆盖文字、表面、边框、输入、焦点和 `color-scheme`，组件只引用 `--reader-*`。这样应用根节点的 `--color-*`、深色 `color-scheme` 和继承文字颜色不会穿过阅读岛。`data-reader-theme="light"` 是完整的一等状态，不再是“没有加 dark 类”的隐式结果。

迁移范围：

1. `bnTheme.css`、`annotations.css`、`diffProjection.css` 中表示阅读画布的选择器统一改为 `[data-reader-scope][data-reader-theme="dark"]` 或 `data-reader-canvas` 的新枚举；`data-reader-dropdown` 等既有局部标记一起迁移，不留下 `.dark` 与阅读属性并行的双轨规则。
2. `components/workbench/markdown` 内依赖局部 `.dark` 的 17 个 TSX 文件改用 `reader-dark:`，或从注入的解析结果生成条件类。工具栏和浮动菜单随当前阅读画布，不随应用外观。
3. `WorkbenchFileSurface`、`WorkbenchSourceToolbar`、`WorkbenchToolbar`、`WorkbenchDropDown`、`WorkbenchSelectionMenu`、各类脚注/链接/公式弹层统一接收 `resolveReaderTheme` 的结果，不从元素是否带 `.dark` 反查主题。
4. `WorkbenchSourceEditor` 的 CodeMirror 主题、`WorkbenchCodePreview` 的 Prism 主题和 Markdown 内的 Mermaid 继续使用显式深浅参数。`WorkbenchCodePreview` 现有的 `chromeLight`、`headerLight` 改为按当前阅读解析结果计算，不能继续把整个组件的 chrome 固定为浅色。
5. `lightPreviewSurface` 不再是一个让组件整体脱离主题的布尔值。`WorkbenchCodePreview` 改为接收明确的 surface 覆盖：HTML 成品需要原浅底时，在其预览块内嵌一个完整的 `data-reader-scope` + `light` + `paper` 阅读作用域；CSV 表格和 Drawio 本地预览移除统一覆盖，改为使用当前阅读解析结果。XLSX、图片等既有调用方逐个确认，不能因为旧 prop 名为 light 就继续固定浅色。
6. `AgentMermaidBlock` 不再用 `.dark` 探测主题。Agent 消息区使用应用解析主题，嵌在 Markdown 阅读岛内的 Mermaid 使用阅读解析主题，由调用位置显式传入。

验收重点是交叉组合：

- 浅色应用 + 暗色阅读画布：外层壳层为浅色，编辑器、工具栏、菜单、portal 和代码块为暗色。
- 深色应用 + 纸白/羊皮纸/护眼绿阅读画布：外层为深色，阅读岛始终解析为浅色语义，正文、输入控件、滚动条、工具栏、菜单和 portal 不继承应用暗色。
- 深色应用 + `auto`：阅读画布解析为暗色，但持久化值仍为 `auto`。
- 浅色应用 + `auto`：阅读画布明确解析为 `light` / `paper`，不能因为缺少暗色属性而落回应用主题。

### 各内嵌视图与模式

| 视图 / 模式 | 主题归属 | 处理方式 |
| --- | --- | --- |
| Markdown WYSIWYG、源码和代码预览 | 阅读画布 | BlockNote 使用显式 `theme`；CodeMirror、Prism 使用解析结果对应的主题；工具栏、菜单、公式与代码块随阅读岛。 |
| Markdown 内嵌 HTML 预览与可视化编辑 | 宿主随阅读画布，成品内容保留自身颜色 | 需要固定浅底且内容自身不透明时，预览块嵌一个 `light` / `paper` 阅读作用域；外层菜单仍为暗色。iframe/沙箱内容不注入反色 CSS。 |
| CSV 表格与源码 | 阅读画布 | 表格网格、空白区、源码编辑器与预览工具栏使用解析结果；移除统一 `lightPreviewSurface`，CodeMirror 接收显式主题。 |
| XLSX 只读预览与 GenOffice 编辑 | 只读预览的网格外框随阅读画布；编辑 UI 随应用外观；单元格样式归工作簿 | `WorkbenchXlsxDocument` 不再固定上报浅色 surface；空白背景和滚动区域按所在模式取值，单元格填充、字体和条件格式不批量改写。编辑模式不加入阅读 `auto`。 |
| DOCX / GenOffice | 编辑器 UI 随应用外观；文档页由 UI 主题和引擎 dark-page 偏好共同决定 | 宿主不再写死白底，也不传阅读 `auto`。删除宿主层额外滤镜；保留引擎自己的 dark-page 设置和内容颜色映射。 |
| PDF / PPTX | 阅读画布 | `auto` 经统一解析后传入现有背景/反转能力；页面内容是否反转只由既有显式选项决定，工具栏和画布外框随阅读岛。 |
| Drawio 本地预览 | 阅读画布 | 移除统一 `lightPreviewSurface`。宿主和本地 `viewer.html` 通过加载参数及主题消息同步解析结果；只改页面背景和查看器 UI，不改图稿样式，已打开时调用查看器的主题更新接口而不重建。 |
| Drawio 远程编辑 | 远程 iframe 自管 | `embed.diagrams.net` 不套宿主滤镜，不承诺跟随主题，也不为换肤强制重载；宿主工具栏和外框随应用外观。用户修改期间切主题不打断编辑。 |
| 本地与对话思维导图 | 所在容器：工作台预览随阅读画布，对话面板随应用外观 | markmap 背景、连线、节点和选中态由显式解析结果生成；`LocalMindmapPanel`、`ConversationMindmapPanel` 和 `localMindmap.css` 不各自探测 `.dark`。 |
| 终端 | 应用外观 | xterm 保持既定深色终端方案；外层容器、标签和菜单随应用外观。 |
| 图片、媒体和用户 HTML | 用户内容 | 保留内容原色，不批量反色；仅画布衬底、空状态、灯箱遮罩和工具条随宿主。 |
| 自由画布与浏览器壳层 | 应用外观 | `.web-start-bg` 响应应用主题；书签、历史、下载面板和地址栏控件随之切换；网页内容由站点决定。 |

Drawio 本地预览使用两个明确消息：`drawio:load` 的载荷增加 `theme: 'light' | 'dark'`；`viewer-shell.js` 保存该值，把 `'dark-mode': theme === 'dark'` 作为 `GraphViewer` 构造项，再发送 `drawio:loaded`。已打开时接收 `drawio:set-theme` 同形载荷，写入 `viewer.darkMode` 并调用 `viewer.darkModeChanged()`，同时更新本地页面背景；这里不调用属于 `EditorUi` 的 `setDarkMode()`，也不执行 `mount()`，因此不销毁图稿和查看状态。主题消息只发给本地 `viewer.html`；`embed.diagrams.net` 不接收也不转发这组消息。

GenOffice DOCX 沿用当前引擎真值表，不新增宿主 `data-doc-theme`：

| 应用解析结果 | GenOffice UI | 用户 dark-page 偏好 | 实际页面 |
| --- | --- | --- | --- |
| 浅色 | 浅色 | 任意保存值 | 浅色；偏好仍保留，但引擎在浅色 UI 下不启用深色页面 |
| 深色 | 深色 | 显式关闭 | 浅色 |
| 深色 | 深色 | 开启或从未设置 | 深色，并按 vendor 规则映射显示颜色 |

这里改变的是 GenOffice 的显示主题，不改写文档文件中的颜色。验收按这张表检查，不再用“文档页只由偏好决定”这种无法同时解释默认行为的表述。

### 辅助窗口与特殊入口

- 主窗口、快捷窗口、诊断窗口共用启动主题应用逻辑；deep link 不产生另一套主题状态。
- 划词工具栏窗口的透明背景保持不变，只让非透明控件和文字使用语义 token。
- 版本引导弹窗、更新弹窗、数据恢复预览和设置抽屉中的浮层统一走应用主题；`VersionOnboardingModal.css` 的 `.dark` 改为应用属性。
- 诊断页是开发态页面，不单独设计新皮肤，但必须能被全局主题正确驱动，避免开发验收时出现整页浅色。

## 设置页设计

入口放在「设置 → 通用」的最上方，标题为「外观与主题」，使用现有 `SectionHeader` 和玻璃卡片体系，不新开一级设置导航。

卡片结构：

1. **外观模式**：三张带缩略预览的选项卡「浅色」「深色」「跟随系统」。用原生 radio 或完整 `radiogroup` 语义实现，支持键盘切换；选中态不只靠颜色，使用描边和轻背景共同表达。
2. **深色底部渐变**：仅提供三张色带缩略图，标注「晴蓝融粉」「流波微倾」「浅雾柔和」。即使当前解析为浅色也可预先选择，该偏好只在深色下呈现；不做公式源码展示区。
3. **当前生效状态**：不增加说明段或开发者文案。跟随系统时允许在卡片内用简短标签显示当前解析结果，离开文字也不会影响操作时不显示。

新增 `AppearanceSettingsSection.tsx` 承载卡片与交互，`SettingsPage.tsx` 只负责位置和 `SectionHeader`。点击后立即调用 IPC，不设置“保存”按钮，也不要求重启。

原型中的「同步内嵌 AI 网页深色主题」开关不进入首版界面。`nativeTheme` 与兼容站点已经自动联动；独立开关的语义和能力边界不适合用一行说明文字掩盖，因此不展示不可兑现的控制。

## 实施顺序

按可独立验证的改动面推进，每一步都保持默认浅色外观不变，直到对应界面完成：

### 阶段一：主题状态与启动链路

- 新增共享类型、`resolveReaderTheme`、`AppThemeService`、IPC/preload 契约和 `appearanceStore`。
- 接入主窗口、辅助窗口底色与 Linux overlay 更新；移除固定浅色 `nativeTheme`。
- 用同步初始快照、首屏媒体查询兜底和辅助窗口显示门控解决白闪。
- 让备份恢复写入外观与阅读迁移键，并调用主题服务重载；不依赖重启修正。
- 设置页加入模式切换骨架，先验证浅/深根属性和重启持久化。

完成标志：切换偏好后所有窗口状态一致、系统模式可实时变更、重启保留选择、首帧无浅色闪屏。

### 阶段二：CSS 基础与作用域拆分

- 把 Tailwind 下限对齐到已安装的 3.4.18；切换 `darkMode` 到排除阅读岛的 `variant` 写法，新增只在 `data-reader-scope` 内生效的 `reader-dark:`。
- 建立应用与阅读两套变量、深色渐变和静态噪点；补齐玻璃、菜单、模态、滚动条、阴影、toggle、badge、mark、分段控件以及 `primary` / `primary-fill`。
- 拆掉 `WorkbenchFileSurface`、Markdown portal、CodeMirror、菜单里的局部 `.dark` 依赖，统一改为正向阅读属性并重置 `color-scheme`。
- 加入阅读主题 `auto` 与一次性迁移。

完成标志：应用与阅读主题交叉组合无样式串扰；应用深色中的纸白、羊皮纸和护眼绿阅读岛连 portal、滚动条和输入控件也不串色，已有应用 `dark:` 仍正常生效。

### 阶段三：核心界面完成换肤

- 完成主壳层、设置、历史、任务分配、辩论、总结和弹窗。
- 完成工作台外框、文件树、标签栏、Agent 侧栏与 Markdown/PDF/PPTX。
- 用实际截图或 CDP 检查主流程，而不是只按类名判断。

完成标志：主窗口高频路径在浅色、深色和系统模式下没有残留浅色大块、黑字压深底或不可读控件。

### 阶段四：复杂表面与漏项清理

- 处理自由工作台、浏览器外壳、思维导图、Drawio 本地预览与远程编辑、XLSX 只读/编辑模式、DOCX 宿主、终端外框、图片/HTML 宿主和辅助窗口。
- 清理静态扫描中仍无暗色配对的浅色表面；优先修真实可见的背景、文字、边框和 hover 状态，不为了清零而机械替换历史类名。
- 对照原型修正中性灰、玻璃透明度、边线、阴影、前景 `primary` 与填充 `primary-fill` 状态。

完成标志：各特殊面板都有明确的主题归属，没有未适配的整块页面；用户内容保持原色。

### 阶段五：验收、文档与收敛

- 运行类型检查、lint、构建和受影响的 Markdown 测试。
- 用 `pnpm run dev` 和 CDP 完成验收矩阵，记录不能自动覆盖的系统外观切换步骤。
- 更新 `DESIGN.md`：记录应用与阅读作用域、Token、`data-app-theme` 与 `data-reader-scope`、portal 约束和禁止重新引入全局 `.dark`。
- 不保留临时探针和截图到仓库，全部放在 `scratch/`。

## 主要改动面

新增：

- `src/shared/types/appAppearance.ts`：类型、默认值、合法值校验。
- `src/shared/utils/readerTheme.ts`：`resolveReaderTheme` 及有效 surface 解析。
- `src/main/services/AppThemeService.ts`：主进程主题状态、系统跟随、窗口更新与广播。
- `src/renderer/src/store/appearanceStore.ts`：渲染层状态和根节点应用。
- `src/renderer/src/components/AppearanceSettingsSection.tsx`：设置页外观卡片。

修改：

- 主进程与桥接：`src/main/index.ts`、`src/main/webviewManager.ts`、`src/main/ipc/windowShell.ts`、`src/preload/index.ts`、`src/main/services/backupService.ts`，以及存储通用 IPC 的键保护。
- 启动与样式：`src/renderer/src/main.tsx`、`package.json`、`pnpm-lock.yaml`、`tailwind.config.js`、`src/renderer/src/assets/index.css`、`DESIGN.md`。
- 设置与备份：`src/renderer/src/pages/SettingsPage.tsx`、`src/shared/types/backup.ts`、`docs/DOCS_INDEX.md`，包含阅读主题迁移版本键。
- 工作台与编辑区：`WorkbenchFileSurface`、`WorkbenchReaderThemePicker`、`WorkbenchPptxPreview`、`workbenchStore`、`bnTheme.css`、Markdown 工具栏/节点/插件、CodeMirror/代码预览、XLSX 预览、PDF/PPTX 入口和 Drawio 本地 iframe 消息。
- 业务界面：`Layout`、`ControlBar`、`HistoryDrawer`、`ModelOutputCard`、`WebviewCard`、自由工作台壳层、思维导图面板、快捷页、诊断页和引导弹窗。

## 风险与处理

| 风险 | 处理 |
| --- | --- |
| 应用或外层深色阅读画布沿 DOM、继承变量污染内层浅色岛，portal 更明显 | 应用 `dark:` 排除阅读作用域，`reader-dark:` 再排除内层 `light` 作用域；每个岛和 portal 总有正向属性与本地 `--reader-*`；`color-scheme` 逐层重置。 |
| 主题切换时某个窗口或首帧闪白 | 主进程在创建窗口前确定 `nativeTheme`；preload 同步提供初始快照；CSS 在根属性缺席时用媒体查询兜底；React 挂载前写根属性；快捷显示请求等 `ready-to-show`。 |
| Tailwind 3.3.6 不识别 `variant` 策略，开发机 3.4.18 会掩盖问题 | 把现有包下限和锁文件 specifier 对齐到已经安装的 3.4.18，不新增或升级实际包，并用 3.4 编译一段同时含 `dark:`、`reader-dark:` 的样式确认选择器输出。 |
| 浅色辅助窗口被统一蓝底改变现有外观 | 主题服务按窗口类型取底色；快捷和诊断窗口浅色保持白色，只统一深色背景。 |
| 拉取结果晚于广播到达，覆盖新状态 | 先订阅再拉取，所有入口合并到带 `revision` 的幂等应用函数，旧 revision 丢弃。 |
| 系统模式事件重复或漏广播 | 服务只注册一次监听，按完整状态去重；偏好变化与解析结果变化都广播，但相同状态不重复。 |
| 一次迁移误改用户后来保存的纸白，或恢复旧备份时被本机版本键挡住 | 正常启动只迁移旧默认 `light` 并写版本键；恢复先看备份是否含版本键：有则原样恢复，无则删除本机版本键后迁移一次。 |
| 备份直接写 store，绕开主题服务，导致恢复后窗口仍是旧主题 | 恢复流程在写入偏好和迁移数据后调用 `AppThemeService.reloadFromStore()` 更新 `nativeTheme`、窗口与广播，再报告成功。 |
| DOCX 的页面主题和阅读 `auto` 被写成互相矛盾的承诺 | DOCX 不加入阅读 `auto`；按 GenOffice 的 UI 主题与 dark-page 偏好真值表验收，不修改引擎规则。 |
| `nativeTheme` 无法强制第三方站点 | 只承诺 `prefers-color-scheme` 能生效；不提供伪独立开关，不注入第三方 DOM。 |
| Drawio 远程编辑无法强制换肤，换肤还会打断未保存修改 | 本地查看器接收主题消息；远程 iframe 保持自身内容和状态，不滤镜、不强制重载；宿主壳层单独适配。 |
| Office、markmap 等独立渲染器 | 明确归属：GenOffice 用自身 UI/页面偏好，XLSX 保留单元格样式，markmap 走显式派生选项；不重写第三方引擎。 |
| 玻璃和阴影在深色下发脏、过重 | 统一从原型 token 取值，减少暗色阴影扩散；不新增实时模糊层。 |
| 切换主题造成整页过渡卡顿 | 不上全局 transition；只保留原有控件交互过渡。 |

## 验收标准

### 自动化与静态检查

1. `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 通过。
2. `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false` 通过。
3. `pnpm run lint` 与 `pnpm run build` 通过。
4. 改动 Markdown 渲染或主题选择逻辑时运行 `npx vitest run -c vitest.config.markdown.ts`；未改 vendor 时不为主题功能额外运行或新增 vendor 测试。
5. 静态扫描范围限定为应用自有的 `src/renderer/src/**/*.{ts,tsx,css}`、`src/shared/**/*.{ts,tsx,css}`，以及 `src/renderer/public` 中直接维护的页面、脚本和样式，包括 `drawio/viewer.html` 与未压缩的 `viewer-shell.js`。结果中不得有给根节点或阅读岛增删 `.dark` 的代码，也不得有只靠 `.dark` 生效的应用样式。允许清单仅包含 `src/renderer/vendor/**`、`src/main/vendor/**`、`drawio/viewer-static.min.js` 等 vendored 生成文件，以及 `tailwind.config.js` 中定义变体本身的文本；`out/`、`dist/`、`docs/prototypes/` 不在扫描范围。允许项必须逐项说明，不能以“第三方”为模糊理由扩大范围。

### 桌面运行验收

在 `pnpm run dev` 中逐项验证：

1. 新配置的应用外观默认浅色，Markdown/PDF/PPTX 阅读偏好默认 `auto`；从浅色切到深色立即生效，所有已打开窗口同步，无重启要求。
2. 从深色切到跟随系统，当前解析与操作系统一致；改变系统外观后应用自动跟随，显式设置下不被系统反向覆盖。
3. 关闭并重开应用，偏好、渐变和阅读画布选择保持；备份导出再恢复后，应用外观、渐变、阅读偏好和迁移版本键一并恢复。应用外观及窗口底色立即更新；已打开的阅读画布按现有恢复提示在重启后采用恢复值。若本机版本键已经是 `1`，再恢复一份不含版本键且含 `light` 的旧备份，必须删除本机版本键并迁移一次，之后显式再选纸白不会在重启时被改回 `auto`。
4. 深色启动时窗口底色、标题栏和页面首帧没有浅色闪光；主窗口、由 `quick:show` 首次触发的快捷窗口和诊断窗口均一致。快捷请求早于加载完成时不会提前露出浅色空页。浅色模式下主窗口仍是原蓝底，快捷和诊断窗口仍是白色，不因统一主题服务变蓝。
5. 三套渐变和深色静态噪点在深色下正确切换且不改变布局、不挡住点击；浅色下渐变选择仍被保存，但不影响浅色画布，也不出现噪点。
6. 应用深色分别搭配纸白、羊皮纸、护眼绿和 `auto`：前三种阅读岛保持浅色语义，正文、工具栏、菜单、portal、输入和滚动条均不继承应用暗色；`auto` 才变为暗色。应用浅色 + 显式「中性暗黑」时，编辑器与菜单为暗色，外层仍为浅色。
7. 阅读迁移验收覆盖：旧值 `light` 变 `auto`，`sepia`/`green`/`dark` 不变，版本键存在时不重复迁移，用户之后显式保存的 `light` 在重启后仍是 `light`。选择器有 `auto` 选项，选中态按保存偏好、按钮和缩略预览按解析结果；PPTX 入口同样可选 `auto`。
8. Markdown 的 WYSIWYG、源码、代码块、表格、脚注、链接、公式、slash 菜单和正文 portal 菜单均没有主题串色。深色阅读岛内嵌纸白 HTML 预览时，预览块重新获得浅色文字、表面和 `color-scheme`，外层工具栏与菜单仍为暗色。
9. CSV、Drawio 本地预览不再被统一 `lightPreviewSurface` 固定为浅色；PDF、PPTX、CodeMirror、代码预览和 XLSX 只读预览在“应用深色 + 浅色纸张”下，菜单、浮层和滚动条同样属于阅读岛；应用浅色 + 暗色画布时反之。
10. DOCX 按真值表验收：应用深色、没有 dark-page 偏好时默认深色页面；用户显式关闭后切换应用主题仍保持关闭；应用切回浅色时页面为浅色且已保存偏好不被清除；文件中的颜色数据不变，宿主没有额外滤镜或白边。
11. Drawio 本地预览首次加载即使用解析主题，已打开时发送 `drawio:set-theme` 只更新查看器背景且不丢图稿状态；远程编辑不接收主题消息、不被强制重载或套滤镜。markmap、自由工作台、浏览器起始页、终端外框、历史抽屉和模态在深色下可读。
12. 用户 HTML、图片和 Office 内容没有被宿主 CSS 批量反色；PDF/PPTX 的内容变化只来自既有显式选项。设置卡片的三种外观、三种渐变均可键盘操作，有明确焦点态；界面不出现原型中的公式源码、实现解释或不可用开关。
13. 用一个只读取 `prefers-color-scheme` 的测试页确认：应用切深色时，兼容网页的媒体查询同步为深色；不修改任何网页 DOM。站点自身保存浅色属于预期例外。
14. 切换主题后无控制台异常、无重复监听、无明显整页重排；快速连续切换不会留下错误状态。Linux 上 `titleBarOverlay` 颜色随主题更新，划词窗口仍保持透明背景。

## 工作量与关键路径

| 阶段 | 预估人日 | 说明 |
| --- | --- | --- |
| 主题状态、同步首屏、IPC、窗口和多窗口同步 | 1–1.5 | 必须同时处理系统跟随、拉取与广播竞态和辅助窗口显示门控。 |
| CSS token、共享样式、阅读作用域、`auto` 与迁移 | 1.5–2 | 关键路径；167 个文件里的 2135 处 `dark:` 多数可复用，但阅读岛必须逐类隔离。 |
| 核心壳层与高频界面 | 1–1.5 | 已有语义 token 和深色类可复用，仍需清理写死浅色表面和区分 `primary` / `primary-fill`。 |
| 复杂面板、独立渲染器、特殊模式与辅助窗口 | 1–1.5 | XLSX、GenOffice、Drawio 两种 iframe、markmap 和残留浅色是主要不确定性。 |
| 验收、文档和修正 | 0.5 | 真实桌面环境下检查多窗口、系统切换、迁移与交叉主题组合。 |

完整首版预计 **5–7 人日**，已包含复杂视图和首帧问题的不确定性。若只交付主壳层、设置和 Markdown 工作台而不完成自由工作台、思维导图、Drawio、DOCX/XLSX 特殊模式与辅助窗口，可把核心部分控制在约 2–3 人日，但必须按未完成项单独记录，不能算作完整覆盖。
