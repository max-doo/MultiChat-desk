> Created: 2026-12-09 23:44 (Asia/Shanghai)

# 工作台压缩包浏览与解压开发方案（zip + tar 家族，零新增依赖）

## 目标

在工作台中直接处理压缩包：点击压缩包可浏览其内部文件列表并预览单条目内容；文件树右键菜单可将压缩包解压到当前目录。全程不离开工作台，不依赖用户额外安装压缩软件。

支持范围：`.zip` 完整支持（浏览 + 单条目预览 + 解压）；tar 家族（`.tar`、`.tar.gz`、`.tgz`、`.tar.bz2`、`.tbz2`、`.tar.xz`、`.txz`、`.tar.zst`、`.tzst`）支持浏览文件列表与解压。`.7z`、`.rar` 与加密压缩包明确不支持，落系统程序兜底。

## 现状锚点

压缩包目前在 `getFileCategory` 中命中不到任何类别，落入 `other`，渲染为"未识别格式的二进制文件"卡片（`src/renderer/src/components/workbench/WorkbenchFileSurface.tsx:489`），唯一出口是"在系统默认程序中打开"。`src/renderer/src/components/workbench/FileTypeIcon.tsx:139` 已为 `.zip`/`.tar`/`.gz`/`.7z` 配了图标，说明该文件类型在视觉上被当作一等公民，但功能上是空壳。文件树右键菜单已有"在系统中打开"入口（`WorkbenchFileTree.tsx:2598`），是解压菜单项的天然挂载点。

## 依赖选择：零新增依赖

调研确认所需的两个基础库全部已是生产依赖：

| 库 | 现状 | 本方案用途 |
|---|---|---|
| `jszip` ^3.10.2 | `backupService.ts` 备份归档在用 | zip 浏览、单条目读取、解压 |
| `iconv-lite` ^0.7.3 | `package.json:53` 直接生产依赖 | zip 内 GBK 文件名解码回退 |

tar 家族使用操作系统自带的 `tar` 命令，不引入任何 npm 包或二进制分发。整体不增加安装包体积。

**依赖性质勘误**：`jszip` 在 `package.json` 中位于 `devDependencies`（第 100 行），而非生产依赖。它能随应用分发的原因是 electron-vite `externalizeDeps: true` 只外部化 `dependencies`，devDependencies 会被打包进 `out/main` bundle——已确认 jszip 源码内联在产物中（`backupService.ts` 的备份功能正是依赖此机制在生产环境工作的）。**实施时不将其迁移到 `dependencies`**：迁移会让它变为外部化 require，需要 electron-builder 额外打包 node_modules，属无收益的风险变更。但依赖语义失真这一事实需记录在案，避免后续依赖整理时误"纠正"破坏打包。

### 为什么 zip 不用系统 tar，tar 家族不用 jszip

这是混合架构的关键判断，依据是实测而非偏好：

- **zip 走 jszip**：Linux 主流发行版默认是 GNU tar，不支持 zip 格式。若 zip 依赖系统 tar，跨平台行为会分裂（Windows/macOS 能解压、Linux 不能）。jszip 纯 JS，三平台行为完全一致，且能精确控制逐条目的输出路径与编码处理。
- **tar 家族走系统 tar**：jszip 根本不支持 tar 格式；而自己用 `zlib` + 手写 tar 解析器去覆盖 tar/gzip/bzip2/xz/zstd 四种压缩编码的排列组合，等于重造 libarchive，违背最小充分原则。GNU tar 与 bsdtar 对 tar 家族的处理是原生能力，在这一格式域内跨平台行为一致。

## 实测依据（Windows 11 build 26300，本机验证）

以下结论全部来自实际构造样本文件运行验证，不是文档推测。

**性能**：jszip 载入 40MB zip（8 个文件）列目录耗时 74ms，RSS 增量约 41MB（≈压缩包体积本身，证实条目数据是惰性解压的，载入阶段不产生解压内存）；按需解压单个 5MB 条目 29ms。系统 `tar.exe`（`C:\WINDOWS\system32\tar.exe`，bsdtar 3.8.9 / libarchive）整体解压同一压缩包 131ms，全程流式、不占主进程内存。

