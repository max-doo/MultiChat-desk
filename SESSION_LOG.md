

## 2026-12-04

### 16:06 | Codex

- done: 版本号 bump 至 1.3.8；提交 ipc 域文件搬迁批次注释清理（10域文件+context.ts+ipcHandlers.ts）与记忆文件轮转
- modified:
  - `package.json`
  - `src/main/ipc/*.ts`
  - `src/main/ipcHandlers.ts`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 16:01 | Codex

- done: 按评估精简代码注释：删除 ipc 域文件头的搬迁批次横幅（10文件）与 context.ts 批次措辞，改写3处'搬迁/原ipcHandlers'过程引用为当前语义，保留设计类注释
- modified:
  - `src/main/ipc/*.ts(10个域文件+context.ts)`
  - `src/main/ipcHandlers.ts`

### 14:52 | Codex

- done: 全量扫描 src 代码注释（584文件/6420条/11390行）并评估精简空间：迁移残留、空注释、重复块可删约100行，主体注释质量高不建议大改
- added:
  - `scratch/scan-comments.mjs`
  - `scratch/comment-scan.json(过程产物)`

### 14:01 | Codex

- done: 浏览器标签右键菜单：9 条目（新建/复制/刷新/复制链接/系统浏览器打开/休眠/关闭/关闭其他/关闭右侧）+ 中键关闭，复刻 WorkbenchTabBar 菜单视觉与交互，binding 通道兼容 kb 槽位；独立 worker 审核后修复 4 个缺陷（D1 休眠实驻标签刷新走 resume 正链路、D2 休眠失败撤销标记放弃、D4 kb 关标签补清理、D6 注释修正）；CDP 端到端验证通过
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`
- lesson: web 标签生命周期关键陷阱：store 的 isHibernated 与实例 isHibernatedRef 无同步通道，外部清休眠态无法进实例——任何面向休眠标签的新入口（如右键刷新）必须走 handle.resume()/suspend() 正链路，禁止依赖 reactiveUrl 管道穿过度假定；手动休眠活跃标签必须先切邻位且打 governor 标记，否则 LRU 救援链立即唤醒；kb 槽位 binding 与 free store 的运行时键清理必须逐一对齐（activeWebviewTimes/governor 标记）

### 13:18 | Codex

- done: Complete icon replacement: regenerated missing assets/logo.icns from new SVG artwork (padded dock variant, PNG-compressed icon family 16-1024) so mac packaging reference resolves; confirmed logo.png/dock-icon.png/renderer logo.png already replaced in prior step
- added:
  - `assets/logo.icns`

### 13:14 | Codex

- done: Redraw app icon as clean vector SVG: measured original bitmap pixel-precisely (panel edges, wave boundaries, radial gradient), rebuilt parametrically, iterated render-diff to IoU 0.992 / color MAE 2.7, verified zoomed crops and small sizes; regenerated logo.png/dock-icon.png/renderer logo.png from new assets/logo.svg
- added:
  - `assets/logo.svg`
- modified:
  - `assets/logo.png`
  - `assets/dock-icon.png`
  - `src/renderer/src/assets/logo.png`
- lesson: app icon black wave/outlines are transparent cutouts not strokes: icon reads as black wave on dark bg, white wave on light bg; bitmap-source ragged edges are best fixed by measuring geometry numerically (subpixel alpha scans + spline/line fits + least-squares gradient) and re-rendering, diffing with alpha IoU

### 13:08 | Codex

- done: 完善 SHOTCRAFT 宣传片脚本（未进入制作）：按确认的 Ramp It Up 完成节拍分析（120.002 BPM，命中率 98.4%，平均误差 3.0ms）和 BGM 剪辑（源第 3-43 小节 + 第 48 小节及尾音，86 秒）；脚本新增 2.4 界面元素矢量重绘、实机素材规则，重写第 3 节音乐结构与锚点，第 4 节总表和 S08-S15 按音乐重新对点，第 5、7、9 节同步素材来源
- decision: 吞并冲击钉在第 6 小节第 3 拍（帧 330，全曲最强底鼓真实瞬态），而非小节下拍；字标落定钉在第 42 小节下拍（帧 2460）
- added:
  - `promo-studio/shotcraft/analysis/analyze_beats.py`
  - `promo-studio/shotcraft/analysis/edit_bgm.py`
  - `promo-studio/shotcraft/analysis/beat_data.json`
  - `promo-studio/shotcraft/analysis/grid_drift.json`
  - `promo-studio/shotcraft/analysis/bgm_edit.json`
  - `promo-studio/shotcraft/public/audio/bgm-ramp-it-up.mp3`
  - `promo-studio/shotcraft/public/audio/bgm-edit.wav`
- modified:
  - `promo-studio/SHOTCRAFT-SCRIPT-v1.3.7.md`
- lesson: beat_track 拍点时刻相对 hop 128 onset 系统性滞后约 16ms，网格拟合后需按有鼓段中位误差整体校正 t0，否则平均误差超过 10ms 门槛
- unresolved: BGM 剪辑接缝（82.0s）的和声顺接需用户试听；制作阶段由用户另起对话开始

### 13:07 | Codex

- done: 浏览器面板标签发声时显示喇叭图标：FreeWebTabView 用 isCurrentlyAudible() 轮询+media 事件即时复查检测发声，经 onAudibleChange 回流 FreeWebPaneContent/KbBrowserSlotContent 的瞬态 audibleTabs map，FreeWebTabStrip 标签与溢出列表渲染 volume_up 图标（AppIcon 新增 Volume2 映射）；休眠标签不显示；隔离实例 CDP 端到端四项断言（出现/暂停消失/恢复再现/导航离开消失）全部通过，用户以 bilibili 视频实测验收通过
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): Electron webview 发声检测（E42 实证）：media-started-playing/paused 按每个媒体元素逐次派发、无配对关系且不含静音信息，不能用来计数；isCurrentlyAudible() 才是聚合信号（含多音源/静音），翻转收敛约 0.4-1s，正确做法是 media 事件即时复查+350ms 补查+1s 轮询兜底——导航离开/休眠/LRU 卸载无需专门清理即可自动归零
- unresolved: data:text/html 导航会被 useWebviewLifecycle 的 handleDomReady 当作 Chromium 内部错误页弹「无法连接」覆层（误伤正常 data: 文档），属既有错误页判定逻辑的边界，本次未改动

