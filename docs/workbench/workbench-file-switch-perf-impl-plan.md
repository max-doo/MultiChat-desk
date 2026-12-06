> Created: 2026-12-06 11:55 (+08:00)

# 文档工作台文件切换性能优化实施方案

## 目标与结论

文档工作台（`productMode: 'workbench'`，即 legacy 三栏工作台）在切换文件时偶有卡顿。本方案基于生产构建的实测数据和 CPU 性能分析，给出可以直接按步骤执行的优化计划，重点覆盖三类场景：长 Markdown 文档、非 Markdown 格式（drawio、docx、pptx、xlsx、HTML）之间的切换，以及包含大量双向链接的文档。

10 倍提升在多数场景可以做到，但第一次冷打开一篇普通 Markdown 做不到，具体分为四种情况：

- **切回最近打开过的标签：可达 10 倍以上。** 现在每次切换都会销毁并重建编辑器或预览组件；改为保活最近几个标签后，切回只需要一次重新排版，耗时约 10–40 ms。
- **drawio：可达 10 倍以上。** 当前切换要等远程编辑器加载甚至 10 秒超时；改成先显示本地预览后，首帧可以压到 0.6 秒以内。
- **长文档与双链密集文档：可达 5–10 倍。** 这两类的耗时主要来自平方级开销（每个节点都触发一次强制排版，每个双链都复制一次登记表），消除后耗时回到线性增长。
- **普通 Markdown 第一次打开：约 2 倍。** 构建 DOM 和首次排版的开销省不掉，只能去掉其中的重复排版和附带计算。

方案分三个阶段，按收益和风险排序：阶段一消除切换路径上的平方级和重复开销，属于局部改动、风险低；阶段二引入标签保活，是这次 10 倍目标的主体，改动面最大；阶段三根据阶段一之后的复测结果调整长文档自动切换到源码模式的阈值。

## 现状基线

以下数据来自 `pnpm run build` 之后的生产构建，用 Chrome DevTools Protocol 点击文件树触发切换，计时从点击开始，到页面完成绘制为止。测量时机器有 25–30% 的后台 CPU 占用，同一项重复测量会有约 1.5 倍波动，所以对比时一律取多轮中位数。

| 场景 | 打开耗时 | 离开耗时（销毁旧视图） | 备注 |
|---|---:|---:|---|
| 普通 Markdown（57 块 / 2.1k DOM 节点） | ~95 ms | +100 ms 左右 | 整次切换是一个同步长任务 |
| 普通 Markdown（549 块 / 9.6k 节点，125 KB） | ~420 ms | +250 ms 左右 | |
| 长文档：纯文字 0.75 MB（3250 块） | 0.75 s | — | |
| 长文档：混合内容 0.25 MB（1872 块） | 1.6 s | — | 混合内容含大量代码块和表格 |
| 长文档：混合内容 0.75 MB（5580 块 / 61k 节点） | 9–10 s | +1.4 s | 最长单个任务 8.7 s |
| 长文档：混合内容 1.5 MB | 34 s | — | 最长单个任务 32.8 s |
| 双链密集（301 块，1200 个双链，150 篇反链笔记） | 0.8–0.9 s | +0.4–0.5 s | |
| drawio（小图和 1200 个图元的大图） | 10–12 s | — | 远程编辑器加载或超时 |
| docx（regression / cover-textboxes） | 主线程卡住 0.17–0.4 s / 0.8–2.0 s | +0.2–0.56 s | genoffice 分页排版 |
| xlsx（4 MB） | 1.4–2.2 s | — | Worker 解析 |
| pptx | 0.1–0.23 s | — | |
| csv（700 KB） | 13–67 ms，另卡住 60–170 ms | — | |
| HTML 原型 | 0.18–0.58 s | — | iframe 加载 |
| 从任一格式切回小 Markdown | 0.1–0.28 s | — | 每次重建编辑器 |

连续 4 轮循环切换 7 个文件，每轮堆内存只增加约 0.3 MB，DOM 节点数和事件监听数稳定，没有内存泄漏。

同一份 0.75 MB 混合文档的耗时，比知识库中 2026-12-03 的基准（5.6k 块约 2.2 s）高出 4 倍。差别在于这次的语料代码块很密集，而下文第 3 条根因的开销正是与代码块数量成正比的。

## 根因

根因按影响大小排列，每一条都有 CPU 性能分析记录支撑（记录文件见附录）。

1. **每次切换都销毁并重建编辑器或预览组件。**
   - Markdown 编辑器在 `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx` 中以 `useCreateBlockNote(..., [activeFilePath])` 创建，换文件就整体重建。之后还要依次执行 `replaceDocumentBlocks`、`snapshotDoc`（对整份文档做 JSON 深拷贝）、`assignBindingKeys` 和 `createFidelitySession`。
   - 其他格式在 `WorkbenchEditor.tsx` 中都以 `key={activeFilePath}` 渲染，换文件就整体重新挂载：docx 要重新分页，xlsx 和 pptx 要重新解析，drawio 的 iframe 要重新加载。
   - 在开发态的性能分析里，销毁旧编辑器约占 19%，创建并挂载新编辑器约占 14%，载入文档约占 21%。

2. **销毁 ProseMirror 视图时，会在仍挂在页面上的 DOM 上逐个移除装饰属性。**
   - `EditorView.destroy()` 在已挂载状态下，会先执行 `docView.update(doc, [], viewDecorations)` 撤掉所有外层装饰（代码高亮、折叠、批注等），然后才清空 DOM。每一次属性移除都触发样式失效。
   - 这一步在普通切换中占 28%；离开 0.75 MB 文档时约 1.8 s，离开双链密集文档时约 551 ms。
   - `bnTheme.css` 中有 24 条 `:has()` 规则（全局共 96 条），很可能放大了样式失效的开销。删除这些规则做过一次对照测试，但受噪声影响没有得出结论，目前只是推测。

