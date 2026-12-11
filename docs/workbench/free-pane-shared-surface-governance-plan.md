# Free 面板与共享 Surface 目录、命名治理实施手册

> Created: 2026-12-11 20:18 (Asia/Shanghai)

## 文档用途

本文是 `components/free/` 治理的执行文档，供 Agent 按阶段实施、审查和验收。目标是把自由工作台专属运行时，与已经被文档工作台复用的网页、终端等内容实现分开，使目录和命名能够表达真实的宿主关系。

本文只指导结构治理，不要求同时改变产品行为、状态模型或 Webview 运行时。任何为了“顺便整理”而扩大到 store 重写、Webview 挂载改造、面板数据迁移或 UI 重设计的改动，都必须另立任务。

与本文配套的上位方案和阶段四验收文档为：

- [ai-workbench-code-governance-plan.md](ai-workbench-code-governance-plan.md)：AI 面板与工作台整体治理顺序。
- [ai-workbench-store-modularization-acceptance.md](ai-workbench-store-modularization-acceptance.md)：阶段四 store 内部模块化的独立验收标准。

## 执行结论

`components/free/` 目前不是单一的“自由面板组件目录”。它同时包含三类代码：

1. 自由工作台的布局运行时和交互 chrome。
2. 自由工作台专属的 pane 内容组合器。
3. 实际已经被文档工作台浏览器或终端复用的共享 surface。

因此不应把所有 `Free*` 文件机械改名，也不应把所有文件一次性搬到新的目录。推荐采用两步策略：先迁移已经被两个宿主实际消费的共享网页/终端底层，再整理仍然只服务自由工作台的代码。共享实现中可以中性化的组件名去掉 `Free`；自由工作台状态、快照、布局和宿主组合器的 `Free` 保留。

这项治理的主要收益是降低查找成本、减少“文档工作台依赖自由工作台目录”的误导，并让后续修改能够明确判断是在改共享能力还是改自由布局运行时。预计完整执行约 4–9 个开发日，取决于是否删除兼容入口以及是否把跨宿主的伴读菜单一起治理。阶段 1–3 可以独立完成并回退；阶段 4 是可选清理，不应阻塞前面收益更高的迁移。

## 当前事实与边界

### 自由工作台专属代码

这些文件表达的是自由布局模式本身，目录可以整理，但名称中的 `Free` 通常应保留：

```text
components/free/FreePaneHost.tsx
components/free/FreePanePool.tsx
components/free/FreeSplitHandles.tsx
components/free/useFreePaneDrag.ts
components/free/FreePaneContextMenu.tsx
components/free/FreeLayoutManagerPopover.tsx
components/free/FreeUnifiedBar.tsx
components/free/FreeTopPill.tsx
components/free/agent/FreeAgentPaneContent.tsx
components/free/file/FreeFilePaneContent.tsx
components/free/FreeMindmapPaneContent.tsx
components/free/web/FreeWebPaneContent.tsx
```

其中 `FreeWebPaneContent` 是自由工作台的浏览器面板组合壳。它负责自由模式的标签条、地址栏、面板拖拽把手、关闭插槽和自由工作台 store 接线，不能因为内部使用了共享 Web surface 就直接改名为 `WebPaneContent`。

### 已被文档工作台复用的代码

当前已确认文档工作台直接或间接消费以下网页能力：

```text
components/free/web/FreeWebTabView.tsx
components/free/web/FreeWebTabStrip.tsx
components/free/web/useWebTabLRU.ts
components/free/web/BrowserAddressBar.tsx
components/free/web/browserAddressBarRegistry.ts
components/free/web/webTabActions.ts
components/free/web/webTabStoreContext.ts
components/free/web/webTabUtils.ts
components/free/web/useBrowserCommands.ts
components/free/web/useBrowserZoom.ts
components/free/web/BrowserPermissionPrompt.tsx
components/free/web/bookmarks/BrowserStartPage.tsx
```

文档工作台的 `KbBrowserSurface`、`KbBrowserPanelContent`、`WorkbenchTabBar`、`workbenchWebTabStore`、`webviewResourceGovernor` 和 `browserUseBridge` 均存在相关消费。实际实施前必须重新用 `rg` 扫描，因为新增的消费方不能依赖本清单的记忆。

