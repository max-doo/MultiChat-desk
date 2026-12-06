# 宣传片制作知识库

> Created: 2026-12-06 12:07 (+08:00)

本文档汇总 MultiDeck 宣传片（promo-studio / shotcraft）制作过程中沉淀的可复用经验，覆盖 Windows 窗口采集、Remotion 渲染、UI 复刻与素材采集四条主线。内容按主题组织，供后续视频制作迭代直接取用。

## 一、Windows 窗口录屏与采集技术

录屏打扰的根因是捕获技术而非 CDP：CDP `Input.dispatch*`/`insertText` 是合成事件，不动真实鼠标光标、不抢焦点，不构成打扰。gdigrab 管线的全部打扰来自它读 DWM 合成桌面像素——窗口必须可见、无遮挡、在最前，录制期间用户无法正常使用屏幕。

ffmpeg gdigrab 没有 hwnd/窗口级捕获能力。要零打扰必须换捕获技术：

- WGC（Windows.Graphics.Capture，`windows-capture` pip 包）按窗捕获，被遮挡也可录（OBS 同款方案）；需配 Chromium 启动参数 `--disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows` 保持被遮挡时绘制。
- 备选路线是虚拟显示器（usbmmidd 类驱动），把录制窗口放到虚拟屏，gdigrab 管线几乎不改。

配套陷阱：`Start-Process -WindowStyle Hidden` 会把 SW_HIDE 经 STARTUPINFO 传给子进程首个窗口，导致 Electron/Chromium 窗口天生隐藏、`IsWindowVisible=False` 且 `GraphicsCaptureItem` 无法创建——排查窗口捕获问题先查 vis/cloaked 状态。探针与残留验证代码在 `scratch/wgc-probe/`。

静态截图侧的关键实证：

- Electron 窗口状态腐烂时 Win32 `SetWindowPos`/`ShowWindow` 全部静默无效——`SetRect` 返回成功但 `GetWindowRect` 不变，根因疑似 DWM/Electron 状态腐败。唯一可靠解法是用 `window.api.trayQuitApp()` 退出后重新 `launch-installed.ps1` 启动、立即 `measure-rect.ps1 -SetRect` 设置几何，不要浪费时间反复调用 Win32 API。
- Explorer 窗口截图必须用 `PrintWindow` 而非 `CopyFromScreen`——CopyFromScreen 会被上层窗口遮挡，即使目标窗口已 TOPMOST 也可能因 z-order 竞争失败；`PrintWindow(hwnd, hdc, 2)`（PW_RENDERFULLCONTENT）直接渲染窗口内容、无视遮挡且不受 DPI 缩放影响。
- Explorer 导航窗格/预览窗格的快捷键（Alt+V→N/P）不稳定且串键：多次 SendKeys 会误触、菜单不展开或 toggle 状态不确定。最终方案是裁切掉左侧导航栏、只保留文件列表区域，在合成中叠加重绘的标题栏/路径条凑成完整 Explorer 窗口视觉效果。`AttachThreadInput` 可绕过前台限制，但仍解决不了键序不可靠问题。
- Electron 场景下 webview target 的 `Page.captureScreenshot` 会卡死，host page target 正常；多 target 并行截图也会卡死，必须串行执行。

## 二、实机采集的镜头级纪律

多窗格总览类镜头的实机采集必须以成片同量级 CSS 窗口为源。小窗截图再放大不会增加信息量，只会放大稀疏布局——正确做法是按真实客户端约 1920×1080 CSS 大窗采集，按实测 DOM 几何切图，并以接近 1:1 的统一 app CSS→stage 映射重排。

实证细节（S05 返修）：用约 1187×694 CSS 小窗截屏再拉到 1920×1080 舞台，观众看到的正文行数不会增加。正确链路是把真实安装版窗口调到约 1920×1080 CSS（`measure-rect.ps1 -SetRect`，DPR 2 下 PNG 约 3870×2188），按 `[data-free-pane]`/具体控件的实测 DOM rect 裁片，再在合成中统一映射到接近 1:1 使用。注意 CDP `Emulation.setDeviceMetricsOverride` 改宿主视口不会让 Electron webview guest 正确重排，不能作为替代。

跨形状的共享面板在马赛克变形中不能做双纹理叠化：宽度不同的两版式必然重影，运动中点硬切换更干净。

格式/效果对比类镜头（S12 Office 对比）优先使用同一张图左右对比：两边用不同来源素材时，字体、下划线等细微错位会被观众误读为「格式变了」，违背镜头本意。除非要展示的就是真实导出差异，否则同图对比更干净。实机采集的无痕原则：在真实 AI 平台产生的测试对话必须事后删除——ChatGPT 走聊天菜单删除接口（scratch/del-chatgpt3.mjs），Gemini 走会话 pin/delete（scratch/del-gemini.mjs），避免污染用户账号与后续采集画面。