3. **读布局与写 DOM 交替进行，长文档因此出现平方级耗时。** 每读一次布局都会强制浏览器重新排版一次，而每次排版的范围是整篇文档，所以总开销是"节点数 × 文档规模"。主要有四处：
   - **`@tiptap/react@3.35.1` 的 `ReactNodeViewRenderer`。** 每个带内容的 React 节点视图挂载时，`nodeViewContentRef` 都会调用 `captureDOMSelection`，读取 `selection.rangeCount`，而这次读取会强制排版（已用微基准确认）。0.75 MB 混合文档上合计约 3.5 s。
   - **代码块的换行行号槽。** `markdown/nodes/codeBlock.tsx` 中每个代码块都有一个 `useLayoutEffect` 执行 `measure`：先用 `doc.descendants` 扫描全文定位本块，再逐行调用 `coordsAtPos` 和 `getBoundingClientRect`。0.75 MB 混合文档上合计约 3.5 s。单独关闭自动换行后总耗时并没有下降，开销转移到了其他强制排版点上，所以几处必须一起修。
   - **ProseMirror `updateState` 中的 `readRange`。** 这是每次切换中的一次首次排版，约占普通切换的 25%，本身省不掉，但不能让它和后续的 DOM 写入交替发生。
   - **其他组件。** `WorkbenchTocRail` 的 `updateActive` 在 effect 中同步读取布局（约 5%，双链文档上 483 ms）；`WorkbenchStatusPill` 的字数统计和 `WorkbenchTabBar` 的布局 effect 也有少量开销。

4. **双链节点的开销随数量平方增长。** 双链是用 `createReactInlineContentSpec` 定义的 React 行内节点视图（`markdown/nodes/wikiLinkInline.tsx`），存在两个问题：
   - BlockNote/tiptap 的 portal 登记表每注册或移除一个节点视图，都会复制整个对象（`{...t2}`）并通知所有订阅者。1200 个双链在这一步要花 782 ms。
   - 每个 `WikiLinkRender` 还会单独订阅 store 中的 `fileTree`。

5. **链接关系面板在每次内容变化时重算。** `WorkbenchLinkRelationsPanel` 在 `activeFileContent` 每次变化时都会重新提取出链（打字时也会），反链计算的复杂度与链接总数成正比。影响较小。

6. **drawio 默认进入编辑模式，并依赖远程编辑器。**
   - `WorkbenchDrawioPreview.tsx` 在文件切换后调用 `enterEdit`，加载 `https://embed.diagrams.net` 的编辑器 iframe。这一行为来自提交 539a7600，是「drawio 编辑即预览」的既定设计。
   - 编辑器加载期间，本地预览层被设为 `invisible`；10 秒内编辑器没有就绪，就退回预览并提示「编辑器需要联网，已切换到预览」。
   - 实测仅 embed.diagrams.net 的 HTML 就要约 2.6 s。本地查看器 `viewer-static.min.js`（5.3 MB）也是每次切换重新加载。

7. **`openFile` 在渲染新文件之前串行等待多个异步步骤**，依次是离开确认、同步刷写、批注刷写、保存和 `readFile` IPC。没有改动时这些步骤都很快，影响较小。

8. **渲染主包体积过大。** 主包 `index-*.js` 有 18.7 MB，全部同步加载。主要影响启动和首次使用，与切换卡顿关系不大。

## 目标值

全部目标都在同一套基准环境（见「基准测试方法」）下取中位数验收。

| 场景 | 基线 | 目标 | 主要由哪一阶段达成 |
|---|---:|---:|---|
| 切回最近打开过的 Markdown 标签 | 95–420 ms | ≤ 40 ms | 阶段二 |
| 切回最近打开过的 docx / xlsx / pptx / HTML 标签 | 0.1–2.2 s | ≤ 50 ms | 阶段二 |
| drawio 切换，首帧可见 | 10–12 s | ≤ 600 ms | 阶段一 |
| 双链密集文档冷打开 / 离开 | 0.8–0.9 s / 0.5 s | ≤ 200 ms / ≤ 80 ms | 阶段一 |
| 混合内容 0.75 MB 冷打开 / 离开 | 9–10 s / 1.4 s | ≤ 2.5 s / ≤ 150 ms | 阶段一 |
| 混合内容 1.5 MB 打开 | 34 s | 默认进入源码模式且 ≤ 1 s；手动切到预览 ≤ 6 s | 阶段一、阶段三 |
| 普通 Markdown 冷打开（549 块） | ~420 ms | ≤ 220 ms | 阶段一 |
| 内存 | — | 保活 4 个标签后，渲染进程堆内存增量 ≤ 150 MB；4 轮循环无持续增长 | 阶段二 |

## 执行前置条件

开始改代码之前，以下五项必须全部满足；任何一项不满足，都先停下来向用户确认。

1. **编辑区网页标签工作线已经提交。** 当前工作区里有另一条工作线（`docs/workbench/workbench-editor-browser-tab-impl-plan.md`）尚未提交的改动，涉及 `WorkbenchEditor.tsx`、`WorkbenchTabBar.tsx` 和 `workbenchStore.ts`，与阶段二的改动区域重叠。等那条工作线提交以后，再以它的提交为基点开始本方案，以免冲突。
2. **用户同意新建 worktree。** 新建 worktree 需要建分支（建议命名 `codex/workbench-switch-perf`）。按仓库规则，建分支必须得到用户明确同意。
3. **用户批准给依赖打补丁。** 阶段一第 2 项需要用 `pnpm patch` 修改 `@tiptap/react`，会写入 `package.json` 的 `pnpm.patchedDependencies` 并新增 `patches/` 目录，必须先获得批准。未获批准时跳过这一项，并在结果中注明它对长文档目标的影响。
4. **先读知识库的相关章节。** 先读 `.memory/INDEX.md`，按路由只读 `.memory/KNOWLEDGE.md` 中 `tiptap-migration` 和 `large-doc-perf` 对应的章节。其中三条约束会直接影响实施：编辑器内的视图态投影必须走 ProseMirror 装饰通道，禁止在 update/onChange 链路里直接 `setAttribute`；逐批 `insertBlocks` 是 O(n²) 反模式；`content-visibility: auto` 已经实测为负收益。
5. **先复测一遍基线。** 在新 worktree 上建好基准环境，复测一次基线并保存结果，此后所有对比都以这次复测为准。