当前已确认文档工作台复用以下终端能力：

```text
components/free/terminal/FreeTerminalPaneContent.tsx
components/free/terminal/terminalHostContext.ts
components/free/terminal/bootCommandRegistry.ts
```

`KbTerminalPanelContent` 通过 `TerminalHostProvider` 注入文档工作台适配器，继续复用终端内容实现；自由工作台则继续使用自身的 `useFreeWorkbenchStore` 接线。

`FreeCompanionMenu` 也被文档工作台 Agent、PDF、Markdown 选区等多处使用，但它属于跨宿主的工作台 chrome，而不是网页或终端 surface。它可以作为后续独立小阶段治理，不能在网页/终端迁移中顺手混入。`FreePaneContextMenu`、`FreeLayoutManagerPopover`、`FreeTopPill` 等仍属于自由布局交互。

## 目标目录与命名规则

目标结构如下。目录名表达运行时边界，文件名表达组件能否脱离自由布局宿主复用。

```text
src/renderer/src/components/
├── free-workbench/
│   ├── runtime/
│   │   ├── FreePaneHost.tsx
│   │   ├── FreePanePool.tsx
│   │   ├── FreeSplitHandles.tsx
│   │   ├── FreePaneContextMenu.tsx
│   │   ├── FreeLayoutManagerPopover.tsx
│   │   └── useFreePaneDrag.ts
│   ├── chrome/
│   │   ├── FreeUnifiedBar.tsx
│   │   └── FreeTopPill.tsx
│   └── content/
│       ├── FreeAgentPaneContent.tsx
│       ├── FreeFilePaneContent.tsx
│       ├── FreeMindmapPaneContent.tsx
│       └── FreeWebPaneContent.tsx
│
├── pane-surfaces/
│   ├── web/
│   │   ├── WebTabView.tsx
│   │   ├── WebTabStrip.tsx
│   │   ├── useWebTabLRU.ts
│   │   ├── BrowserAddressBar.tsx
│   │   ├── browserAddressBarRegistry.ts
│   │   ├── useBrowserCommands.ts
│   │   ├── useBrowserZoom.ts
│   │   ├── BrowserPermissionPrompt.tsx
│   │   ├── webTabActions.ts
│   │   ├── webTabStoreContext.ts
│   │   ├── webTabUtils.ts
│   │   └── bookmarks/BrowserStartPage.tsx
│   └── terminal/
│       ├── TerminalPaneContent.tsx
│       ├── terminalHostContext.ts
│       └── bootCommandRegistry.ts
│
└── workbench/
    ├── panels/
    │   ├── KbBrowserPanelContent.tsx
    │   ├── KbBrowserSurface.tsx
    │   ├── KbTerminalPanelContent.tsx
    │   └── ...
    └── shared/                 # 后续单独评估
        └── CompanionMenu.tsx
```

并非所有文件必须在一次执行中到达最终路径。目录迁移完成前，允许使用旧路径兼容入口；兼容入口只能做 re-export，不能继续保留第二份实现。

命名规则如下：

| 名称 | 含义 | 处理方式 |
| --- | --- | --- |
| `FreeWorkbench`、`FreePane` | 自由布局模式、布局单元和其运行时 | 保留 `Free` |
| `FreeWorkbenchStore`、`FreePaneState`、`FreeWebTab` | 自由工作台状态或持久化/快照契约 | 保留 `Free`，不在本任务中改数据契约 |
| `FreeWebPaneContent` | 自由工作台浏览器面板组合壳 | 保留 `Free` |
| `FreeWebTabView` | 可由多个宿主使用的网页标签 surface | 改为 `WebTabView` |
| `FreeWebTabViewHandle` | 上述 surface 的命令式句柄 | 改为 `WebTabViewHandle` |
| `FreeWebTabStrip` | 可由多个宿主使用的网页标签条 | 改为 `WebTabStrip` |
| `FreeTerminalPaneContent` | 由 host adapter 驱动的终端内容 | 改为 `TerminalPaneContent` |
| `BrowserAddressBar`、`webTabUtils` | 本身已是中性名称 | 只迁移目录，不改名 |
| `FreeCompanionMenu` | 跨工作台的伴读目标菜单 | 后续单独评估改为 `CompanionMenu` |
| `KbBrowserPanelContent`、`KbTerminalPanelContent` | 文档工作台面板宿主 | 保留 `Kb`，不改成通用组件 |

