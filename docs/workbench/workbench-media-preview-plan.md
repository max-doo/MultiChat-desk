> Created: 2026-12-10 17:45 (Asia/Shanghai)

# 工作台媒体预览开发方案（MP4/MP3 等，零新增依赖）

## 目标

在工作台中直接预览音视频文件：点击媒体文件即可在应用内播放，不需要切到系统播放器。文件树、标签页、快速打开、搜索结果等所有出现文件图标的位置，为媒体文件配上对应的视频/音频图标。

支持范围由实测确定（见「实测依据」）：视频 `mp4 / m4v / mov / mkv / webm / 3gp`，音频 `mp3 / m4a / aac / wav / flac / ogg / opus`。其余媒体格式（avi、wmv、flv、ts、mpg、wma 等）维持现状，落「未识别格式的二进制文件」卡片，由系统默认程序兜底。

本方案不引入任何新依赖，不增加安装包体积。

## 现状锚点

媒体后缀在 `getFileCategory`（`src/shared/types/workbench.ts:420`）中命中不到任何类别，落入 `other`，渲染为「未识别格式的二进制文件」卡片（`src/renderer/src/components/workbench/WorkbenchFileSurface.tsx:504`），唯一出口是「在系统默认程序中打开」。

`src/renderer/src/components/workbench/FileTypeIcon.tsx:57` 的 `EXT_TO_ICON` 映射里没有任何媒体后缀，媒体文件目前显示通用的 `document.svg`。

文件读取链路已经具备流式加载能力：`readFile`（`src/main/services/workbenchService.ts:1423`）对图片返回 `fileUrl`（`workbench-file://` URL），主进程协议 handler（`src/main/index.ts:408`）负责响应。媒体预览复用同一条链路。

## 依赖选择：零新增依赖

Electron 45.6.1（Chromium 156）自带 `ffmpeg.dll`（3.0MB，已随安装包分发），Chromium 本身就是解码器。渲染层放一个 `<video controls>` / `<audio controls>` 即可播放，不需要播放器库、不需要转码依赖。

**为什么不需要 ffmpeg 依赖**：只有「视频缩略图 / 音频波形 / 格式转码 / 抽帧给 AI」这类需求才需要 ffmpeg。纯播放不需要。若后续要做缩略图或转码，再单独评估——届时 `ffmpeg-static` 的 npm 包只有 48KB，但 postinstall 会下载 29.6MB（gz）的 win32-x64 二进制，需要处理三平台二进制分发，属于独立决策，不在本方案范围内。

## 实测依据（Windows 11 build 26300，Electron 45.6.1 / Chromium 156.0.8078.129）

以下结论全部来自实际构造样本文件并在真实 Electron 渲染进程中解码验证，不是文档推测。样本由本机 ffmpeg 从真实录屏与音频转码生成，共 30 个（28 个构造样本 + 2 个用户真实文件，后者为 2560×1440 的 mkv 与 109.9s 的 mp3）。

### 支持的格式（真实解码通过）

视频容器：

| 容器 | 编码 | 验证结果 |
| --- | --- | --- |
| mp4 | H.264 Baseline/Main/High + AAC | 解码通过，画面与音轨均正常 |
| mp4 | H.264 High 10（yuv420p10le） | 解码通过（`canPlayType` 报不支持，实际可播） |
| mp4 | HEVC（hvc1） | 解码通过 |
| mp4 | AV1 | 解码通过 |
| m4v | H.264 | 解码通过 |
| mov | H.264 | 解码通过（`canPlayType('video/quicktime')` 返回空，实际可播） |
| mkv | H.264 + AAC | 解码通过，用户真实 2560×1440 文件正常 |
| webm | VP8 / VP9 / AV1 + Opus / Vorbis | 解码通过 |
| 3gp | H.264 | 解码通过 |

音频：mp3、m4a（AAC）、aac、wav（PCM）、flac、ogg（Vorbis / Opus）、opus 全部播放通过。

### 不支持的格式（落系统程序兜底）

视频容器 avi、wmv、flv、ts（mpeg-ts）、mpeg-1/2（mpg/mpeg）、theora（ogv）；音频 wma、alac（.m4a 无损）、ac3 独立文件、amr、aiff、ape、midi。

失败原因统一为 `FFmpegDemuxer: open context failed` 或 `FFmpegDemuxer: no supported streams`——Electron 的 ffmpeg 是精简版，不含这些解复用器。

### 关键陷阱：有画面没声音

`H.264 + AC-3` 音轨的 mp4 **画面正常播放，但音轨解码字节数为 0，完全无声**。对照实验：