## 基准测试方法

基准脚本和测试语料都在主工作区的 `scratch/` 目录下。这个目录不进 git，新 worktree 里没有，需要复制过去：

```powershell
$wt = '<新 worktree 路径>'
Copy-Item D:\Project\MultiChat-desk\scratch\perf-bench "$wt\scratch\perf-bench" -Recurse
Copy-Item D:\Project\MultiChat-desk\scratch\perf-ws "$wt\scratch\perf-ws" -Recurse
```

启动生产构建的独立实例。`MULTIDECK_INSTANCE` 会把 userData 重定向到 `%APPDATA%\multideck-dev\instance-perf`，不影响用户自己的数据：

```powershell
pnpm run build
$env:MULTIDECK_INSTANCE = 'perf'
$env:MULTIDECK_DEBUG_PORT = '9341'
pnpm exec electron-vite preview --skipBuild -- --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding
```

第一次启动时，手动进入文档工作台，打开工作区 `scratch/perf-ws`，并保持窗口可见。生产构建里没有 `__workbenchStore`，脚本是通过点击 `[data-file-node]` 来切换文件的。

测量命令如下，参数依次为基准文件、目标文件列表（JSON）、轮数，以及可选的性能分析记录名：

```powershell
node scratch/perf-bench/switch5.mjs "USER_GUIDE.md" '["bench/links-heavy.md","bench/mixed-0_25mb.md","bench/regression.docx","bench/large.xlsx","bench/sample.pptx","bench/small.drawio","prototypes/<任一>.html"]' 3
node scratch/perf-bench/switch4.mjs "USER_GUIDE.md" '["bench/mixed-0_75mb.md","workbench/workbench-unified-notes-annotation-design.md"]' 3
```

- **`switch5.mjs`：** 通用就绪判定，适用于所有格式。依据是加载指示器消失、iframe 触发 load、drawio 发出 loaded 消息。输出 `firstFrame`、`ready`、`blocked`（长任务总时长）、`maxLong` 和 `leave`（切回基准文件的开销）。
- **`switch4.mjs`：** 以 `workbench:markdown-imported` 事件为就绪标志，专门测 Markdown。
- **`analyze.mjs`、`callers.mjs`、`incl.mjs`：** 分析 `.cpuprofile` 文件，其中 `callers.mjs` 通过环境变量 `PROF` 指定要分析的记录。
- **`leak.mjs`：** 循环切换，检查堆内存、DOM 节点数和事件监听数。

阶段二上线后，"基准文件 ↔ 目标文件"这样的来回切换从第二轮起会命中保活缓存，测到的是热切换。因此需要给 `switch5.mjs` 增加一个 `cold` 模式：依次切换数量超过缓存上限的不同文件，保证每次都是冷打开。热切换和冷打开要分开记录。

每次测量至少跑 3 轮，取中位数。结果写到 `scratch/perf-bench/results-<阶段>.md`。测完后只结束 ExecutablePath 位于本 worktree `node_modules` 下的 node 和 electron 进程，不要结束用户安装的 `D:\Program Files\MultiDeck`。

## 阶段一：消除切换中的平方级与重复开销

阶段一的各项相互独立，可以分别提交、分别测量。建议按下面的顺序实施，每完成一项就对相应语料复测一次，确认收益后再进行下一项。

### 1.1 销毁编辑器前先把视图 DOM 从页面摘下

**问题：** 根因 2。ProseMirror 销毁时，在仍挂在页面上的 DOM 上逐个撤销装饰，每次都触发样式失效。

**改动：** 在 `MarkdownEditor.tsx` 中增加一个依赖 `[editor]` 的 `useLayoutEffect`，在它的清理函数里把 `editor.prosemirrorView.dom` 从父节点上移除。这样之后 tiptap 执行销毁时，所有属性操作都发生在脱离文档的节点上，不会再触发样式失效和排版。

```ts
useLayoutEffect(() => {
  return () => {
    const dom = (editor as unknown as { prosemirrorView?: { dom?: HTMLElement } }).prosemirrorView?.dom
    dom?.parentNode?.removeChild(dom)
  }
}, [editor])
```

**必须验证的时序：** 摘下 DOM 的动作必须发生在 `EditorView.destroy()` 之前。React 18 卸载组件树时，会先执行父组件的 layout 清理，再进入子组件，所以离开 Markdown 类别时这个顺序成立。但同一组件内 `editor` 换实例时，清理顺序取决于 BlockNote 在哪类 effect 里卸载编辑器，需要实测确认。验证方法是：在开发态临时给 `EditorView.prototype.destroy` 包一层，打印 `this.dom.isConnected`；在"同类别切换"和"切到其他类别"两种路径下，都必须打印 `false`。如果同类别切换打印 `true`，就改为在文件切换的提交阶段之前摘下：在 `useCreateBlockNote` 的上一层用 ref 记住旧编辑器，在新 editor 生效的同一次渲染之前处理。验证完后删除这层临时包装。

**验收：** 离开 0.75 MB 混合文档 ≤ 150 ms；离开双链密集文档 ≤ 80 ms；`npx vitest run -c vitest.config.markdown.ts` 通过。

### 1.2 给 `@tiptap/react` 打补丁：已脱离文档的节点不读取选区（需批准）

**问题：** 根因 3 的第一处。每个带内容的 React 节点视图第一次挂载时，`captureDOMSelection(this.contentDOMElement)` 都会读取 `selection.rangeCount`，从而强制排版。而此时 `contentDOMElement` 刚刚创建、还没有挂到页面上，选区不可能落在它里面，这次读取完全没有意义。

**改动：** 执行 `pnpm patch @tiptap/react@3.35.1`，在 `dist/index.js` 的 `captureDOMSelection` 函数开头加上一行：

```js
if (!element.isConnected) return null;
```

然后执行 `pnpm patch-commit`，生成补丁文件和 `package.json` 中的 `pnpm.patchedDependencies` 条目。需要确认 `dist` 下其他入口文件（如果有 cjs 版本）是否需要同样处理，以构建实际引用的那个入口为准。