`FreeWebTabNavState`、`FreeWebTab`、`FreeWebPaneState` 等类型是否保留 `Free`，按其来源判断：如果它们是自由工作台快照或跨宿主适配器使用的共享数据契约，则保留；只有纯 UI 组件名和 handle 名称中性化。不要为了统一名称修改持久化 JSON 字段、类型字段或 `FreePaneType`。

## 不变量与禁止事项

执行 Agent 必须把下面的内容视为阻断级约束：

- 不新增生产依赖，不引入新的状态管理框架、聊天运行时或 Webview 封装库。
- 不创建、切换或删除 Git 分支。
- 不使用 `git reset --hard`、`git checkout --`、stash 或其他方式覆盖当前用户已有改动。
- 修改前重新读取当前文件；当前工作区存在未提交改动时，以工作树现状作为基线。
- 不改变 `FreePaneType`、`FreePaneState`、`FreeWebTab`、`FreeTerminalPaneState` 和持久化键。
- 不改变 `freeWorkbenchStore` 的实例、selector、action、Provider 或 pane ID/key 空间。
- 不让共享 `pane-surfaces` 反向依赖 `FreeWorkbenchPage`、`FreePanePool` 或自由布局 store。
- 共享 Web/Terminal 组件必须通过 `WebTabStoreBinding`、`TerminalHostProvider` 等明确的宿主适配器获得状态和能力。
- 不改变 Webview 的 React 挂载树、稳定 key、portal 目标、LRU 温备/休眠逻辑、wcId 登记注销和 browser-use 可见性语义。
- 不把 Webview 节点在自由工作台和文档工作台之间 reparent；目录移动不等于运行时节点移动。
- 兼容入口只能 re-export；不能新旧路径各保留一份真实实现。
- 过程探针、截图、回放记录和临时报告全部放在 `scratch/`，不提交真实 Cookie、模型输出、凭据或用户数据。

如果某个文件同时包含自由布局专属逻辑和共享逻辑，先在原文件内用明确的 binding/host 参数划出边界，再迁移；不要为了目录整洁立即把它拆成多个抽象层。

## 分阶段执行步骤

### 阶段 0：盘点、冻结边界和建立基线

预计 0.5–1 个开发日，低风险。目标是得到可审计的迁移清单，不改业务行为。

1. 记录工作树状态。先执行 `git status --short`，把用户已有修改、未跟踪文件和本任务新增文件区分开。不要清理或重排这些文件。
2. 重新扫描 `src/renderer/src/components/free/` 下所有文件的静态 import、动态 `import()`、re-export、类型导出和字符串路径引用。至少覆盖 `src/renderer/src`、`src/main`、`src/preload`、`src/shared`、`src/services`、`scripts` 和 `docs`。
3. 给每个文件标记为 `free-only`、`shared-surface`、`shared-workbench-chrome` 或 `待确认`。分类依据是真实消费者，不是文件名。
4. 画出每个共享模块的入口和宿主：自由工作台、知识库侧边栏浏览器、编辑区网页标签、知识库终端，以及服务层注册/注销代码。
5. 在 `scratch/free-pane-governance/` 保存 `baseline-manifest.md`，记录扫描命令、文件分类、消费者列表、当前 Git 状态和本次治理不触碰的文件。

阶段 0 的完成条件是：所有计划移动文件都有消费者清单；所有包含 `Free` 的名称都有“保留或中性化”的理由；没有把动态路径和服务层类型引用遗漏在清单之外。

### 阶段 1：迁移共享 Web surface

预计 2–4 个开发日，收益最高，风险中等。优先执行这一阶段，因为网页标签和地址栏已经同时服务自由工作台与文档工作台。

#### 1. 建立目标实现和兼容入口

