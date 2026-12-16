# MultiDeck 应用内更新设计

> Created: 2026-12-16 10:22 (+08:00)

[打开交互原型](../prototypes/in-app-update.html) · [开发交接](#开发交接) · [本地验收手册](in-app-update-acceptance.md) · [当前公开发布页](https://github.com/max-doo/MultiChat-desk/releases)

## 交付目标

MultiDeck 继续通过 GitHub Releases 分发，保留 electron-builder、NSIS 和 DMG。**发布说明直接读取 GitHub Release 的原始 Markdown。** 发布者可以自由安排标题、列表、修复项和迁移提醒，无需为客户端再维护一份摘要或模板。安装文件由项目自己的 Ed25519 密钥签名清单约束，本期不购买系统代码签名证书。

| 体验 | Windows x64 安装版 | macOS Apple 芯片与 Intel |
| --- | --- | --- |
| 查看更新 | 标题栏「更新」或设置「更新」打开同一弹窗 | 相同 |
| 主要操作 | 下载更新 | 下载更新 |
| 下载过程中 | 可切到后台，显示百分比；不授权安装 | 后台下载，胶囊显示百分比 |
| 校验通过后 | 安全保存，自动启动 NSIS 静默覆盖安装并重新打开应用 | 自动打开对应架构的 DMG，用户退出应用并拖入「应用程序」替换 |
| 确认完成 | 新进程报告目标版本 | 用户重新启动后报告目标版本。打开 DMG 时仍显示旧版 |

[GitHub Desktop](https://docs.github.com/en/desktop/installing-and-authenticating-to-github-desktop/updating-github-desktop) 将下载和重启分开，[VS Code](https://code.visualstudio.com/docs/enterprise/updates) 支持后台检查与手动检查。MultiDeck 启动后只检查更新，避免自动消耗大包流量。用户明确点击后，Windows 的一次授权覆盖本轮下载和重启，macOS 的一次授权覆盖下载和打开磁盘映像。系统提出的权限确认仍交由用户处理。

### 原型如何试用

[本地 HTML](../prototypes/in-app-update.html) 默认请求最新正式版。顶部「发布」可以切换历史版本，旁边的刷新图标重新请求 GitHub。底部标明实时数据或离线快照。平台、场景、主题和重置控件仅用于评审。选「设置入口」可同时测试标题栏胶囊和设置按钮；选「下载中」后点击胶囊可查看详情。

版本号、发布时间、正文、目标链接和历史资产大小来自真实发布记录。为便于演示，原型模拟较低的本机版本、签名通过或失败、下载、安装、重启和打开 DMG。历史 Release 尚未发布本方案的签名清单，不能据此推断其具备自动更新资格。原型不下载二进制文件，不访问密钥。断网示例取自 v1.3.8、v1.3.7、v1.3.1 的公开快照，仅用于原型。仓库已安装依赖时使用本地 marked 排版；缺少该文件时退回纯文本。

## 直接使用 GitHub 发布说明

### 数据从哪里来

[现有检查器](../../src/main/updater/checker.ts) 已访问 [最新正式版接口](https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest)，只保留了版本号和链接。扩展这一次请求的解析即可，无需抓取网页、调用模型或要求维护者按固定格式写发布说明。根据 [GitHub REST 文档](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)，公开仓库可匿名读取，latest 排除草稿和预发布。原型可借助 [GitHub 的跨域支持](https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests) 直接 fetch，正式应用仍由主进程统一请求。

实测最新正式版接口匿名返回 HTTP 200，包含以下字段。核对 [v1.3.8](https://github.com/max-doo/MultiChat-desk/releases/tag/v1.3.8)、[v1.3.7](https://github.com/max-doo/MultiChat-desk/releases/tag/v1.3.7) 和 [v1.3.1](https://github.com/max-doo/MultiChat-desk/releases/tag/v1.3.1) 可见，真实内容分别有分组长列表、开场说明和多层嵌套列表。每次按正文结构排版，不预设固定栏目或条数。

| 字段 | 使用规则 |
| --- | --- |
| `id`、`tag_name` | 固定本次候选。正式版只接受三段数字及可选 v 前缀，按数字比较，必须高于实际运行版本。保留原 tag 区分大小写。 |
| `name`、`published_at` | 标题默认 MultiDeck + tag，独立的发布标题保留在正文上方。日期本地化，缺失则省略。 |
| `body` | 获取完整 Markdown。只移除与弹窗标题完全重复的首行一级标题。缺失时显示“此版本未填写发布说明”，保留版本链接。 |
| `html_url` | 弹窗链接定位本次 Release。校验 HTTPS、仓库及 tag 路径或直接从已校验 tag 生成。设置中的 GitHub Releases 始终指向发布列表。 |
| `assets` | 只在该 Release 查找清单、签名及清单指定的精确文件名。包大小来自已验证清单。正文中的链接和文件名不能成为安装指令。 |

### 正文、网络和缓存

- 复用项目已有的 `react-markdown` 与 `remark-gfm`，支持段落、标题、列表、强调、行内代码、代码块和表格。不启用原始 HTML，禁用远程图片、脚本和自定义协议，正文链接限制为允许的 GitHub HTTPS 地址。其他地址保留可读文字。超长路径折行，宽表格和代码块局部滚动。下载进度变化不应重置正文滚动位置。
- 正式应用按仓库、Release ID 和 tag 缓存成功结果。启动 3 秒后检查，成功后 24 小时节流，前台恢复时补做过期检查，失败单独退避。手动检查忽略时间限制，同一时间合并请求。相同版本的说明修订可在下次检查刷新，无需重新生成安装包或签名。
- 同一轮检查只使用同一条 Release 的正文和资产。403、限流或超时可展示同版本缓存并标明过期；网页重定向只有 tag 时保留链接，不能填入另一版本的说明。无缓存时给出“重试”。正式应用不内置任何历史示例。下载中不允许后台检查替换目标。
- 接口提供的说明属于可编辑的展示信息，独立于签名清单。即使发布页被改写，也不能下发命令、切换到其他仓库或让未经授权的程序被执行。首次点击前如候选变了，重新展示对应版本并等待用户确认。

## 界面与状态

1. 标题栏沿用红色上箭头「更新」，点击打开应用级唯一弹窗。设置 → 关于与反馈 → 关于与更新，将「前往下载」换成蓝色「更新」，左侧常驻较弱的 [GitHub Releases ↗](https://github.com/max-doo/MultiChat-desk/releases)。即使没有新版或检查失败，发布列表也能打开。历史抽屉的 NEW 复用同一入口。
2. 复用 [Modal](../../src/renderer/src/components/ui/Modal.tsx) 的 lg、glass 和 85vh 最大高度，遵循 [DESIGN.md](../../DESIGN.md)。固定头部展示图标、目标版本、当前版本、日期、平台和包大小。中间只有正文滚动，底部固定 GitHub Release 链接、平台动作和必要后果提示。关闭、Esc 或点空白只收起，不中断下载。
3. Windows 点「下载更新」只下载和校验。可查看进度或切到后台；就绪后显示「立即重启」和「稍后安装」，后者保留已核验的安装包，不退出应用。macOS 提示“下载完成后将打开 DMG，请手动替换应用”，不出现重启按钮或任务阻塞演示。
4. 标题栏保留 `no-drag` 与窗口控制间距，下载数字等宽，未知总量只显示「下载中」。键盘焦点留在弹窗，退出回到触发点。屏幕阅读器只播报阶段变化。应用内所有入口共享同一个任务和同一份状态。

| 状态 | 标题栏 | 设置主按钮 | 行为 |
| --- | --- | --- | --- |
| 无新版、检查中 | 隐藏 | 检查更新 / 检查中… | 不主动弹窗，始终保留 GitHub Releases |
| 有新版 | ↑ 更新 | 更新 | 先看发布说明，不提前下载大包 |
| 下载、校验 | ↓ 36% / 校验中 | 查看进度 | 点开查看下载量。关闭后继续，重复点击不重复下载 |
| Windows 延后或工作未保存 | 待重启 | 待重启 | 解除阻塞后点击「立即重启」 |
| Windows 安装交接 | 安装中 | 禁用 | 不重复拉起 NSIS |
| macOS 打开磁盘映像 | 打开中 → 已下载 | 打开 DMG | 保留本地包，提供重新打开和手动替换提示 |
| 签名缺失、来源不可信或无匹配包 | 更新 / 失败 | 查看详情 | 只读说明或显示具体错误，不提供跳过验证 |
| 网络、空间、摘要异常 | 重试 / 失败 | 查看详情 | 保持旧版运行，清理损坏文件，重新获取清单并验签 |
| 新进程确认升级 | 隐藏 | 检查更新 | 展示实际版本，复用现有版本引导 |

## 自有密钥签名与发布

### 为什么选整包和一份清单

当前 [electron-builder 26 配置](../../electron-builder.yml) 已能构建 EXE 和 DMG。[官方内置 Ed25519 清单](https://www.electron.build/docs/features/signed-update-manifests/) 属于 [v27 预览版的变更](https://www.electron.build/docs/migration/v27-build-changes/)，核对稳定版 electron-updater 6.8.11、6.8.12 发行包未见该公钥配置。本期不切换预览工具链。沿用现有打包工具，由主进程共用一条下载和校验流程，末端分别交给 NSIS 和 macOS。首版仅做整包更新，不依赖差分、第二套平台清单或自建服务。

不把验签后的结果再交给会自行重新获取另一份未签名清单的更新器。主进程从验证过的同一份清单固定版本、资产和摘要，直到交接完成。今后若正式版工具原生支持相同信任边界，可单独评估替换。

### 清单与信任边界

每个正式 Release 包含最终的 Windows x64 EXE、macOS arm64 DMG、macOS x64 DMG，以及 `multideck-update.json` 和 `multideck-update.json.sig`。三个二进制可以来自不同构建任务，发布前必须来自同一提交和版本。清单示意如下，摘要为占位符，实际文件记录精确字节数。

```json
{
  "schema": 1,
  "appId": "com.multichat.app",
  "repository": "max-doo/MultiChat-desk",
  "channel": "stable",
  "tag": "v2.0.0",
  "version": "2.0.0",
  "files": [
    { "platform": "win32", "arch": "x64", "name": "MultiDeck.Setup.2.0.0.exe", "size": 144000000, "sha512": "<base64>" },
    { "platform": "darwin", "arch": "arm64", "name": "MultiDeck-2.0.0-arm64.dmg", "size": 152000000, "sha512": "<base64>" },
    { "platform": "darwin", "arch": "x64", "name": "MultiDeck-2.0.0-x64.dmg", "size": 156000000, "sha512": "<base64>" }
  ]
}
```

1. 发布端为最终文件生成 SHA-512，输出 UTF-8 JSON。用 [Node.js crypto 的 Ed25519](https://nodejs.org/api/crypto.html#cryptosignalgorithm-data-key-callback) 对文件原始字节做分离签名，`.sig` 保存 Base64 编码的签名。签名之后不再改换行、文件名或包内容。私钥由维护者离线保存或放在隔离的受保护签名环境，不进入仓库、应用、构建输出或日志。发布权限与签名权限分开。
2. 客户端内置可信公钥，仅从固定仓库该 tag 获取限长清单和签名。先用公钥验证原始字节，再解析 JSON。拒绝未知格式、错误应用身份、非正式渠道、版本或 tag 不一致、同版和降级。每个系统和架构只允许一个匹配项，文件名只接受安全的单段名称及对应扩展名，拒绝路径和外部 URL。对照 Release 资产名称、大小，按固定仓库与 tag 构造下载地址。跳转只允许 GitHub 的 HTTPS 资产分发域，不转发凭据。
3. 用户确认后写入用户私有更新缓存的唯一临时文件，按真实接收字节更新进度。超过声明大小立即停止。关闭写入后核对完整字节数及 SHA-512，成功才移到待安装位置。缓存复用、稍后重启或重新打开 DMG 都需在交接前重新核对清单签名与文件摘要。仅主进程可选定本地路径，禁止让渲染层指定可执行文件。
4. 缺签名、错签、文件被替换或架构不匹配就终止对应操作，不回退到未验证的下载地址。应用保留版本说明和发布页入口。签名能约束二进制来源和完整性，无法保证发布渠道永不被阻断，也无法替代系统发行者信誉。
5. 计划轮换时，用旧私钥签发内置新旧公钥的过渡版，覆盖期内保证存量客户端仍有可验证的升级路径。切换前确认旧客户端能够取得过渡版，否则明确要求手动安装新基线。私钥丢失或疑似泄露时停止发布，经独立可信渠道重新分发可信基线，不能仅凭同一发布页宣告新公钥。

## 平台安装与恢复

### Windows x64

便携版仅检查版本、展示说明和 GitHub Releases 链接，不恢复安装包状态，不在应用内下载或运行 NSIS；用户手动下载并替换便携包。

接收更新的安装版沿用 `com.multichat.app`、原目录及安装范围。[NSIS 脚本](../../build/installer.nsh) 保留首次安装向导。更新时由主进程用固定参数直接启动已验证 EXE，目标为静默覆盖、升级模式和安装后仅启动一次。当前 electron-builder 26.15.3 的 NSIS 模板对应 `/S`、`--updated`、`--force-run`，须用实际构建验证。不得从 Release 正文或清单接受启动参数。新进程由安装器启动，旧进程不再另外调用 `app.relaunch()`。

当前安装脚本在跳过向导时默认将 CLI 加入 PATH，卸载路径会移除 CLI。升级需在旧版卸载前读取原选择，安装结束后保持开启或关闭不变。核对快捷方式、安装范围、`.install-stamp` 引导及数据目录。未购买 Authenticode 证书时，Windows 仍可能提示未知发布者，部分设备策略可能拦截。自有签名不会消除 [SmartScreen 信誉提示](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)。用户拒绝授权或安装器启动失败时应保留恢复路径。

#### 下载完成后的退出保护

用户可能在下载期间开始编辑文档或执行任务，所以**最后一次退出检查必须发生在下载之后**。所有入口共用这条路径。

1. 包就绪时检查 Agent、终端前台命令、后台生成、未完成回复采集以及会中断的下载。只要有不能安全恢复的工作，或无法确认其状态，保留「待重启」，展示具体原因，不杀任务。不在任务稍后结束时突然退出。应用已隐藏到托盘时也保留待重启。
2. 进入短暂的退出准备阶段，阻止新增写入和任务。复用 [App.tsx](../../src/renderer/src/App.tsx) 的历史、面板缓冲、Markdown、批注、HTML / Office 离开确认和活动文件保存。需要用户裁决时先让出升级弹窗。保存失败、用户拒绝、渲染层超时或失联都中止交接，恢复编辑，保留已验证包。再次点「立即重启」重新检查。
3. [主进程退出握手](../../src/main/index.ts) 需要区分普通退出和升级退出。收到本轮允许后重新核对包，持久化目标版本并仅启动一次安装器。启动失败立即解除冻结。启动成功后让 [窗口关闭逻辑](../../src/main/webviewManager.ts) 放行，避免隐藏到托盘，复用 [will-quit 清理屏障](../../src/main/ipcHandlers.ts)。安装器必须等待旧进程释放文件，不强杀仍在保存的应用。
4. 若交接后旧进程已退出，下次启动比较实际版本和目标版本。若仍为旧版，提示“更新未完成”，允许重试，禁止自动反复安装。普通退出、崩溃和重新启动都不继承上次自动重启授权。

### macOS

[Electron 自动更新](https://www.electronjs.org/docs/latest/api/auto-updater#macos) 依赖已签名的应用。项目的 Ed25519 清单只验证更新包来源，不授予 Developer ID 身份。保持[现有两个架构的 DMG 工作流](../../.github/workflows/build-macos.yml)，不要求 ZIP、Squirrel.Mac 或静默替换。

主进程根据设备架构选清单记录，覆盖 Intel、Apple Silicon 原生和 Rosetta 转译场景。下载校验完成后用系统默认方式打开对应 DMG，不主动退出应用，不写入「应用程序」，不更改系统安全设置。用户仍可先保存文档和结束任务，再退出并拖动替换。打开失败时提供「重新打开 DMG」和「在访达中显示」。系统安全提示仍可能出现，原版本在用户替换并再次启动之前保持有效。

## 工程落点

- [checker.ts](../../src/main/updater/checker.ts) 启动延迟 3 秒，按上次尝试时间做 24 小时节流，支持手动强制检查、请求合并、缓存和 403 时的网页重定向。它只取正式版版本号与链接。当前 `ready` 代表检查结束，不能用来表示可安装。
- [Layout.tsx](../../src/renderer/src/components/Layout.tsx) 内四处布局共用 UpdateBadge。[关于与更新](../../src/renderer/src/components/AboutSection.tsx) 的「前往下载」和 [历史抽屉](../../src/renderer/src/components/HistoryDrawer.tsx) 的 NEW 也直接打开发布页。[设置页](../../src/renderer/src/pages/SettingsPage.tsx) 的「关于与反馈」另有 NEW 标记。入口需要一起收口。

| 位置 | 职责 |
| --- | --- |
| [主进程更新模块](../../src/main/updater/checker.ts) | 复用调度与缓存，分离发布信息、清单验签、整包下载和平台交接。对每个候选只允许一个任务，进度留在内存，禁止持久化自动安装授权。 |
| [更新 IPC 所在域](../../src/main/ipc/automationSession.ts) | 复用 `update:get-state`、`update:check`、`update:state`，新增 `update:start`、Windows 的 `update:defer` 与 `update:install`、macOS 的 `update:open-dmg` 与 `update:reveal-dmg`。核对主窗口主框架、候选 ID、平台和阶段，拒绝过期请求。统一返回 `{ success, data?, error? }`。 |
| [preload](../../src/preload/index.ts) 与 [渲染层 hook](../../src/renderer/src/hooks/useUpdateState.ts) | 使用共享 UpdateState 类型并核对双方全局声明。快照和推送带递增序号，旧快照不能覆盖新进度。进度只更新内存，按整数变化或约 250 ms 合并广播。 |
| [Layout](../../src/renderer/src/components/Layout.tsx) 和各入口 | 在主窗口挂一个弹窗，复用现有状态订阅和外链能力。设置、标题栏和历史抽屉不能各自创建下载。与已有版本引导、退出确认互斥。 |

检查和执行分开表达。候选包含版本、日期、正文、发布页链接、平台、大小与可用动作。下载状态区分 `downloading`、`verifying`，随后 Windows 进入 `readyToInstall` 或 `installing`，macOS 进入 `openingDmg` 和 `dmgReady`。错误携带阶段、原因和允许的恢复操作。普通检查结束不等于安装就绪。

## 开发交接

开发入口为本节、[交互原型](../prototypes/in-app-update.html) 和 [本地验收手册](in-app-update-acceptance.md)。按下列顺序交付；每一步可单独验证。表中的新增文件为建议位置，允许在现有模块内合并小函数。生产签名私钥由维护者掌管，开发和验收一律使用临时测试密钥，不以是否持有生产私钥阻塞本地开发。

| 顺序 | 改动和输出 | 退出条件 |
| --- | --- | --- |
| 1. 数据与发现 | 新增 `src/shared/types/update.ts`，收敛 checker 和 preload 的重复类型。重构现有检查器，保留 `updateCheckCache` 旧记录的安全读取，补充 GitHub 字段与过期策略。 | 单独启动应用可看到正确 Release 及正文。旧缓存不会产生可执行操作，其他窗口无写权限。 |
| 2. 清单与签名 | 增加发布脚本 `scripts/sign-update.mjs` 以及主进程清单验证函数。用两份独立测试向量交叉验证签名端和客户端，禁止仅用同一段错误实现自签自验。 | 本地手册 S 组通过，签名错误时服务端没有包请求。 |
| 3. 下载和状态 | 在 `src/main/updater/` 实现单任务控制、流式下载、完整性检查、缓存恢复和平台交接。先接入开发态只记录交接意图的模式。 | D 组通过，网络及磁盘异常能重试，同一任务最多一次交接。 |
| 4. 界面和 IPC | 同步域文件、preload、[全局声明](../../src/preload/index.d.ts)、[渲染类型](../../src/renderer/src/env.d.ts) 及所有入口。新增单个 `UpdateModal.tsx`，挂在主窗口 Layout。 | U 组通过，弹窗和原型一致，切换页面或关闭抽屉不影响下载。 |
| 5. Windows | 串接退出握手、保存失败保护、NSIS CLI 选项保留、安装后启动和版本确认。核对 `electron-builder.yml` 的应用身份及最终产物名。 | W 组在隔离系统验证 A → B，不能用开发版或解压目录替代。 |
| 6. macOS 与发布 | 打通当前 DMG 流水线产物汇总、架构匹配、打开与重新定位。维护构建与发布文档，运行正式配置隔离检查。 | M 组实际 Mac 验收，P 组发布演练；未运行的场景单列，不推送仓库或公开发版。 |

### 跨进程约定

保留已有 `window.api.updateGetState()`、`updateCheck()` 和 `onUpdateStateChange()`，将快照统一为下列形状。生产端的检查和执行分别记录，后台刷新不覆盖下载状态。首版不引入新的全局状态框架。

```ts
type UpdatePhase =
  | 'idle' | 'checking' | 'upToDate' | 'available' | 'unavailable'
  | 'downloading' | 'verifying' | 'readyToInstall' | 'preparingQuit'
  | 'installing' | 'openingDmg' | 'dmgReady' | 'error'

type UpdateProblem =
  | 'CHECK_FAILED' | 'RATE_LIMITED' | 'STALE_TARGET' | 'UNSUPPORTED'
  | 'MISSING_ASSET' | 'BAD_SIGNATURE' | 'BAD_MANIFEST' | 'DOWNLOAD_FAILED'
  | 'NO_SPACE' | 'HASH_MISMATCH' | 'WORK_ACTIVE' | 'SAVE_DECLINED'
  | 'SAVE_FAILED' | 'QUIT_TIMEOUT' | 'LAUNCH_FAILED' | 'VERSION_UNCHANGED'

interface UpdateState {
  revision: number
  phase: UpdatePhase
  currentVersion: string
  candidate?: {
    id: string
    tag: string
    version: string
    name?: string
    publishedAt?: string
    body: string
    releaseUrl: string
    stale: boolean
    target: 'win-x64' | 'mac-arm64' | 'mac-x64' | null
    size?: number
  }
  progress?: { received: number; total?: number }
  autoRestart: boolean
  problem?: { code: UpdateProblem; reason?: string }
  lastAttemptAt?: number
  lastSuccessAt?: number
}
```

`id` 是主进程给本轮候选分配的不透明 ID。主进程私下绑定 Release ID、tag、选中文件和清单摘要，任何一项变化就作废旧 ID。IPC 只给出可展示字段；不得传输任意路径、重定向地址、命令、签名密钥、原始异常或终端命令行。未验签候选可以阅读，不能开始下载。对旧的 `result.hasUpdate`、`status === 'ready'` 和 `releaseUrl` 消费点全部迁移，搜索确认没有漏掉工作台或设置导航的分支。

| 调用 | 合法阶段与主进程行为 |
| --- | --- |
| `update:get-state`、`update:check` | 无参数。前者返回快照；后者强制检查并合并并发。在活动下载、校验或交接时直接返回当前状态。 |
| `update:start({ candidateId })` | `available` 时启动。重试前先刷新签名和目标，若目标变化则回到说明页。重复点同一候选返回现有任务，另一候选返回 `STALE_TARGET`。 |
| `update:defer({ candidateId })` | 仅保留旧前端契约；Windows 下载与校验默认不会自动重启。「稍后安装」关闭弹窗并保留已验证包。 |
| `update:install({ candidateId })` | 仅 Windows 在 `readyToInstall` 接受。重新检查活动工作、签名和摘要，再发起本轮退出准备。 |
| `update:open-dmg`、`update:reveal-dmg` | 参数同上，仅 macOS 对已验证且仍存在的缓存包有效。打开失败保留 `dmgReady` 和错误信息，找不到文件则清除记录，允许重下。 |
| `update:state` | 由主进程发给主窗口；先订阅再拉取快照，忽略同一进程内过期 revision，卸载时解绑。下载进度最多每 250 ms 推送一次，切换阶段立即推送。 |

写操作只从主窗口主框架、当前合法阶段接受，拒绝其他窗口、Webview、子框架和畸形参数。IPC 返回 `{ success, data?: UpdateState, error?: string }`；启动命令在主进程接受任务后立即返回，后续结果靠状态推送。可见错误使用短中文文案，详细原因用白名单错误码。更新弹窗打开状态留在渲染层，订阅不因弹窗关闭而结束。

### 关键转换和恢复规则

| 触发 | 转换与副作用 |
| --- | --- |
| 首次发现 | `idle → checking → upToDate / available / unavailable / error`。检查阶段可并行获取小清单和签名，绝不获取 EXE 或 DMG。只有新版本、来源有效、平台匹配同时成立才为 available。 |
| 用户开始 | `available → downloading → verifying`。锁定候选，创建新任务标识。Windows 默认 autoRestart 为 true，macOS 始终 false。重试产生新任务，旧回调不得更新状态。 |
| Windows 已验证 | 进入 `readyToInstall`，不自动安装。只有用户点击「立即重启」才进入 `preparingQuit → installing`。拒绝保存或繁忙带原因退回 readyToInstall，任务结束不自动再试。 |
| Mac 已验证 | `verifying → openingDmg → dmgReady`。应用版本保持不变。失败时不得通过打开父目录以外的任意路径兜底。 |
| 中断 | 退出应用终止在途请求并释放写句柄。删除本次拥有的未完成文件；异常退出遗留的临时文件在下次初始化清理。首版重试从头下载，不承诺断点续传。 |
| 再次启动 | 先核对上次交接记录与实际版本，再恢复缓存。实际版本不低于目标即清账；旧版继续运行显示未完成。有效待安装包可回到待安装或已下载，但不得自行安装、打开 DMG 或重放退出授权。未验真的旧发布缓存和历史网络错误不在启动时点亮红标；真实安装失败和校验错误仍可见。 |

检查沿用 10 秒超时。资产流单独设置 30 秒无有效数据超时，收到数据后续期，慢速大包不套用检查超时。响应只接受预期的 HTTP 成功状态，首版从零下载，不拼接分段响应。重定向逐跳校验，初始地址必须来自固定仓库与 tag；仅允许经实际验证的 GitHub 资产 HTTPS 主机，限制 5 跳。限流尊重 Retry-After 或重置时间，不在后台密集重试。正式更新不读取共享 AI 登录 Cookie。

清单建议上限 64 KiB、签名文件 1 KiB，Ed25519 解码后恰好 64 字节；SHA-512 也必须为 64 字节。生产包非空、长度为正安全整数，首版上限建议 1 GiB。标签和文件名不得包含目录、转义分隔符或 URL。缓存放在主进程 userData 下专用的 `updates/`，用随机私有子目录和排他创建的临时文件，同卷原子改名。保存原始清单、签名和已验证包，持久记录仅存版本及相对标识；恢复时确认路径未逃出更新根，拒绝链接或重解析点替换。先完成新包验证再清理旧目标，最多一个就绪包。不能误删用户下载目录、工作区文件或正在被安装器使用的文件。

### 退出协调的具体落点

- [主进程入口](../../src/main/index.ts) 保持普通退出与备份恢复语义。在现有 `app:quit-requested / app:quit-response` 上加 `{ requestId, reason: 'quit' | 'update' }` 和对应 `{ requestId, allow }`，同步 preload 和 App.tsx。只允许一个待答复请求，迟到、重复、跨窗口响应无效。若守卫未就绪、窗口销毁或超时未答复（建议 60 秒），终止本轮升级交接，保留已验证包，不能默认允许退出。用户取消不要被旧回复放行。
- [App.tsx](../../src/renderer/src/App.tsx) 里现有面板缓冲 Promise 拒绝时有 `baseRespond(allow)` 分支；升级路径必须拒绝退出。历史队列、面板缓冲、文档、批注任一路失败或 HTML / Office leave guard 取消都要明确回复。准备期间阻止新的任务和编辑，退出失败解除冻结。不要在校验和保存之前设置 quitConfirmed、销毁托盘或 shutdown 服务。
- [IPC 编排器](../../src/main/ipcHandlers.ts) 持有 Agent、终端、网页下载、导图和拆解实例。用一个只读阻塞查询把所需信息交给更新模块。涉及入口协作时走 [IpcContext](../../src/main/ipc/context.ts)，保持 IPC 域之间无互相导入。只返回原因和数量。检查所有会话及后台 Worker、等待审批和排队工作，不能仅看当前面板或用“存在会话”推断忙碌。
- [TerminalService](../../src/main/services/TerminalService.ts) 已有 list 与 getProcessTrees，当前查询失败可能得到空数组。进程树无法证明 shell 内建命令已经空闲；对无法明确判断的活动终端，停止自动重启并提示先处理终端，禁止静默结束进程。导图和拆解先看 getTask 的阶段；页面回复采集由渲染层守卫补查，不能把更新下载本身计作用户下载。
- 通过守卫后再次核对任务和包，确认 NSIS 进程实际启动成功再放行退出。Windows 安装目录必须来自可信的现有安装记录，不接收网页或用户数据拼出的命令参数；不通过 shell 拼接调用。若安装器与现有 will-quit 清理并发导致抢占或强制结束，改为在交接前先收齐未决写入，并验证安装器等待旧进程的行为。主窗口销毁之后的异常由下次启动恢复，不请求第二次安装。

升级退出请求只有在历史队列排空且未发生最终写入失败时才允许通过。同一窗口后一条保存成功不能掩盖先前被放弃的写入；检测到这类失败后，本次会话停用自动退出升级，保留已验签的安装包，供处理保存问题后正常退出并重开应用再用。普通退出路径不变。

### 发布端交付接口

建议新增的 `scripts/sign-update.mjs` 支持下面两种调用。它是开发交付项，当前仓库的 [generate-release-checksums.js](../../scripts/generate-release-checksums.js) 只计算 DMG 的 SHA-256，不能替代签名。生产密钥在可信签名环境生成并备份，签名机器从受保护文件读取私钥，不打印内容。仅将公钥放入应用主进程，固定 SPKI PEM 格式，私钥使用 PKCS#8 PEM。

```text
node scripts/sign-update.mjs sign --tag <tag> --dir <发布目录> --key-file <受保护的私钥文件路径>
node scripts/sign-update.mjs verify --tag <tag> --dir <发布目录> --public-key <公钥文件路径>
```

发布目录只放同一版本的最终产物。按本方案的三个规范文件名查找并逐一校验，拒绝缺件、重复、版本不一致及模糊的架构命名。sign 完成后立即用公钥自验，verify 独立回读磁盘文件、比较完整摘要与大小。已有签名不覆盖，失败以非零状态退出。不能把另一个 tag、本机旧 dist 或下载链接中的文件意外带入。打包前确保应用内置的公钥指纹与发布端匹配，CI 日志只显示公钥指纹。首个正式版本发布前按手册做本地交叉验证，验收不需要真实生产私钥。

## 发布和验收

### 首次上线和后续发版

1. 旧客户端只会跳转 GitHub，用户首次需要手动安装含可信公钥和更新功能的版本 A。第一个能通过应用内更新获得的版本是 B。公开的 v1.3.8 仅含一个 EXE 和两个 DMG，无法验证新清单。演示版本与正式发版版本独立。
2. 维护者正常写 GitHub Release Markdown。先建草稿，构建最终 Windows 和 Mac 资产。现有 Windows 本地文件名包含空格，GitHub 资产用点分隔，应在签名前固定最终文件名。当前 Mac 工作流上传的是 Actions 临时产物，需要将两个架构汇总至同一正式 Release。
3. 签名端核对同一提交、版本、架构和文件，生成并签署一份清单。上传后回读草稿资产进行验签及大小、哈希比对，确认无误再发布。发布后匿名复查正文、清单、签名和各目标可访问。GitHub Token、私钥和临时下载 URL 不进入客户端或日志。
4. 正式发布后不移动 tag 或替换同版本安装包。按 [GitHub 不可变发布机制](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) 评估资产保护。问题版本用更高版本修复，避免自动降级。仅更新正文不改变已签名文件。

### 验收矩阵

| 场景 | 通过条件 |
| --- | --- |
| Release 内容 | 最新与历史版本的标题、时间、正文、链接一致。长列表、空正文、表格、含原始 HTML、危险链接、403、超时和缓存过期均有安全结果。 |
| 界面 | 四处标题栏、设置和历史抽屉共享一个弹窗。关闭不打断下载，切页不重置进度。两套主题、窄窗口、键盘操作可用。 |
| 验签 | 真实测试密钥的正常签名通过；改一字节、错公钥、缺签名、旧版重放、跨平台包、同名文件被替换和缓存被篡改全部阻断，不启动或打开文件。 |
| Windows A → B | 标准用户、自定义目录、权限提示、CLI 开关、拒绝授权、安装失败均验证。安全保存、待重启、托盘及任务阻塞无数据损失，成功后仅一个新版主窗口。 |
| macOS A → B | 分别验证 Intel、Apple Silicon 和 Rosetta，下载正确 DMG，打开后不退出、不误报成功。手动替换再启动才能确认 B；取消、磁盘不足和打开失败可恢复。 |

原型用于检查实际发布正文和交互，安装行为为模拟。正式开发需要用隔离测试源、独立测试密钥和两个不同版本实包验证全链路，不能以开发态界面通过替代。