**为什么语义安全：** 如果元素不在文档中，选区一定不可能落在它内部，原函数在后面的 `element.contains(anchorNode)` 检查里也会返回 `null`。这行改动只是把结论提前得出，跳过了中间那次读取。

**验证：** 在开发态给 `captureDOMSelection` 临时计数。打开 0.75 MB 混合文档时，实际走到 `rangeCount` 的次数应该接近 0；同时，在代码块内输入、拖拽代码块、撤销和重做时，光标位置都保持正确。

**验收：** 结合 1.3 一起测，见 1.3 的验收标准。

### 1.3 代码块行号测量：统一调度、只测可见块、不扫描全文

**问题：** 根因 3 的第二处。`codeBlock.tsx` 中每个代码块各自在 `useLayoutEffect` 里同步测量，并用 `doc.descendants` 扫描全文来定位本块。N 个代码块就是 N 次全文扫描加 N 次强制排版。

**改动分四点：**

- **定位改用 DOM 映射：** 用 `view.posAtDOM(contentDOM, 0)` 取本块文本的起始位置，代替 `descendants` 扫描。它的开销只与节点深度有关，而且不需要排版。
- **新增共享测量调度器：** 在 `markdown/nodes/` 下新增一个小模块，例如 `codeGutterScheduler.ts`。各代码块在 effect 中只做登记，表示"本块需要测量"；调度器在下一帧（`requestAnimationFrame`）里集中处理：先对所有待测块一次性读完布局，再统一调用各块的 `setGutterGeometry`。整次切换只会发生一次强制排版。
- **只测进入视口的块：** 每个代码块挂一个 `IntersectionObserver`（也可以由调度器共享一个），只有进入视口附近（`rootMargin` 约一屏）的块才登记测量。未测量的块使用现有的未测量行号槽（`measured` 为 false 的分支），视觉上只是折行时行号还没有对齐，滚动到附近后会补测。
- **保留现有的宽度判定：** `ResizeObserver` 只在宽度变化时重测的逻辑保持不变（防止 2026-12-03 实证过的自激循环），但宽度变化后也改为向调度器登记，不再同步测量。

**验收：** 打开 0.75 MB 混合文档 ≤ 2.5 s（与 1.1、1.2 合计）。代码块在自动换行模式下，行号与折行后的各行对齐；窗口缩放、侧栏拖动后会重新对齐；Mermaid 预览态不受影响；`npx vitest run -c vitest.config.markdown.ts` 通过（其中包括 `codeBlockMermaid.test.ts`）。

### 1.4 双链改为原生 DOM 行内节点

**问题：** 根因 4。React 行内节点视图的 portal 登记开销随数量平方增长，而且每个节点都单独订阅了 `fileTree`。

**改动：**

- **改写节点定义：** 把 `nodes/wikiLinkInline.tsx` 中的 `wikiLinkInlineSpec` 改为用 `@blocknote/core` 的 `createInlineContentSpec` 定义，`render` 直接返回 DOM。`core/irBlockNote.ts` 中已有无头测试用的原生 wikiLink 定义可以参考。配置（`wikiLinkConfig`）、序列化和点击行为保持不变；点击仍由 `plugins/wikiLinkTypeahead.tsx` 通过事件委托处理，所需的 `data-inline-content-props` 等数据属性必须保留。
- **按现有 class 拼装芯片：** 芯片的 DOM 结构和 class 照搬 `WorkbenchFileChip` 的 inline 变体，确保视觉一致。文件类型图标按"图标种类"（由扩展名或 `.mindmap.md` 规则决定）用 `renderToStaticMarkup` 生成一次后缓存为字符串，之后每个节点直接克隆，不会为每个双链挂载一个 React 根节点。
- **解析一次性完成：** 渲染时用 pane store 的 `getState().fileTree` 调用 `resolveWikiLinkTargetFromTree` 完成解析，不再订阅 store。pane store 的获取方式要和现有的 `getPasteContext` 一致，即惰性读取当前 pane。
- **缺失状态走装饰通道：** 目标文件不存在时显示缺失态，这个状态由一个 ProseMirror 插件维护。插件只为缺失的链接生成 `Decoration.node`，加上缺失态的 class 和 title，因为正常文档里缺失的链接很少。`fileTree` 变化时，用一个只带 meta 的事务通知插件重算。这样做符合知识库"视图态投影走装饰通道"的约束。如果某个链接从缺失变为存在，它的类型图标也需要更新，为此插件的装饰里带一个解析签名属性，签名变化时 ProseMirror 会只重建这一个节点。

**验收：**

- **性能：** 双链密集文档冷打开 ≤ 200 ms，离开 ≤ 80 ms。
- **功能：** 点击能打开目标文件；目标不存在时显示缺失态；新建目标文件后，芯片在不重新打开文档的情况下变为正常态；删除或重命名目标文件后变为缺失态；键入 `[[` 的补全仍然正常。
- **测试：** markdown vitest 全部通过，序列化结果不变。

### 1.5 目录、字数、链接关系延后计算

**问题：** 根因 3 的其他组件部分和根因 5。这些计算都挤在切换的同步过程里。

**改动：**

- **`WorkbenchTocRail.tsx`：** effect 中第一次调用 `updateActive()` 时不再同步执行，改为通过已有的 `requestAnimationFrame` 路径调度。
- **`WorkbenchStatusPill.tsx`：** 初始状态不再在渲染时同步执行 `computeStats`。文件切换后，用 `requestIdleCallback` 计算（加 200 ms 超时兜底），计算完成之前沿用占位显示，现有的防抖逻辑保持不变。
- **`WorkbenchLinkRelationsPanel.tsx`：** 出链改为只在文件路径变化，或内容停止变化 500 ms 之后才重算；反链只依赖 `fileTree` 和链接索引，不跟随正文变化重算。

**验收：** 普通 Markdown（549 块）冷打开 ≤ 220 ms（与 1.1、1.2 合计）。切换后目录高亮、字数和链接关系都能在 300 ms 内显示正确值。

### 1.6 drawio 先显示本地预览，编辑器在后台加载