**路径穿越安全**（两条链路都实测过）：

- 系统 tar 对 `../../../evil-slip-marker.txt` 条目直接拒绝解压并报错；对 `/abs/path` 条目剥离前导斜杠。bsdtar 有内建防护。
- jszip 载入时经内部 `utils.resolve` 归一化路径，`../../../evil-slip-marker.txt` 的键名被静默改写为 `evil-slip-marker.txt`（穿越被消除，但原始路径可从 `unsafeOriginalName` 读到）。

**文件名编码**（中文用户的关键痛点）：

- `Compress-Archive` 与现代压缩工具产出的 zip 会写入 `0x7075` Unicode Path 扩展字段，jszip 优先使用该字段，中文文件名正确。
- 无 UTF-8 标志位也无扩展字段的纯 GBK（cp936）zip（部分国产压缩软件产出），jszip 默认按 UTF-8 解码得到乱码。修复方式：`JSZip.loadAsync` 传 `decodeFileName` 回调，先按 UTF-8 严格性检测，非法 UTF-8 序列时回退 `iconv-lite` 的 GBK 解码。本应用已在 CSV/TSV 文本解码中用同一套 GBK 回退策略（`workbenchService.ts` 的 `decodeTextBuffer`），行为惯例一致。

**边缘格式**：

- bsdtar 不识别独立的单文件 `.gz`（`Error opening archive: Unrecognized archive format`）。`.gz` 不属于本方案支持集，只有 `.tar.gz` 家族在范围内。
- tar 单条目提取存在通配符陷阱：bsdtar 把成员名当 glob 模式处理，文件名含 `[` 时 `a[1].txt` 会错配提取到 `a1.txt`；Windows bsdtar 不支持 `--no-glob`/`--no-wildcards`，GNU tar 的对应选项名称与可用性又不同，跨平台没有可靠的单条目提取命令。**因此 tar 家族本期只做文件列表浏览，不做单条目预览**，预览需求由"解压后查看"覆盖。
- **符号链接穿越攻击（实测确认的真实风险）**：用 Python 构造含 symlink 条目的 zip 与 tar 样本，`tar -xf` 解压两者都**原样创建真实符号链接**（`link-evil -> ..\..\escape-target` 在 Windows 上成功落盘为 SymbolicLink）。恶意压缩包可以"先建 symlink 指向目标目录外，再借后续条目写穿 symlink"实现逃逸——bsdtar 的 zip-slip 防护只管 `../` 路径字符串，不管 symlink 逃逸。jszip 不创建 symlink，但会把 symlink 条目当普通文件读出（内容是链接目标字符串）。

**加密压缩包**：jszip 不支持加密 zip，且行为比预想的更简单——加密条目在中央目录解析阶段就 `throw new Error("Encrypted zip are not supported")`（`zipEntry.js` 的 `readCentralPart`），即 `JSZip.loadAsync` 对整个含加密条目的 zip 直接拒绝。因此不需要扫描 bitFlag，只需在载入失败时识别该错误文案并转译为"不支持加密压缩包"。tar 对加密格式同样无能。

## 功能设计

### 一、压缩包作为新的文件类别

`src/shared/types/workbench.ts` 的 `getFileCategory` 新增 `archive` 类别。识别规则：

- 双后缀优先：`.tar.gz`、`.tar.bz2`、`.tar.xz`、`.tar.zst` 及缩写 `.tgz`、`.tbz2`、`.txz`、`.tzst`（与 `.mindmap.md` 同样的"先看长后缀"顺序，因为 `.tar.gz` 的 `ext` 是 `.gz`）。
- 单后缀：`.zip`、`.tar`、`.jar`、`.war`、`.ear`、`.apk`、`.ipa`（后五个本质是 zip 容器，jszip 天然可读，用户工作台上出现 Java/Android 包的概率不低，纳入只需一个扩展名条目，零成本获得浏览解压能力）。
- `.7z`、`.rar`、`.gz` 不纳入 `archive`，维持 `other` 落卡片——归进来会让用户产生"应用内能处理"的预期，而实际不能。
- **类别优先级约束（实现时必须保持）**：`.docx`/`.xlsx`/`.pptx` 等 OOXML 格式本质也是 zip 容器，但 `DOCUMENT_EXTENSIONS` 的判定必须保持在 `archive` 判定之前——当前 `getFileCategory` 的判定顺序（markdown → image → pdf → document → code → text）保证 document 先于 archive 命中，新增 archive 分支放在 document 之后即可，不可插在 document 之前。