将共享实现移动到 `components/pane-surfaces/web/`，并按下表中性化 UI 实现名称：

| 旧实现 | 新实现 | 备注 |
| --- | --- | --- |
| `FreeWebTabView.tsx` | `WebTabView.tsx` | `FreeWebTabViewHandle` 同步改为 `WebTabViewHandle` |
| `FreeWebTabStrip.tsx` | `WebTabStrip.tsx` | `FreeWebTabStripProps` 同步改为 `WebTabStripProps` |
| `useWebTabLRU.ts` | `useWebTabLRU.ts` | 文件名已中性，不改 hook 名 |
| `BrowserAddressBar.tsx` | `BrowserAddressBar.tsx` | 只迁移目录 |
| `browserAddressBarRegistry.ts` | `browserAddressBarRegistry.ts` | 保留注册/注销身份语义 |
| `webTabActions.ts` | `webTabActions.ts` | 保留 action 与参数 |
| `webTabStoreContext.ts` | `webTabStoreContext.ts` | 保留 binding/provider 模型 |
| `webTabUtils.ts` | `webTabUtils.ts` | 保留 URL、domain 和 favicon 等纯函数 |
| `useBrowserCommands.ts` | `useBrowserCommands.ts` | 宿主能力仍通过 binding/handlers 注入 |
| `useBrowserZoom.ts` | `useBrowserZoom.ts` | 不改变缩放持久化字段 |
| `BrowserPermissionPrompt.tsx` | `BrowserPermissionPrompt.tsx` | 保留权限队列归属 |
| `bookmarks/BrowserStartPage.tsx` | `bookmarks/BrowserStartPage.tsx` | 只在确认两个宿主共同消费后移动 |

如果某个依赖文件只由 `FreeWebPaneContent` 使用，就先留在自由目录；如果它由 `KbBrowserSurface` 直接或间接使用，再纳入共享 Web surface。不要把整个 `free/web/` 子树整体搬迁。

旧路径如需保留，旧文件内容只能类似下面的兼容入口：

```ts
export { default } from '../../pane-surfaces/web/WebTabView'
export * from '../../pane-surfaces/web/WebTabView'
```

实际相对路径以文件位置为准。兼容入口不应增加逻辑、注册表、hook 或默认值。

#### 2. 更新消费者和类型引用

按阶段 0 的清单逐项更新：

- `FreeWebPaneContent` 使用新的 `WebTabView`、`WebTabStrip` 和 handle 类型，但保留自身 `FreeWebPaneContent` 名称及自由 store 接线。
- `KbBrowserSurface` 使用新的共享 Web surface，继续通过显式 `binding` 接入文档工作台 pane。
- `KbBrowserPanelContent` 使用新的 `WebTabStrip`。
- `WorkbenchTabBar` 只复用 `renderTabFaviconContent` 等标签条展示能力，不引入自由工作台 store。
- `workbenchWebTabStore`、`webviewResourceGovernor`、`browserUseBridge` 和其他服务层类型引用全部改到新路径。
- `CustomContextMenu`、书签/起始页、omnibox、权限提示等依赖按实际扫描结果更新。

搜索时同时检查 import、type-only import、动态 import、`React.lazy`、字符串路径、注释中的迁移说明和测试/探针。注释不参与编译，但过时路径会误导后续维护，应在阶段完成时同步修正。

#### 3. 保持 Webview 运行时不变

代码移动后必须逐项确认：

- `WebTabStoreBinding` 的 `reader/actions` 适配器模型不变；共享组件不能直接读取 `useFreeWorkbenchStore`。
- 自由工作台和文档工作台继续使用各自的 pane ID/key 空间，不能因为组件中性化而共用状态表。
- `FreeWebTab` 快照字段、URL、scrollY、标题、favicon、静音和导航状态的读取/写入语义不变。
- `useWebTabLRU` 的活跃、温备、休眠和真卸载数量不变。
- Webview 的稳定 key、挂载层级、portal 目标和 CSS 可见性控制不变。
- `wcId` 登记、注销、失活注销和 browser-use 目标解析不变；隐藏的编辑区网页不能继续被登记为可操作目标。
- 地址栏注册表仍按 pane/宿主身份注册，组件卸载时只注销自身控制对象，不能清空其他实例。