**问题：** 根因 6。「编辑即预览」是 539a7600 的既定设计，本方案不改变"打开即可编辑"的行为，只解决编辑器加载期间页面一片空白的问题。

**改动（必做）：** 在 `WorkbenchDrawioPreview.tsx` 中：

- **预览层改为立即可见：** 本地预览层不再因为 `editing` 为真就加上 `invisible`，与编辑器并行加载，先出图。
- **编辑器层就绪后再显现：** 编辑器 iframe 叠在预览层之上，就绪前保持 `opacity-0 pointer-events-none`。收到 embed 协议的 `init` 并完成 `load` 之后，再切换为可见可交互。
- **保留超时兜底：** 10 秒超时退回预览的逻辑保留。因为此时用户已经能看到预览，超时后只需要停止显现编辑器层。提示文案沿用现有的「编辑器需要联网，已切换到预览」，不新增文字。
- **确认导出和撤销不受影响：** 导出、撤销和快照撤销都依赖 `frameReadyRef` 和编辑器的消息通道，需要确认在两层并行加载时仍然以正确的那个层为准。

**改动（条件项）：** 完成必做项和阶段二之后，复测"从一个 drawio 文件切到另一个 drawio 文件"的场景。如果从点击到编辑器就绪仍然超过 1.5 s，再做下面这项：在 `WorkbenchEditor` 层为每个 pane 放置一个常驻的 embed 编辑器 iframe，换文件时通过 `{action:'load', xml}` 消息加载新图，不再重新加载 iframe。现有代码在快照撤销中已经在用这条消息。iframe 不能在 DOM 中移动位置，否则会重新加载，所以它要渲染在固定位置，再按 drawio 内容区的尺寸进行绝对定位覆盖。复杂度较高，没有测量依据就不做。

**验收：** drawio 切换后首帧可见 ≤ 600 ms。在线环境下编辑器就绪后能编辑、保存、撤销、导出；断网时预览正常显示，10 秒后编辑器层不再显现，并出现现有提示。

### 1.7 `:has()` 规则对照测试（调查项）

1.1 到 1.5 完成之后，交替执行 A/B 两组测试，每组 5 轮，交替进行以抵消后台负载的波动。A 组为当前构建；B 组是把 `bnTheme.css` 中那 24 条 `:has()` 规则临时注释掉的构建。语料使用双链密集文档和 0.25 MB 混合文档，同时看打开和离开的耗时。

- **如果 B 组在打开或离开上快 15% 以上：** 把这些规则改写为基于 class 或属性的选择器。所需的 class 应由 ProseMirror 装饰或块属性产生，不能在 update 链路里直接写 DOM。
- **否则：** 放弃这一项，并在结果文件中记录结论。

### 阶段一完成后的复测

用全部语料完整复测一遍，结果写入 `results-phase1.md`，并逐项对照上文的目标值。阶段三的阈值决策依赖这份数据。

## 阶段二：标签保活

### 设计

阶段二的目标是：切回最近打开过的标签时不再重建，直接显示。要做到这一点，有一个结构性难题：workbench store 是"单活动文件"模型，`activeFilePath`、`activeFileContent` 等字段始终指向当前文件。隐藏起来的编辑器如果继续读这些字段，就会看到别的文件的数据。

解决办法是利用现有的 pane store Context（`store/workbenchPaneContext.tsx`）。工作台组件都通过 `useWorkbenchStore(selector)` 读取 store，而这个 hook 会按 Context 路由到所属 pane 的 store 实例。所以，只要给每个保活的文件视图套一层"门控 store"，组件代码基本不用改：

- **当前文件的视图：** 门控 store 直接透传真实 store 的状态和通知。
- **被隐藏的视图：** 门控 store 冻结在该文件最后一次处于活动状态时的那份状态快照上，并且不再转发通知。隐藏视图因此不会重新渲染，也看不到别的文件的数据。
- **重新激活时：** 恢复透传，并通知一次。这时 `openFile` 已经从磁盘重新读取了内容，组件会走各自现有的"同一实例内容更新"路径。

冻结点的捕获方法是：门控 store 在创建时，对真实 store 建立唯一一个订阅。zustand 的监听回调同时提供 `(state, prevState)`。当 `prevState` 属于本文件、`state` 不再属于本文件时，就把 `prevState` 记为冻结快照。`openFile` 是用一次 `set` 同时写入新文件的全部字段，所以冻结快照里不会混入新文件的数据。

"属于本文件"的判定条件，要和 `WorkbenchEditor` 实际决定显示哪个文件的条件保持一致。现在是 `state.activeFilePath === filePath`。网页标签工作线合入后，如果编辑区会出现"网页标签处于活动状态、但 `activeFilePath` 仍然保留上一个文件"的情况，判定条件就必须同时检查 `activeTabPath`。实施时要以合入后的代码为准。

### 2.1 门控 store 与活动状态 hook

在 `store/workbenchPaneContext.tsx` 中新增以下内容：

```ts
export interface SurfaceStoreApi extends WorkbenchPaneStoreApi {
  /** 真实 pane store；凡是把 store api 当作 pane 身份使用的地方，都要用这个对象 */
  readonly realApi: WorkbenchPaneStoreApi
  readonly filePath: string
}

export function createSurfaceStoreApi(realApi: WorkbenchPaneStoreApi, filePath: string): SurfaceStoreApi
export function WorkbenchSurfaceProvider(props: { api: SurfaceStoreApi; children: ReactNode }): JSX.Element
/** 当前组件所在的文件视图是否处于活动状态；不在任何保活视图中时恒为 true */
export function useSurfaceActive(): boolean
/** 把 store api 还原为真实 pane store（不是门控 store 时原样返回） */
export function resolveRealPaneApi(api: WorkbenchPaneStoreApi): WorkbenchPaneStoreApi
```

实现要点：