`WorkbenchFileSurface.tsx` 新增 `archive` 分发：`.zip` 渲染压缩包浏览面板；tar 家族渲染文件列表面板（无单条目预览）。

### 二、压缩包浏览面板（zip）

新增 `WorkbenchArchivePreview.tsx`：

- 文件列表：树形或扁平路径展示条目名、解压后大小、压缩后大小；文件夹条目可折叠。zip 的目录树在 jszip 载入后直接从键名推导，无额外 IO。
- 单条目预览：点击文本类条目（按 `getFileCategory` 复用 markdown/code/text 分类）就地只读展示；图片条目按 blob URL 渲染。文本条目设 5MB 上限（与 `readFile` 的文本上限一致），超限提示"解压后查看"。
- 单条目字节获取走 IPC 二进制通道，与 `readOfficeBytes`（`workbenchService.ts:1601`）同构——不落临时文件，避免污染工作区、避免触发 watcher。预览是只读的，不接入任何编辑器管线。
- 面板顶部提供"解压到当前文件夹"与"解压到 `<压缩包名>/`"两个按钮，与右键菜单共用同一服务。

### 三、tar 家族文件列表面板

`tar -tf` 输出逐行文件名，主进程解析为列表返回。无大小元数据（`-tvf` 的输出列在 GNU tar 与 bsdtar 之间格式不一致，解析不可靠），面板只展示文件名树。不提供单条目预览，条目点击提示先解压。

### 四、解压

文件树右键菜单新增"解压到此处"与"解压到 `<文件名>/`"两项，仅当节点属于支持的压缩包格式时出现。两个动作的目录语义与 7-Zip/资源管理器一致："解压到此处"直接释放在压缩包所在目录；"解压到 `<文件名>/`"先建同名子目录再释放，防止扁平压缩包炸开一堆文件污染当前目录。

**zip 解压实现（jszip）**：

- 载入时传 `decodeFileName` 做 GBK 回退。
- 遍历条目，每个条目写入前用 `path.resolve` 计算目标绝对路径，强制校验落在解压目标目录内（前缀比对，大小写规则与 `assertSafePath` 一致）。jszip 虽已归一化键名，这一步是对恶意构造条目的二次防御，也是对"静默丢路径"行为的纠正——遇到穿越条目应显式跳过并计入报告，而不是静默改名。
- **symlink 条目显式跳过**：遍历条目时检查 `unixPermissions` 文件类型位（`(perm & 0o170000) === 0o120000` 为 symlink），命中即跳过并计入 skipped，不写盘。jszip 本身不创建 symlink，但若不跳过，symlink 条目会被当成内容为链接目标字符串的普通文本文件写出，既是垃圾数据也掩盖攻击意图。
- 条目数据用 `entry.nodeStream()` 流式写盘（`createWriteStream` 管道），不用 `async('nodebuffer')` 一次性读入内存。单文件内存占用与文件大小解耦。
- 大小护栏：载入后先扫描目录，单条目解压后大小 >2GB 或整包合计 >4GB 时拒绝解压并明示原因（zip 炸弹防护）。
- zip 压缩包体积上限 200MB：超过后不提供应用内浏览与解压，引导系统程序。依据是载入内存 ≈ 压缩包体积，200MB 是桌面应用主进程可接受的单次峰值；tar 家族走系统 tar 流式解压，不设此限。