阶段 1 不做浏览器行为优化，不改导航、下载、权限、历史、书签或外链策略。只允许修正因路径/名称迁移产生的编译和引用问题。

### 阶段 2：中性化共享 Terminal surface

预计 1–2 个开发日，风险中等。网页迁移稳定后再执行。

1. 将 `FreeTerminalPaneContent.tsx` 的真实实现移动为 `pane-surfaces/terminal/TerminalPaneContent.tsx`。
2. 将 `FreeTerminalPaneContentProps` 改为 `TerminalPaneContentProps`，同步更新默认导出和所有消费者。
3. 将 `terminalHostContext.ts`、`bootCommandRegistry.ts` 迁移到同一共享 terminal 目录；其中 `bootCommandRegistry` 仍是启动命令的一次性交付注册表，不得改成持久化 tab 状态。
4. `KbTerminalPanelContent` 继续使用 `TerminalHostProvider`，通过 `createKbTerminalHost` 注入文档工作台的 tab、cwd、shell、Agent 入口和关闭确认能力。
5. 自由工作台继续通过原有 `useFreeWorkbenchStore` 和 `FreePaneHost` 传入自由宿主能力；不要把自由 store 直接塞进共享组件内部。
6. 如果旧路径保留兼容入口，旧文件只能 re-export `TerminalPaneContent`、props 类型和 context 导出，不得保留 `FreeTerminalPaneContentInner` 的副本。

终端迁移必须特别检查：PTY 创建/销毁、终端 tab、cwd、shell、OSC 标题、中键关闭、关闭确认、boot command 消费/释放以及 StrictMode 下的生命周期。目录迁移不能改变任何终端输入输出时序。

### 阶段 3：整理自由工作台专属目录

预计 1–2 个开发日，风险低。只在阶段 1、2 的共享 surface 运行稳定后执行。

按以下顺序移动自由专属文件：

1. 布局运行时：`FreePaneHost`、`FreePanePool`、`FreeSplitHandles`、`useFreePaneDrag`、`FreePaneContextMenu`、`FreeLayoutManagerPopover` 到 `free-workbench/runtime/`。
2. 自由 chrome：`FreeUnifiedBar`、`FreeTopPill` 到 `free-workbench/chrome/`。
3. 自由内容组合器：Agent、File、Mindmap 和 `FreeWebPaneContent` 到 `free-workbench/content/`，保留组件名称。
4. 自由专属的 `freePaneConstants.ts`、`freeCompanion.ts`、`openConversationInLayout.ts` 等辅助文件，按消费者归入 `runtime/`、`content/` 或自由工作台根目录；不要为了对称性新增空的 index 层。

更新 `FreeWorkbenchPage`、`Layout`、`CustomContextMenu` 和所有自由布局入口的 import。移动时不改变 React key、memo 边界、portal 槽位、`data-*` 钩子和 DOM 层级。特别检查 `FreePaneHost` 的稳定挂载层级，因为它负责保持 Webview 和面板实例不被重挂载。

这一阶段不要继续抽取新的通用组件。`FreeWebPaneContent` 内部如果仍然组合共享 `WebTabView`，这是正确边界：自由壳负责自由模式，网页 surface 负责多宿主网页内容。

### 阶段 3.5：可选的跨工作台 CompanionMenu 治理

这是独立可选项，预计 0.5–1.5 个开发日，不属于共享 Web/Terminal 迁移的必需部分。

在阶段 0 的消费者清单确认 `FreeCompanionMenu` 已被 Agent、PDF、Markdown 选区等多个文档工作台入口使用后，可以：

- 将真实实现移动到 `components/workbench/shared/CompanionMenu.tsx`。
- 将 `FreeCompanionMenuProps` 改为 `CompanionMenuProps`。
- 保留旧路径 re-export，待所有调用方、动态引用和视觉验收通过后删除。
- 保持伴读目标筛选、paneId 解析、菜单定位和跨宿主回调完全不变。