- **`getState()`：** 活动时返回真实状态，隐藏时返回冻结快照。冻结快照的引用必须保持稳定，满足 `useSyncExternalStore` 的要求。
- **`subscribe(listener)`：** 活动时转发；隐藏时吞掉通知；从隐藏变为活动时，统一通知一次。
- **`setState`：** 直接透传给真实 store。只有当前文件的视图会产生写入，开发态下如果在隐藏状态收到写入，打印警告方便排查。
- **`getInitialState`：** 同样透传给真实 store。
- **`useSurfaceActive`：** 通过一个独立的 Context 提供活动状态，由 `WorkbenchEditor` 计算后传入，不要从门控 store 里反推，以免多一次订阅。

### 2.2 按 pane 身份使用 store 的地方改为真实 store

凡是把 store api 对象当作"pane 身份"使用的地方，都要改为 `resolveRealPaneApi(api)`。已知的有以下几处：

- **`markdown/kernelRegistry.ts`：** 按 pane 分键，详见 2.4。
- **pane 注册表：** `getWorkbenchPaneStore` 等相关查找。
- **全文检索：** 用 `rg -n "useWorkbenchPaneStoreApi\(\)" src/renderer/src` 找出所有把返回值当作 Map/WeakMap 键，或者与其他 api 做相等比较的地方，逐一处理。

### 2.3 `WorkbenchEditor` 改为视图栈

- **抽出单文件视图：** 把 `WorkbenchEditor.tsx` 中"按文件类别渲染"的整段逻辑（从 `activeFileCategory === 'mindmap'` 分支一直到最后的 wysiwyg 返回）抽成组件 `WorkbenchFileSurface`。它负责渲染一个文件的完整视图，包括工具栏、滚动容器、正文、旁注栏、Git 变更标记、目录和状态胶囊。组件内部继续通过 `useWorkbenchStore` 读状态，因此会自动读到门控 store。
- **保留在外层的部分：** 空状态，以及不属于单个文件的外层 UI，留在 `WorkbenchEditor` 里。
- **栈的结构：** `WorkbenchEditor` 维护一个保活列表，每一项包含 `{ filePath, api: SurfaceStoreApi }`，渲染方式如下：

  ```tsx
  {surfaces.map((s) => (
    <WorkbenchSurfaceProvider key={s.filePath} api={s.api}>
      <SurfaceActiveContext.Provider value={s.filePath === activeSurfacePath}>
        <div className={s.filePath === activeSurfacePath ? 'relative flex flex-1 min-h-0 min-w-0' : 'hidden'}>
          <WorkbenchFileSurface />
        </div>
      </SurfaceActiveContext.Provider>
    </WorkbenchSurfaceProvider>
  ))}
  ```

  隐藏使用 `display:none`。处于 `display:none` 的子树不参与样式计算和排版，iframe 也不会因此重新加载。
- **每个视图有自己的滚动容器：** 滚动位置自然得到保留，现有的 `rememberEditorScroll` 继续负责持久化。
- **只在 legacy pane 启用：** 保活只在文档工作台启用。自由工作台的文件面板把上限设为 0，行为与现在完全一致，本轮不扩展到那里。

### 2.4 Markdown 编辑器适配

在保活结构下，同一个视图里的 `activeFilePath` 永远不会变（隐藏时冻结，活动时就是自己），因此 `useCreateBlockNote(..., [activeFilePath])` 不会再重建编辑器。重新激活时，如果磁盘内容没有变化，载入链中的 `isNewFile` 和 `isReturningToWysiwyg` 都为假，不会重新载入；如果外部修改过文件，会走现有的同一实例外部重载路径（`replaceDocumentBlocks`，不进入撤销历史）。这条路径今天已经被源码模式切回等场景使用。

需要修改的是那些"全 pane 只能有一个"的注册，必须只由当前文件的视图持有。在 `MarkdownEditor.tsx` 中，通过 `useSurfaceActive()` 拿到 `active`，并加入以下 effect 的依赖：

- **同步刷写注册：** `setMarkdownSyncFlusher(flushSync)` 只在活动时注册，变为隐藏时注册 `null`。
- **同步桥注册：** `registerMarkdownSyncBridge(...)`（frontmatter 事件桥和 insert-reply 通路）只在活动时注册。
- **内核注册分两层：**
  - 用视图自己的门控 store 作为键，始终绑定。视图内部的消费方（工具栏、目录、旁注栏、Git 变更标记、划词菜单、Diff 投影）都是从 Context 拿到门控 store 再订阅的，因此始终看到自己这份编辑器。
  - 用真实 store（`resolveRealPaneApi`）作为键，只在活动时绑定。视图外部的消费方（Agent 侧栏、快照撤销、插入回复等）只会看到当前文件。
  - 解绑时继续沿用"只解绑自己这个实例"的保护逻辑。
- **批注桥：** 有两种可选做法，在 spike 中实测后二选一：
  - **随活动状态创建和销毁：** 隐藏时 `dispose`，激活时重建。实现简单，但每次激活都要重新加载批注，需要测量这部分耗时。
  - **桥常驻，只摘挂注册：** 隐藏时只摘掉它在 flush 链路和点击命中链路上的注册。
  
  无论选哪种，隐藏的桥都不能参与 `flushDocumentAnnotations`，也不能响应批注 UI 事件。
- **`workbench:markdown-imported` 事件：** 只在真正发生载入时派发。重新激活但没有重新载入时不派发，因此需要确认监听这个事件的消费方，在重新激活时是否需要另一个信号。最低限度是批注侧要能在激活时完成同步。

### 2.5 全局事件监听审计

隐藏视图里的组件仍然处于挂载状态，它们注册在 `window` 或 `document` 上的监听器会继续生效。`components/workbench` 下有 53 个文件包含这类监听，必须逐一审计：

```powershell
rg -n "window.addEventListener|document.addEventListener" src/renderer/src/components/workbench
rg -n "useWorkbenchStore\.(getState|setState|subscribe)" src/renderer/src/components/workbench
```

对于位于 `WorkbenchFileSurface` 子树内的组件，规则是：处理快捷键、粘贴、拖放、查找、保存、撤销、导出和消息事件的监听，必须在 `useSurfaceActive()` 为假时直接返回，或者干脆不注册。静态的 `useWorkbenchStore.getState()` 调用会绕过 Context，直接读到真实 store 的当前文件，因此凡是可能在隐藏状态下被定时器或监听器触发的调用，都要改为 Context 中的 api，或者用活动状态挡住。