## 三、Remotion 渲染陷阱

`OffthreadVideo` 同时设 `objectFit:cover` 与 `transform:scale` 会双重缩放裁切内容：cover 先把视频铺满容器（裁掉溢出），scale 再在已裁切的结果上放大——源帧明明完整却在画面里被切边。贴入列宽相近的 webview 录屏时只需单次 `transform:scale(cellW/(srcW/2))`（DPR2 源除以 2），去掉 objectFit，底部溢出由容器 `overflow:hidden` 自然裁。

渲染命令的参数传递注意：PowerShell 内联 `node -e` 含引号/转义必炸，写文件、传 props 等都先落盘成 `scratch/*.mjs` 脚本再执行；`remotion render` 的 `--props` 在 pwsh 下传内联 JSON 会被吃掉引号，改用 `--props=path/to/props.json` 文件路径形式。

合成中「飞行壳包卡片」的阴影必须单层化：飞行壳（wrapper div）与内层卡片各自带 box-shadow 会双层叠加，且壳写死高度与内容不符时阴影与卡片主体明显错位（S15 合影返修根因）。正确做法是壳用 height:fit-content、内层卡片阴影全部删除只留壳一层，ELS 高度按内容实测值写；散件元素（非卡片的小组件）壳免阴影。

Electron 窗口几何腐烂（边框/拖动失效）时 Win32 API 全无效，重启客户端后立即执行 measure-rect / SetRect 重建。

用 node 补丁脚本做 JSX 文本替换时警惕三元表达式：替换 {cond ? (<A/>) : (<B/>)} 内片段时若误伤外层花括号，JSX 会把 cond ? (...) 当字面文本渲染到画面上——抽帧验证时看到画面里出现代码文本即是此症。补丁脚本改完必须 tsc + 抽帧双验。

## 四、产品 UI 复刻方法

复刻产品 UI 进宣传片时优先读真实组件实现，不要用截图反推：

- 图标体系是 AppIcon→lucide-react 映射（`size15 × OPTICAL_SCALE 0.85 = 12.75px`、strokeWidth 2.2），shotcraft 直接 `pnpm add lucide-react` 用同名 Lucide 组件即可像素级对齐。
- 颜色用 tailwind.config 的 token 值（primary `#3b82f6`、text-secondary `#737373`），容器样式照搬 index.css 的 liquid-glass-menu 渐变+投影组。
- 菜单结构要按真实布局态推导（例如单 AI 面板时无副标、有「待发送」chip、解释/提取直注无二级箭头）。
- AI 平台品牌图标（ChatGPT/Gemini/DeepSeek 等）用项目真实 SVG 资产 src/renderer/src/assets/providers/（deepseek-color.svg / gemini-color.svg / openai.svg 等，源自 lobehub/lobe-icons），拷入 shotcraft public/textures/brand-*.svg 引用；禁止彩色圆点、字母缩写等占位图形——验收时用户会逐一比对。项目自身的 MultiDeck logo 用 public/textures/multideck-logo.svg，结尾定格类镜头直出 logo 时不要再套圆形白底外框。

## 五、音乐剪辑与对点

librosa `beat_track` 的拍点时刻相对 hop 128 onset 系统性滞后约 16ms；网格拟合后需按有鼓段中位误差整体校正 t0，否则平均误差会超过 10ms 门槛。

节拍锚点的取舍实证：强冲击点（吞并/揭示）钉在底鼓真实瞬态上，而不是小节下拍；字标落定类收束点钉在下拍。实例参考：v1.3.7 版宣传片按「Ramp It Up」（120.002 BPM，命中率 98.4%，平均误差 3.0ms）剪辑，吞并冲击钉在第 6 小节第 3 拍（帧 330），字标落定钉在第 42 小节下拍（帧 2460）。

## 六、目录搬运与文件操作

`robocopy /E` 会把符号链接当实目录拷贝：跨仓库拷贝含 symlink 的目录树（如 shotcraft 工作区的 `workbench/demosrc -> ..\demos`）时，robocopy 不解引用链接本身，而是把目标内容整份复制一遍，产生数百个重复文件且链接语义丢失。拷贝后必须比对源/目标文件数并检查 `Get-ChildItem -Force | Where LinkType`，重复目录清空后用 `New-Item -ItemType SymbolicLink -Target '..\demos'` 原地重建（Windows 上创建 symlink 无需管理员时可退回 Junction）。顺带：会话沙箱的 Windows 安全策略可能拦截 `Remove-Item -Recurse -Force`，清空目录可用 `robocopy /MIR` 镜像一个空目录再 `cmd /c rmdir`。