如果该菜单仍依赖自由工作台 store 或自由布局快捷键，先抽出宿主回调/目标列表适配器，再进行移动。不要把它放进 `pane-surfaces`，因为它不是 pane 内容 surface。

### 阶段 4：兼容入口清理

这是可选清理，预计 1–2 个开发日，风险来自遗漏外部消费者。只有在自由工作台、文档工作台侧边栏浏览器、编辑区网页标签和文档工作台终端都完成运行回归后才能执行。

删除兼容入口前，必须分别检查：

- `rg` 静态 import、type import 和 re-export 已全部指向新路径。
- 动态 `import()`、`React.lazy`、测试、服务层类型和脚本没有旧路径字符串。
- 包外或构建配置没有引用旧路径。
- 新旧名称没有同时被不同实现导出。
- `git diff --name-status` 确认旧文件的删除只对应本次迁移。

如果仍有消费者，继续保留 re-export。目录整洁的收益低于兼容性和可回退性，不能为了“旧路径归零”强行删除仍在使用的入口。

## 每个阶段的执行纪律

每个阶段按以下循环执行，不允许先把所有阶段改完再统一检查：

1. 重新读取目标文件和当前 import，确认没有被用户的新改动覆盖。
2. 只做当前阶段的移动、命名和引用更新。
3. 用 `rg` 检查旧路径、旧名称、动态 import 和重复实现。
4. 运行针对性类型检查或构建，修复当前阶段引入的问题。
5. 让独立审查者检查依赖方向和行为边界。
6. 由独立验收者执行对应宿主的桌面回归。
7. 记录阶段结果；若本项目需要提交，则按阶段使用独立 Conventional Commit，不能将 store 深拆、目录搬迁和行为修复混在同一提交。

文档、代码或配置文件发生新增、删除或修改后，必须按仓库规则执行 `python .memory/session_log.py`，记录 `--done` 以及 `--added/modified/removed`。过程文件放在 `scratch/`，不在 session log 中伪装成产品文件。

## 静态验收清单

### 路径与导出

- 旧路径引用已经归零，或只剩有明确用途的兼容 re-export。
- `WebTabView`、`WebTabStrip`、`WebTabViewHandle`、`TerminalPaneContent` 等新导出只有一份真实实现。
- `FreeWebPaneContent`、`FreePaneHost` 等自由工作台专属入口仍然存在，调用方不会被迫改成不准确的通用名称。
- `FreeWebTab`、`FreeWebPaneState`、`FreeTerminalPaneState` 等快照类型没有被无理由改名或改变结构。
- 没有遗漏 type-only import、动态 import、服务层导入、测试和文档中的旧路径。

### 依赖方向

- `pane-surfaces/web` 不 import `FreeWorkbenchPage`、`FreePanePool` 或自由布局 store。
- `pane-surfaces/terminal` 不直接 import `useFreeWorkbenchStore`。
- Web surface 只通过 `WebTabStoreBinding`、显式 props 和宿主 handlers 取得状态/能力。
- Terminal surface 只通过 `TerminalHostProvider` 或明确的 host props 取得状态/能力。
- 自由工作台组合器可以依赖 shared surface；shared surface 不能反向依赖自由组合器。
- 不存在循环依赖、双重注册、重复 listener 或旧实现与新实现同时执行。

### 构建检查

按仓库命令执行：

```text
pnpm run lint
npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false
npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false
pnpm run build
```

`pnpm run build` 不能替代两侧 TypeScript 检查。若某一步受环境阻塞，必须在阶段报告中写明命令、错误和最小等价验证，不得标记为完全通过。

## 双宿主运行验收

目录治理的通过条件是同一份 shared surface 在两个宿主下都能工作。运行验收必须在整页 reload 后执行，不能只依据 HMR 后的陈旧状态。