审计结果以清单形式记录在 `scratch/perf-bench/surface-audit.md` 中，写明每个监听器的处理方式，供独立审核使用。

### 2.6 非 Markdown 视图适配

- **docx（`WorkbenchDocxDocument`）：** 隐藏时不能自动保存，也不能响应编辑会话的事件；主进程中的 Office 编辑会话保持打开，重新激活后继续使用。
- **xlsx 和 pptx：** 解析结果随组件一起保留，重新激活时不再重新解析。
- **HTML（`WorkbenchCodePreview` 渲染模式）：** iframe 随组件保留。可视化编辑的离开确认（`htmlEditLeaveGuard`）只对当前文件生效，隐藏视图不能持有它。
- **drawio：** 两层 iframe 都随组件保留，重新激活时不重新加载。隐藏时，编辑器的 autosave 消息必须忽略。
- **CodeMirror 代码视图：** 随组件保留。
- **思维导图文件编辑器：** 先按默认规则保活；如果审计发现它有隐藏状态下无法处理的全局副作用，就把这个类别排除在保活之外。

### 2.7 缓存策略与失效

**上限：** 保活上限设为 4 个隐藏视图（另加当前文件），并按类别设置额外限制。

- **docx：** 最多 2 个。
- **大文件 xlsx：** 超过 2 MB 的 xlsx 最多 1 个。
- **大 Markdown：** 顶层块数超过 6000 的不保活。块数在视图变为隐藏时用 `editor.document.length` 判断。

以上数值用常量集中定义在 `WorkbenchEditor` 同目录的新模块中，例如 `surfaceKeepAlive.ts`。

**淘汰顺序：** 超出上限时，按 `mruTabOrder` 淘汰最久未使用的视图。淘汰时的销毁同样会走 1.1 的"先摘 DOM"路径。

**立即失效的情况：**

- 标签被关闭，或者预览标签被替换（路径不再出现在 `openTabs` 中）。
- 文件被重命名、移动或删除。
- 切换工作区：清空全部视图。
- 离开时文件仍处于 `isDirty`：正常情况下 `openFile` 会先保存，不应出现。如果出现，不保活该视图，并在开发态打印警告。

**模式：** 同一个文件在源码模式和预览模式之间切换，仍然发生在同一个视图内，行为与现在一致。标签记忆的模式恢复逻辑（`syncTabsOnOpen` 返回的 `restoredEditorMode`）保持不变。

### 2.8 撤销历史的行为变化

保活之后，切回一个文件时，它原生的撤销历史还在，这与 VS Code 的行为一致；现在的行为是切换时清空历史。标签页级快照撤销链（`store/workbenchDocSnapshots.ts`、`hooks/useWorkbenchSnapshotUndo.ts`）原本是在原生撤销栈为空时作为兜底的，要确认它仍然通过当前文件的内核读取撤销深度。在这个前提下，"原生栈非空就先走原生撤销"这一顺序天然成立。外部重载走的是不进入历史的替换，与现在一致。

### 阶段二回归清单

以下每一项都要在 `pnpm run dev` 中实际操作验证。可以使用 CDP 自动化；如果确实需要 computer use，先征求用户同意。

1. **基本保活：** 编辑 A 后切到 B，再切回 A。A 已经保存，内容、滚动位置和光标都保持不变。
2. **外部修改：** 在应用外修改 A 并写盘，或者让 Agent 修改 A，然后切回 A，显示的是新内容。
3. **模式记忆：** A 处于源码模式、B 处于预览模式，来回切换后各自恢复原来的模式。
4. **批注隔离：** 在 A 中创建批注，切到 B 再切回 A，批注仍在；在 B 中创建的批注不会出现在 A 中；切换时的批注刷写没有报错。
5. **作用范围：** Ctrl+S、Ctrl+Z、查找替换、粘贴图片、拖放，都只作用于当前文件。
6. **Diff 投影：** Agent 修改了一个被隐藏的文件后，切回该文件，Diff 投影显示正确。
7. **释放资源：** 关闭标签后，它的视图被释放，DOM 节点数回落到关闭前的水平。
8. **重命名与删除：** 隐藏文件被重命名或删除后，不报错；切回时显示新路径，或者对应标签已被移除。
9. **切换工作区：** 全部视图被释放。
10. **docx：** 编辑并保存后切走再切回，内容一致；隐藏状态下不会触发保存。
11. **drawio：** 编辑后切走（会触发保存），切回后状态正确，导出正常。
12. **HTML：** 可视化编辑的离开确认仍然生效。
13. **快照撤销：** 切回文件后，Ctrl+Z 的顺序是先走原生历史，再走快照链。
14. **内存：** `leak.mjs` 循环 4 轮，堆内存、DOM 节点数和事件监听数都没有持续增长；保活 4 个视图后，堆内存增量 ≤ 150 MB。
15. **自由工作台：** 文件面板的行为与改动前完全一致。

## 阶段三：长文档自动进入源码模式的阈值

现在超过 2 MB 的文件固定进入源码模式，这个 2 MB 常量分散在三处：`workbenchStore.ts` 中 `openFile` 的 `oversizedForWysiwyg`、`WorkbenchEditor.tsx` 中审阅胶囊的挂载条件，以及 `WorkbenchToolbar.tsx`、`WorkbenchSourceToolbar.tsx` 中的 `largeDocument`。

**改动：**

- **常量集中定义：** 新增两个常量，例如放在 `markdown/largeDocument.ts`。`WYSIWYG_HARD_LIMIT_BYTES = 2 MiB` 是硬上限，超过时固定为源码模式，保留现有的审阅胶囊降级通道；`WYSIWYG_AUTO_SOURCE_BYTES` 是自动降级线，超过时默认进入源码模式，但允许用户通过现有的预览/源码切换手动进入预览。
- **自动降级线的取值规则：** 使用阶段一的复测数据，找出在混合内容语料上冷打开耗时超过 2.5 s 的最小文件体积，再把结果限制在 0.75–2 MiB 的区间内。预计取值为 1 MiB。
- **模式记忆优先：** 如果用户在某个标签上手动选择过预览，那么只要文件没有超过硬上限，下次打开就尊重这个选择。
- **审阅胶囊的条件：** `DiffReviewSourcePillHost` 的挂载条件改为使用硬上限常量。在两条线之间的文件可以进入预览，Diff 投影也就能正常工作。