| 样本 | 音轨 | `webkitAudioDecodedByteCount` |
| --- | --- | --- |
| `t_h264_aac.mp4` | AAC | 477（正常） |
| `t_h264_mp3audio.mp4` | MP3 | 28421（正常） |
| `t_h264_ac3.mp4` | **AC-3** | **0（静音丢弃）** |
| `t_h264.mp4` | 无音轨（对照组） | 0 |

AC-3 的表现与「文件本身没有音轨」完全一致。这比直接报错更糟：用户看到视频在动，不会意识到音轨被静默丢弃了。AC-3/DTS 音轨在摄像机、蓝光转录素材中并不罕见。

**实现要求**：预览组件必须检测这种情况并给出提示，不能让用户误以为文件本身没声音。

### 关键陷阱：现有协议不支持 Range

主进程协议 handler 当前用 `net.fetch(pathToFileURL(realPath), { bypassCustomProtocolHandlers: true })` 转发（`src/main/index.ts:408`）。实测 Range 请求返回 `200` + 全量字节（`content-range: null`），不支持分段。

后果：视频无法拖动进度条，必须整文件缓冲后才能播放，大文件体验不可接受。

**修复方式已实测验证可行**：在 handler 中自行解析 `Range` 请求头，用 `createReadStream(realPath, { start, end })` 包装为 `Readable.toWeb()` 后返回 `206 Partial Content` + `content-range` / `accept-ranges` / `content-length` 响应头。实测结果：

```
status=206
content-range=bytes 1048576-1049599/8388608
content-length=1024
```

### 关键陷阱：渲染层 CSP 未放行媒体源

`src/renderer/index.html:6` 的 CSP 没有 `media-src` 指令，媒体请求会被 `default-src 'self'` 兜住而拦截。需要新增 `media-src 'self' blob: workbench-file:`。

## 功能设计

### 一、新增 `media` 文件类别

`src/shared/types/workbench.ts` 新增：

```ts
export type WorkbenchFileCategory =
  | 'markdown' | 'mindmap' | 'code' | 'image' | 'pdf'
  | 'document' | 'archive' | 'media' | 'text' | 'other'

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.3gp'])
export const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus'])
```

`getFileCategory` 在 `document` 与 `archive` 判定之后、`code` 判定之前插入 `media` 分支。

**判定顺序约束（实现时必须保持）**：`media` 必须排在 `document` 之后。`.m4v`/`.m4a` 与 Office 格式无后缀冲突，但保持与现有判定链一致的顺序可避免未来扩展时踩坑。

**不支持的格式不纳入 `media`**：avi、wmv、flv、ts、mpg、wma 等维持 `other` 落卡片。归进来会让用户产生「应用内能处理」的预期，而实际不能播放。

### 二、`readFile` 返回媒体 `fileUrl`

`src/main/services/workbenchService.ts` 的 `readFile` 新增 `media` 分支，行为参照现有 `image` 分支：

- 返回 `fileUrl: toWorkbenchFileUrl(safePath)`、`mimeType`（新增 `MEDIA_MIME_TYPES` 映射）、`isBinary: true`、`content: ''`
- **不设体积上限**：媒体文件动辄数百 MB，图片分支的 20MB 上限不适用。流式加载下体积不影响内存。
- **绝不返回 `dataUrl`**：base64 会带来 4–5 倍内存放大，几百 MB 的视频走 dataUrl 会直接撑爆渲染进程。

### 三、协议 handler 支持 Range

`src/main/index.ts` 的 `workbench-file` handler 增加媒体分支。**必须先按扩展名分流，不能改动图片/HTML 的现有 `net.fetch` 路径**——现有路径是 HTML 预览相对资源解析的基础，回归风险高。

媒体分支实现要点：

- 解析 `Range: bytes=start-end`，支持 `bytes=start-`（开放区间）与 `bytes=-suffix`（后缀长度）两种形态
- 越界区间返回 `416 Range Not Satisfiable` + `content-range: bytes */<size>`
- 响应头必须包含 `accept-ranges: bytes`，否则 Chromium 不会发起后续分段请求
- `content-type` 按扩展名给正确的 MIME，缺失时退回 `application/octet-stream`
- 用 `Readable.toWeb(createReadStream(...))` 返回流，**不要** `readFile` 整文件读进内存
- 协议层已有的 `resolveWorkbenchFileRequest` 白名单校验必须保留，媒体文件同样只在已授权工作区根目录内可读

### 四、渲染层 CSP 放行

`src/renderer/index.html:6` 的 CSP 追加 `media-src 'self' blob: workbench-file:`。

`blob:` 的用途：未来若需要在渲染层对媒体做处理（如裁剪片段），blob URL 是绕开协议层的常见手段，一次性放行避免后续再改 CSP。

### 五、新增 `WorkbenchMediaPreview` 组件