**zip 载入态缓存（交互式浏览必需）**：`archiveService` 维护一个小型 LRU 缓存（键为 `absolutePath + mtimeMs`，容量 2-3 个压缩包），`archive-list` 与 `archive-read-entry` 共享同一个已载入的 JSZip 实例。压缩包浏览是交互式场景——用户连续点击多个条目预览，若每次点击都重新 `readFile` 整个 zip 并全量解析中央目录（40MB 包每次白付 74ms + 41MB 分配），卡顿会累积放大。`readOfficeBytes` 的一次性语义不适用于此，这是本方案与既有模式的关键差异。

**tar 家族解压实现（系统 tar）**：

- `spawn` 参数数组调用，不拼字符串、不过 shell，无命令注入面。
- Windows 优先使用 `C:\WINDOWS\system32\tar.exe` 的绝对路径（存在时），规避 PATH 劫持；不存在再回退 PATH 查找。macOS/Linux 直接用 `tar`。
- 目标目录经 `assertSafePath` 校验在工作区内。
- **解压后 symlink 扫描清除（安全必修）**：实测确认 bsdtar 会把 tar/zip 内的 symlink 条目原样创建为真实符号链接（含指向目标目录外的链接），bsdtar 没有跨平台可靠的禁止选项。因此解压完成后必须后扫目标目录：用 `lstat` 遍历，删除所有符号链接与 junction（Windows），并在结果中计数报告。Windows 上创建 symlink 通常需要特权或开发者模式，普通用户环境下 tar 创建 symlink 会失败，实际风险窗口较小；macOS/Linux 无此限制，该扫描不可省略。
- 进度：tar 解压速度极快（实测 131ms/40MB），一期用不定态进度指示即可，不解析 stdout 估算进度。
- 首次调用时探测 `tar` 可用性并缓存结果；不可用时（理论上的精简 Linux 发行版）明确报错，zip 功能不受影响。

**冲突处理**：目标路径已存在同名文件时默认重命名为 `-1`、`-2` 副本，与应用现有"复制生成 `-n` 副本"语义一致（`WorkbenchFileTree.tsx:1934`）。一期不提供覆盖选项，避免不可逆操作。

**加密检测**：zip 依赖 jszip 的载入期拒绝行为（见"实测依据"），捕获 `Encrypted zip are not supported` 错误转译为用户可读提示；tar 家族加密格式由 tar 自身报错透传。

**取消与事务语义（明确取舍）**：一期不支持解压中途取消——zip 解压单文件流式写盘，取消需要逐条目协调中断点，复杂度不成比例。解压中途关闭工作区窗口时，已写出的部分文件保留（与系统解压行为一致），不做事务回滚，不做半成品清理。用户在进度指示期间重复触发同一解压任务时，按钮防抖禁用。

## 架构与集成

### 涉及文件

新增：

- `src/main/services/archiveService.ts`：zip 浏览/单条目读取/解压（jszip），tar 家族列表/解压（系统 tar），路径安全校验，GBK 文件名回退，大小护栏。
- `src/renderer/src/components/workbench/WorkbenchArchivePreview.tsx`：压缩包浏览面板（zip 完整功能 + tar 家族列表）。

修改：

- `src/shared/types/workbench.ts`：`archive` 类别与扩展名识别。
- `src/main/ipc/workbench.ts`：注册 `workbench:archive-list`、`workbench:archive-read-entry`、`workbench:archive-extract` 三个通道。
- `src/preload/index.ts` 与 `src/preload/index.d.ts`：桥接与类型（两处全局声明从 preload 导出的 `API` 类型派生，不维护重复接口）。
- `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`：`archive` 类别分发。
- `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`：右键菜单"解压到此处 / 解压到 `<文件名>/`"。
- `src/main/services/workbenchService.ts` 的 `readFile`：`archive` 类别返回元信息分支（不读全量内容）。

### IPC 契约

```
workbench:archive-list       (workspaceRoot, relativePath) -> { entries: [{ name, dir, compressedSize?, uncompressedSize? }], format: 'zip'|'tar', totalUncompressedSize }
workbench:archive-read-entry (workspaceRoot, relativePath, entryName) -> { bytes: Uint8Array, size }   // 仅 zip，单条目 ≤5MB 文本/≤20MB 图片
workbench:archive-extract    (workspaceRoot, relativePath, mode: 'here'|'subdir') -> { extractedCount, skippedCount, targetDir }
```