**验收：** 1.5 MB 混合文档默认以源码模式打开，耗时 ≤ 1 s；手动切到预览 ≤ 6 s；2 MB 以上的文件行为与现在一致。

## 不在本轮范围

以下几项经过评估，本轮不做：

- **ProseMirror 视图层虚拟化：** 例如分叉 `prosemirror-view` 的 beaver-pm-view 方案。需要绑定上游私有类，每次升级都要手工适配，维护成本过高。
- **只读静态渲染、点击后再进入编辑：** 点击进入编辑时仍然要付出完整的构建成本，而且知识库已经实测 `editable=false` 对打开耗时没有改善。
- **逐批插入块或使用 `content-visibility`：** 两者都已被实测为负收益。
- **genoffice 分页排版改造：** 属于 vendored 代码，只允许最小补丁。docx 的切回由阶段二解决；冷打开时那 0.8–2 s 的分页开销，本轮只记录，不处理。
- **渲染主包拆分：** 主要影响启动速度，与切换卡顿关系不大，另行立项。
- **`openFile` 串行等待的并行化：** 没有改动时这些等待本来就很短。阶段一复测后，如果这段在切换耗时中的占比超过 10%，再单独评估。

## 风险与回退

| 风险 | 影响 | 缓解与回退 |
|---|---|---|
| 隐藏视图的全局监听或定时器误作用于当前文件 | 保存、撤销、快捷键作用到错误的文件 | 2.5 节审计清单加回归清单第 5 项；保活上限常量设为 0 即可整体关闭保活 |
| 保活导致内存上涨 | 低内存机器变卡 | 类别限制和大文档排除；验收时设内存上限 |
| 门控 store 冻结点捕获错误 | 隐藏视图读到其他文件的数据 | 开发态在 `getState` 中断言冻结快照的 `activeFilePath === filePath` |
| tiptap 补丁在依赖升级时失效 | 1.2 的收益消失 | 补丁只有一行，升级时由 `pnpm` 补丁冲突提示；KNOWLEDGE 中记录这条依赖补丁 |
| 批注桥在激活时重建过慢 | 切回耗时达不到目标 | 改用"桥常驻，只摘挂注册"的方案 |
| drawio 两层 iframe 并行加载，消息通道错乱 | 导出或撤销失败 | 消息处理严格校验 `event.source` 是否与对应 iframe 匹配，这一点现有代码已经在做，改动时保持 |

每一阶段都应能独立回退。阶段二的保活开关，就是 `surfaceKeepAlive.ts` 中的上限常量。

## 实施与交付流程

1. **建立环境：** 满足全部前置条件后，在新 worktree 中建立基准环境，复测基线。
2. **实施阶段一：** 按 1.1 到 1.7 的顺序实施。每完成一项，执行 `pnpm run lint`、两侧的定向类型检查（`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 和 `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`）、`npx vitest run -c vitest.config.markdown.ts` 和 `pnpm run build`，然后对相关语料复测，并把结果追加到 `results-phase1.md`。
3. **阶段一审核：** 阶段一完成后，由独立 worker 审核两件事：实现是否与本文档一致，以及有没有功能回归（重点是代码块、双链和 drawio）。审核发现的问题修复后再复核。
4. **实施阶段二：** 先做 spike，只覆盖 Markdown 的保活，包括 2.1、2.2、2.4 以及 2.3 的最小版本，测量切回耗时和批注桥方案。达到目标后，再扩展到 2.5 到 2.7。阶段二完成后，由一个 worker 逐项执行回归清单，另一个 worker 审核代码，重点检查全局监听审计和 pane 身份的使用。
5. **实施阶段三：** 根据复测数据确定阈值后实施，并复测长文档。
6. **每次改动后的收尾：** 每次增删改文件后，执行 `python .memory/session_log.py` 记录日志。值得长期保留的经验（例如门控 store 模式、ProseMirror 销毁前摘 DOM、`rangeCount` 会强制排版）提炼到 `.memory/KNOWLEDGE.md`，并在 `INDEX.md` 中添加路由。
7. **提交：** 按阶段分别提交，提交消息遵循 Conventional Commits，例如 `perf(workbench): ...`。不提交 `scratch/` 中的过程文件，未经用户要求不推送。

## 附录：性能分析记录与定位

以下性能分析记录都在主工作区的 `scratch/perf-bench/` 目录下，可以用 `analyze.mjs` 或 `callers.mjs` 复查：

- **`prod-typical.cpuprofile`：** 普通文档的来回切换。其中销毁时的装饰撤销（`patchOuterDeco`、`patchAttributes`、`removeAttribute`）约占 28%，`readRange` 约占 25%。
- **`prod-mixed075.cpuprofile`：** 0.75 MB 混合文档。`captureDOMSelection` 和代码块 `measure` 各约 3.5 s，离开时的装饰撤销约 1.8 s。
- **`prod-links.cpuprofile`：** 双链密集文档。portal 登记表的 `setRenderer`/`removeRenderer` 约 782 ms，离开时的装饰撤销 551 ms，`WorkbenchTocRail.updateActive` 483 ms。
- **`prod-docx.cpuprofile`：** docx。genoffice 分页过程中的 `getBoundingClientRect`、`offsetWidth`、`measureEl`/`measureShrinks`，以及 ProseMirror 选区读取导致的强制排版。
- **`last.cpuprofile`：** 开发态的切换记录。销毁约占 19%，创建并挂载约占 14%，载入文档约占 21%。

测试语料由 `scratch/perf-bench/gen-corpus.mjs` 生成在 `scratch/perf-ws/bench/` 中，来源是 `scratch/md-bench/cases`、`scratch/office-preview-samples` 和 `scratch/office-edit-spike/corpus`。双链密集文档和两份 drawio 是由同一个脚本生成的合成文件。