新建 `src/renderer/src/components/workbench/WorkbenchMediaPreview.tsx`，在 `WorkbenchFileSurface.tsx` 的 `archive` 分支之后新增 `media` 分发。

组件职责与实现要点：

- 依据扩展名选择 `<video>` 或 `<audio>`，都用原生 `controls`，**不要自绘播放控件**——原生控件已覆盖播放/暂停/进度/音量/全屏/倍速，自绘是纯粹的复杂度增加
- `src` 用 store 的 `activeFileUrl`（`workbench-file://`），不读 `activeFileDataUrl`
- 切换文件时重置播放状态：卸载时 `pause()` 并清空 `src`，否则后台会继续播放上一个文件的声音
- 顶栏复用 `WorkbenchPreviewChrome.tsx` 的 `PreviewHeader`（左：文件图标 + 文件名 + 体积；右：系统程序打开），与 PDF/图片预览保持一致的 chrome 规范
- 加载失败（`error` 事件）走 `PreviewFallbackState`，提示「无法在应用内播放」+「在系统默认程序中打开」按钮
- **AC-3 静音检测**：`loadedmetadata` 后播放一小段，若 `webkitAudioDecodedByteCount === 0` 且文件确实含音轨，则在顶栏显示「该文件音轨格式不受支持，视频可正常播放但无声音」。判断「文件确实含音轨」不能只靠 `webkitAudioDecodedByteCount`（无音轨文件也是 0），需要结合 `<video>` 的 `audioTracks`（Chrome 未启用）或先用 `loadedmetadata` 后的时长信息辅助判断。若无法可靠区分，则统一在解码字节为 0 时提示「未检测到可播放的音轨」，措辞上不把原因说死。

### 六、文件树与全链路图标

图标来源为项目现有的 `vscode-material-icon-theme`（material-extensions，MIT 协议），与 `FileTypeIcon.tsx` 中 52 个现有 SVG 同一套体系。

上游已确认存在 `video.svg`（橙色 `#ff9800` 场记板）与 `audio.svg`（红色 `#ef5350` 唱片），均已核实内容：

```
https://raw.githubusercontent.com/material-extensions/vscode-material-icon-theme/main/icons/video.svg
https://raw.githubusercontent.com/material-extensions/vscode-material-icon-theme/main/icons/audio.svg
```

**实施注意**：这两个上游图标的 `viewBox` 是 `0 0 32 32`，而项目现有 52 个图标全部是 `0 0 24 24`。直接拷入会在 `w-[19px] h-[19px]` 的渲染尺寸下与相邻图标产生视觉大小偏差。实施时必须把 `viewBox` 归一到 `0 0 24 24`（同时把 `d` 路径按 24/32 缩放，或改用 `transform="scale(0.75)"` 包裹），并与相邻的 `pdf.svg`/`zip.svg` 并排截图比对，确认视觉尺寸一致。

`FileTypeIcon.tsx` 改动：

1. 新增 `import videoIcon from '../../assets/file-icons/video.svg'` 与 `audioIcon`
2. `EXT_TO_ICON` 中补齐后缀映射：视频后缀 → `videoIcon`，音频后缀 → `audioIcon`
3. `WorkbenchDocumentIcon`（`FileTypeIcon.tsx:181`）的 Markdown/图片分支走 `AppIcon` + 语义色，媒体文件走 `FileTypeIcon` 的 SVG 路径即可，不需要额外分支

图标改动会自动覆盖全部消费点：文件树（`WorkbenchFileTree.tsx`）、标签栏（`WorkbenchTabBar.tsx`）、快速打开（`WorkbenchQuickOpenModal.tsx`）、搜索结果（`WorkbenchSearch.tsx`）、压缩包条目（`WorkbenchArchivePreview.tsx`）、Agent 输入框文件 chip（`AgentComposer.tsx`）、批注面板（`WorkbenchAnnotationsPanel.tsx`）。**不需要逐个修改消费方**。

## 新增类别的回归面（必须逐一确认）

`getFileCategory` 有 10 处消费方，新增 `media` 类别会改变它们对 `.mp4`/`.mp3` 等文件的返回值。逐条核对：