返回结构统一 `{ success, data?, error? }`，遵循现有 IPC 约定。

### 分层约束

解压与浏览逻辑全部在主进程 `archiveService`，渲染层只做展示与交互，preload 只桥接。系统 tar 调用不出现在渲染层。与既有 `backupService` 的 jszip 用法互不依赖——备份是写出归档，本服务是读取解压，不合并且不抽象共用层，避免为尚未出现的复用需求提前设计。

## 边界与降级

- 损坏或非标准压缩包：jszip/tar 报错透传为面板内错误态，不影响工作台其他功能。
- 加密压缩包：明示不支持，提供"在系统中打开"按钮。
- zip >200MB：不提供应用内能力，落"在系统中打开"。
- `.7z`/`.rar`/`.gz`：维持 `other` 类别卡片现状。
- 系统 tar 不可用（罕见 Linux 环境）：tar 家族解压按钮禁用并提示，zip 功能不受影响。
- 解压过程中目标磁盘写满/权限错误：流写入错误透传，已写出的文件保留（与系统解压行为一致），报错信息说明已完成数量。
- 解压完成后文件树刷新：依赖工作区既有的递归 watcher + 去抖整树重扫机制（`watchWorkspace`），零额外成本，无需显式触发。

## 风险与已知取舍

- jszip 解压 zip 的速度（单核 JS inflate）远低于系统 tar，200MB 级别压缩包解压需要数秒。这是 zip 跨平台一致性的代价；文件列表浏览不受影响（74ms 级）。若后续实测解压体验不可接受，可在 Windows/macOS 上将 zip 解压切换到系统 tar、仅 Linux 保留 jszip——但这是 v2 优化，一期不做分支。
- tar 家族浏览没有大小元数据，体验弱于 zip。补元数据需要解析 `-tvf` 并处理 GNU/BSD 输出差异，收益不成比例。
- zip 浏览面板是只读预览，不支持压缩包内编辑——压缩包内编辑需要回写归档，复杂度高且需求存疑，不做。
- 不支持创建压缩包。需求方向不同（分享场景），如有需要单独立项。

## 验收标准

- zip 浏览：点击 zip 文件在 100ms 级呈现条目列表（40MB 包实测 74ms 载入），文本/图片条目可就地预览。
- 载入态缓存：同一 zip 连续预览 5 个条目，第二次起的响应延迟显著低于首次（无重复全量解析），内存无重复分配尖峰。
- GBK 文件名：纯 GBK 编码 zip（无 Unicode 扩展字段）的中文文件名在列表与解压结果中均正确显示，无乱码。
- zip 解压：右键"解压到 `<文件名>/`"后文件树出现同名目录，内容与压缩包一致；含中文路径的条目正确还原。
- tar 家族解压：`.tar.gz` 解压结果与系统 tar 手工解压一致。
- 安全：含 `../` 穿越条目的恶意 zip 解压后目标目录之外不产生任何文件，穿越条目被跳过并在结果中计数。
- 安全（symlink）：含 symlink 条目的 zip 解压后无任何 symlink 落盘（条目被跳过并计数）；含 symlink 条目的 tar 解压完成后目标目录内不存在任何符号链接或 junction（被后扫清除并计数）。
- 冲突：目标已存在同名文件时生成 `-1` 副本，不覆盖已有文件。
- 大文件：压缩后 ≤200MB 的 zip 内含单个 500MB 解压后大小的条目（高可压缩内容如重复文本，压缩率 >90%）解压过程主进程内存增量不超过该条目压缩后大小的 2 倍（流式写盘验证——内存不随解压后大小膨胀）。
- 加密 zip：明确报错而非产出垃圾。
- 类别回归：`getFileCategory` 新增类别后，`.docx`/`.xlsx`/`.pptx` 仍分类为 document 而非 archive；markdown/code/image/pdf/text 分类抽查不受影响。
- 回归：`pnpm run lint` 通过；`pnpm run build` 通过；node/web 两侧定向 `tsc --noEmit` 通过。