| 能力 | 自由工作台 | 文档工作台 |
| --- | --- | --- |
| 网页 surface | 创建/关闭 pane、标签切换、拖拽排序、地址栏、缩放、起始页 | 侧边浏览器面板、编辑区网页标签、标签条/编辑区宿主差异 |
| Webview 生命周期 | 活跃/温备/休眠/唤醒，回切不丢 URL、scrollY、favicon、静音 | 侧边栏与编辑区的 surfaceVisible、隐藏时不登记 browser-use |
| Webview 身份 | pane/tab key 稳定，切换不出现 guest 重载 | pane binding 不误读自由 store，wcId 映射对应当前标签 |
| 浏览器交互 | Ctrl+T/W/Tab、前进后退、刷新/停止、权限提示 | 编辑区 MRU、关闭/锚定语义、侧边栏快捷键和权限提示 |
| 终端 | 多标签、PTY、cwd、shell、OSC 标题、关闭确认 | `KbTerminalPanelContent` 的 host adapter、工作区和关闭确认 |
| 自由布局 | 拆分、预设、面板拖拽、关闭/重建、最大化 | 不适用；不得因 shared surface 改动而影响文档工作台布局 |

网页验收必须额外检查登录态、favicon、加载态、发声态、下载和 browser-use 目标登记。终端验收必须检查 PTY 退出、子进程关闭确认、boot command 只消费一次以及切换 tab 后输出不串台。

如果可以使用现有 CDP/开发态诊断，建议给 Webview DOM 和 wcId 记录临时身份标记，在切换、隐藏、唤醒和宿主切换后验证同一 tab 的身份关系。不能把“页面还能显示”当成 guest 没有重载的证据。

## 独立审查与回归安排

每个共享迁移阶段至少安排两名独立角色：

1. 静态审查者：只检查文件归类、命名理由、依赖方向、binding/host adapter、导出兼容性、旧路径清理和重复实现。
2. 运行验收者：在 Electron 桌面环境分别从自由工作台和文档工作台入口执行网页、终端和宿主切换链路。

运行验收者不能只打开页面检查首屏，至少要执行一次完整的“创建 → 操作 → 隐藏/切换 → 唤醒 → 关闭 → 重建”链路。Webview 相关改动还要记录是否发生 guest reload、wcId 变化是否符合预期、browser-use 是否在隐藏页面上错误登记。

独立审查发现问题时，先修当前阶段的边界或迁移错误，再重新执行该阶段验收。不要以“后续阶段会整理”掩盖当前阶段已经存在的循环依赖、重复实现或宿主串扰。

## 回滚策略

回滚以阶段为单位：

- 阶段 1 出现 Webview、LRU、browser-use 或地址栏注册回归时，先恢复共享 Web 的路径迁移，保留阶段 0 的清单；不要回退用户原有业务修改。
- 阶段 2 出现 PTY、boot command 或关闭确认回归时，只回退 Terminal surface 的中性化和路径移动。
- 阶段 3 出现自由 pane 挂载、portal、拖拽或布局预设回归时，只回退自由目录移动，不回退已经验证通过的 shared surface。
- 阶段 4 删除兼容入口后发现遗漏时，优先恢复对应 re-export，不复制实现。

如果当前工作树无法形成清晰的阶段性 diff，就停止物理搬迁，先完成不改变路径的 import/边界审计或纯类型整理。不要为了完成目录树而把用户已有行为修复和治理重构混成一个无法判断的补丁。

## 完成标准

本任务只有同时满足以下条件才算完成：

- 共享 Web/Terminal surface 已按真实消费者归类，目录不再暗示它们只属于自由工作台。
- 自由工作台运行时、chrome 和 pane 内容组合器仍有清晰的 `free-workbench` 边界。
- 新旧命名没有重复实现，旧路径兼容入口的用途清楚且可删除。
- `FreePaneType`、快照结构、持久化键、store 实例、Webview 挂载树和 host adapter 行为没有变化。
- 静态 import、动态 import、类型引用、服务层注册和测试引用均已核对。
- lint、两侧类型检查和 build 通过。
- 自由工作台、文档工作台侧边浏览器、编辑区网页标签和文档工作台终端完成运行验收。
- 至少一名独立审查者和一名独立运行验收者给出通过结论。
- `python .memory/session_log.py` 已记录本次新增文档、索引修改和关键决策。

只要存在 Webview guest 重载、wcId 错绑、终端 PTY 泄漏、共享组件误读自由 store、旧配置结构变化或未解释的行为差异，就不能以“只是移动文件”为理由放行。