| 位置 | 现状 | 新增 `media` 后 | 是否需要改动 |
| --- | --- | --- | --- |
| `workbenchService.ts:1432` `readFile` | 落 `other` 分支，读全文判二进制 | 新增 `media` 分支 | 是，本方案核心 |
| `workbenchService.ts:1392` 文件树扫描 | `category` 写入节点 | 写入 `media` | 否，自动生效 |
| `workbenchService.ts:1682` `writeFile` | 拒绝写 image/pdf/document | 需补 `media` | **是**：防止纯文本写入损坏媒体文件 |
| `archiveService.ts:578` 压缩包条目预览 | 白名单 text/image，媒体被拒 | 行为不变（拒绝） | 否，但需确认媒体仍在白名单外 |
| `annotationService.ts:203` 批注指纹 | 只对 markdown/code/text 建指纹 | 媒体不建指纹 | 否，符合预期 |
| `agentFileChangeTracker.ts:80` | 只跟踪 markdown | 媒体不跟踪 | 否，符合预期 |
| `WorkbenchAiSidebar.tsx:115` MIME 推断 | 媒体后缀不在 `MIME_BY_EXT`（第 59 行起），落 `application/octet-stream` | 同 | 否，符合预期（发送媒体给 AI 不在本期范围） |
| `WorkbenchFileTree.tsx:1531` 删除确认 | 只对 markdown/text/code 查批注数 | 媒体跳过 | 否，符合预期 |
| `workbenchStore.ts:1572/1815/4217` | 分类写入 store | 写入 `media` | 否，自动生效 |
| `workbenchImageUtils.ts:190` 同级图片导航 | 只收集 image | 媒体不参与 | 否，符合预期 |

**`writeFile` 的安全保护必须补上**：现有逻辑拒绝把纯文本写入 image/pdf/document 格式，防止损坏二进制文件。媒体文件同样需要保护，遗漏会让误操作静默损坏视频文件。

`workbenchStore.ts:1815` 的 `reloadable` 判定只含 markdown/text/code/mindmap，媒体文件不在其中，外部修改后不会自动重载——这是正确的，播放中的媒体文件不应被静默重载。

## 验证方式

**代码层**：`pnpm run lint`；`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 与 `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`；`pnpm run build`。

**桌面实测**（`pnpm run dev`，本方案必须实测，不能只靠代码审查）：

1. 视频：mp4（H.264+AAC）、mkv、webm 各一个，点击后能播放、能拖动进度条、能全屏
2. 音频：mp3、flac、m4a 各一个，能播放、能拖动进度
3. 大文件：一个 200MB+ 的视频，确认拖动进度条响应正常、内存不异常增长（证明 Range 生效而非整文件缓冲）
4. AC-3 音轨样本：确认给出了「音轨不受支持」的提示，而不是静默无声
5. 不支持格式：avi 或 wma，确认仍落「未识别格式的二进制文件」卡片
6. 图标：文件树、标签页、快速打开、搜索结果四处，媒体图标视觉尺寸与相邻 pdf/zip 图标一致
7. 切换：播放中切到另一个文件，确认上一个文件停止播放（不出现后台继续发声）
8. 安全：在工作区外放置媒体文件，确认无法通过 `workbench-file://` 访问

**CDP 验收**：可用 Chrome DevTools Protocol 连接运行中的 Electron 实例，检查 `<video>` 的 `readyState`、`currentTime`（拖动后应跳转）、`webkitAudioDecodedByteCount`，比截图更接近真实运行效果。

## 已知边界（本期不做）

- 不支持格式的转码（需 ffmpeg 依赖，独立决策）
- 视频缩略图 / 音频波形 / 抽帧给 AI（同上）
- 压缩包内媒体文件的直接播放（`archiveService` 白名单维持现状）
- 播放列表、连续播放、播放速度记忆
- AC-3/DTS 音轨的降级播放（无转码能力时只能提示）

## 实施清单

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `src/shared/types/workbench.ts` | `WorkbenchFileCategory` 加 `media`；新增 `VIDEO_EXTENSIONS` / `AUDIO_EXTENSIONS`；`getFileCategory` 插分支 |
| 2 | `src/main/services/workbenchService.ts` | 新增 `MEDIA_MIME_TYPES`；`readFile` 加 `media` 分支返回 `fileUrl`；`writeFile` 安全保护补 `media` |
| 3 | `src/main/index.ts` | `workbench-file` handler 媒体分支：Range 解析 + 206 + 流式响应 |
| 4 | `src/renderer/index.html` | CSP 加 `media-src 'self' blob: workbench-file:` |
| 5 | `src/renderer/src/components/workbench/WorkbenchMediaPreview.tsx` | 新建组件 |
| 6 | `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx` | 新增 `media` 分发 |
| 7 | `src/renderer/src/assets/file-icons/video.svg` / `audio.svg` | 从上游拷入并归一 viewBox 到 24 |
| 8 | `src/renderer/src/components/workbench/FileTypeIcon.tsx` | import 两个图标 + `EXT_TO_ICON` 映射 |
| 9 | `docs/DOCS_INDEX.md` | 在「workbench/」小节追加本文档条目 |

改完后按仓库规范执行 `python .memory/session_log.py --done "..." --added ... --modified ...`。
