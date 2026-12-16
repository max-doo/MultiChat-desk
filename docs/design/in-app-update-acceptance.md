# MultiDeck 应用内更新本地验收手册

> Created: 2026-12-16 10:48 (+08:00)

[开发方案](in-app-update.md) · [交互原型](../prototypes/in-app-update.html) · [附录中的本地更新源](#附录本地更新源)

本手册用于功能开发和交付前复测。**不需要公开测试 Release、真实账号、生产私钥或购买系统证书。** 原型和本地更新源现在可以独立运行。涉及应用的命令须等开发 Agent 完成对应接线；下文约定的测试构建标志、签名命令和新版 UI 都是待开发内容。

| 层次 | 环境与输入 | 通过能证明什么 |
| --- | --- | --- |
| 0. 原型 | 浏览器打开本地 HTML | 真正的 Release 数据、布局和模拟交互 |
| 1. 联调 | 独立 dev 实例 + 本机 HTTP 源 + 随机测试密钥 + 虚拟包 | 实际客户端能获取、验签、下载、拦错并在正确时间请求交接。绝不执行虚拟包 |
| 2. 安装回归 | 干净隔离系统，安装版 9.8.0 升到 9.8.1 | 文件、进程、数据、NSIS 重启或 DMG 替换实际有效 |
| 3. 发布演练 | 正式配置构建，独立测试签名目录和公开 API 只读检查 | 测试入口已隔离，签名工具、命名、版本和发布约束一致 |

这些是不同结论。未完成的层次写「未执行」并注明阻塞。Windows 只能测试 Mac 的选包、状态和模拟交接，无法给出 macOS 实包通过结论。

## 0. 原型与公开数据

1. 打开原型，等待底部出现“GitHub 实时数据”。在同一网络打开 [最新版 API](https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest)，比对 tag、发布时间、正文首尾和对应架构的资产大小。刷新按钮应获取新响应。切换历史版本后确认 GitHub Release 链接也变更，正文回到顶部。
2. 切换 v1.3.8、v1.3.7 和 v1.3.1，分别查看长分组、首段说明和嵌套列表。断网刷新时底部应标注快照。关闭后点击标题栏和设置的「更新」，切换 Apple 芯片与 Intel，对照不同按钮和包大小。
3. 测试下载、稍后安装、签名无效、任务阻塞和两种主题。确认没有触发真实下载或退出。通过此层后继续在 Electron 中复测，浏览器截图只能作为界面参考。

## 1. 环境和隔离

### 测试构建约定

开发 Agent 为更新模块提供三种**构建时**配置。建议在 [electron.vite.config.ts](../../electron.vite.config.ts) 的 main 构建中以常量注入经过验证的配置。测试参数仅由构建进程读取，不能在已安装客户端运行时改写；不新增用户设置、通用下载 IPC 或跳过验签开关。

| 配置 | 触发和边界 |
| --- | --- |
| 正式 | 缺省使用固定 GitHub 仓库、HTTPS、正式公钥和真实平台。正式发包缺可信公钥时阻止发布；普通未配钥的开发环境仍能显示说明。拒绝运行时环境变量、argv、URL 和用户配置对端点或密钥的覆盖。 |
| `MULTIDECK_OTA_BUILD=dev-test` | 仅开发态允许；固定 API 和资产根为 `http://127.0.0.1:18761`，只允许该主机和端口。构建时读取 `scratch/ota-lab/test-public.pem`。复用完整签名、下载、退出守卫，唯一替代点是安装器启动或 DMG 打开。记录一次 would-install 或 would-open，然后解除冻结，不退出、不运行文件。 |
| `MULTIDECK_OTA_BUILD=package-test` | 仅隔离系统的显式测试构建。相同测试源、公钥、真实系统交接，仅允许版本 9.8.0 与 9.8.1。构建物标识为本地测试，输出到 scratch 下独立路径，发布任务拒收。仍保留真实 appId 以验证覆盖升级。 |

本地源复用正式端点路径 `/repos/max-doo/MultiChat-desk/releases/latest` 和 `/releases/download/<tag>/<name>`。如有 403 重定向兜底，测试模式也收敛到本地并允许返回 404，不接触真实 GitHub。不要把 127.0.0.1 加入正式白名单。不要在测试模式跳过签名、哈希、架构、版本、IPC 发送者检查或数据保护。仅在 dev-test 可以用纯函数输入覆盖平台矩阵。验证正式包时还要确认主进程产物没有回环地址、测试公钥或可选任意更新源的分支。

**隔离要求。** [dev:instance](../../scripts/dev-instance.mjs) 只隔离开发态。[instanceContext.ts](../../src/main/instanceContext.ts) 对打包版直接返回空实例 ID。正式 appId、卸载注册项、PATH、托盘、旧数据迁移都可能影响日常安装。实包必须在独立 Windows 虚拟机或可回滚的干净测试系统进行，Mac 使用隔离 Mac 环境。测试源在同一台来宾系统中运行，不能把服务暴露到局域网。禁止在日用系统用 `MULTIDECK_INSTANCE` 冒充实包隔离。

### 准备本地源

在仓库根目录运行下列 PowerShell，将附录中唯一的 JavaScript 代码块提取到忽略目录。已有脚本时先比较，避免覆盖手工修改。测试源只用 Node 内置模块。推荐 Node 24 和项目锁定的 pnpm 版本。

```powershell
$lab = Join-Path (Get-Location) 'scratch/ota-lab'
New-Item -ItemType Directory -Force -Path $lab | Out-Null
$doc = Get-Content -Raw -Encoding utf8 docs/design/in-app-update-acceptance.md
$code = [regex]::Match($doc, '(?ms)^\x60{3}js\r?\n(.*?)^\x60{3}').Groups[1].Value
if (-not $code) { throw '未找到测试源代码块' }
$file = Join-Path $lab 'server.mjs'
if (Test-Path -LiteralPath $file) {
    if ((Get-Content -Raw -Encoding utf8 $file).Replace("`r","").Trim() -ne $code.Replace("`r","").Trim()) { throw '已有不同版本，请先核对' }
} else {
    [IO.File]::WriteAllText($file, $code, [Text.UTF8Encoding]::new($false))
}
Set-Content -LiteralPath "$lab/case.txt" -Value ok -Encoding ascii
node scratch/ota-lab/server.mjs
```

看到 `DUMMY, NEVER EXECUTE` 后保持该终端运行。每次启动生成新的内存私钥，仅输出测试公钥。重启服务须重新启动 dev 构建或重建 A、B，避免公钥不匹配。模式切换只写 `case.txt`，不用重启服务。默认包是 4 MiB 重复字节，**不得执行**。该源只测试更新协议，不访问生产仓库或系统安装目录。

在另一个终端做一次连通性检查，然后启动隔离客户端。切换模式示例中的 `bad-signature` 可以替换为表中的其他名称。切换后手动检查，等待当前请求结束再切换。已下载包可能命中缓存，下载类负例用新的实例 ID 或恢复干净快照，避免测到旧包。

```powershell
$api = 'http://127.0.0.1:18761/repos/max-doo/MultiChat-desk/releases/latest'
(Invoke-RestMethod $api).assets | Select-Object name,size
$env:MULTIDECK_OTA_BUILD = 'dev-test'
pnpm run dev:instance ota-preview
```

```powershell
Set-Content -LiteralPath scratch/ota-lab/case.txt -Value bad-signature -Encoding ascii
```

### 本地更新源响应与客户端断言

| 编号 | case.txt 或输入 | 操作与预期 |
| --- | --- | --- |
| S01 | `ok` | 9.8.1 高于运行版本。检查只请求 API、清单和签名。打开说明或取消不产生二进制 GET。点击一次才出现一个对应平台的包请求。 |
| S02 | `same` / `older` / `pre` | same 使用 A 版 9.8.0，比对时使用已安装 A 或给版本比较函数传 9.8.0；older 为 1.0.0；pre 标记预发布。均不出现可安装候选，无安装包请求。 |
| S03 | `unsigned` / `bad-signature` | 缺签名或用本轮私钥签署后改一个签名字节。只可读说明，无包请求、临时可执行文件或交接事件。 |
| S04 | `mismatch` / `missing` | 有效签名但清单版本与 tag 不符，或清单无文件。报版本不符或无对应资源，无包请求。 |
| S05 | `corrupt` | 清单和长度正确，流中翻转一个字节。下载后报告 HASH_MISMATCH，清理临时文件，零交接。恢复 ok 后重试可成功。 |
| S06 | 纯函数附加输入 | 单独传入错公钥、签名后改换行、重复平台记录、跨仓库、非法路径、超限长度、错误算法、错误扩展名及不允许的重定向。全部拒绝。此行不由 case.txt 模拟。 |
| S07 | `empty` / `limited` | 空正文仍有版本与链接。403 后不能使用缓存执行安装；无缓存显示重试，有缓存标明过期。恢复 ok 后手动检查可继续。 |
| D01 | `slow` | 约 40 秒。20% 附近关弹窗，切换工作台和设置，继续编辑。约 60% 再点胶囊，进度连续，标题栏与详情一致，连续点击不增加 GET。 |
| D02 | `cut` | 传输到一半服务端断开。显示下载失败，清理半包，旧版可操作；切回 ok 完整重试，不重复启动。 |
| D03 | `ok` + 本地篡改 | 点「稍后安装」，仅在隔离测试缓存中改掉已验证文件的一个字节，再点安装；不得执行。核对缓存记录损坏、丢失文件和链接替换也被拒绝。 |
| D04 | 本地故障注入 | 测试中让写入适配器返回 ENOSPC、让流长期无数据、让启动适配器拒绝。禁止填满真实磁盘。分别验证明确错误、超时、可重试和操作解冻。 |
| D05 | `slow` + 普通退出 | 下载未完成时从托盘退出，重新启动。无自动执行、僵尸任务或残留可执行半包。重新开始使用新任务标识。 |

### 界面和契约验收

| 编号 | 操作 | 通过条件 |
| --- | --- | --- |
| U01 | 主页面、工作台左右栏收起与展开、历史抽屉 NEW、设置「关于与反馈」依次进入 | 每次仅有一个弹窗；设置主按钮「更新」，GitHub Releases 常驻；胶囊不遮挡标题栏控件，单击不触发拖动 |
| U02 | 使用 ok 的长正文滚至“末行标记”，随后开始下载并重开 | 表头和底部操作固定，滚动区域可读，危险链接不可点击、无远程图片请求。进度推送不把正在阅读的正文拉回顶部 |
| U03 | 浅色、深色、小窗口及 125% 缩放，键盘 Tab、Shift+Tab、Esc | 无遮挡或横向溢出。焦点不穿透弹窗，关闭后回到入口。普通关闭不撤销已授权下载 |
| U04 | 制造过期快照、重复 start、错误 candidateId、子框架或非主窗口调用 | revision 单调；过期请求、非可信发送者、任意路径参数被拒绝，无额外网络请求和交接 |
| U05 | 查看后台检查失败、有效缓存、旧版 updateCheckCache、离线重启与新版本启动 | 不把检查完成误判为就绪；旧缓存需重新验证。升级确认后移除旧胶囊，无重复引导 |

## 2. Windows 实包 A → B

### 准备两个版本

在虚拟机内使用干净项目副本和测试用户，确认没有日用 MultiDeck、旧版 MultiChat、工作区或登录数据。保存干净系统快照。Windows 测试使用 x64 安装版。若测试源和应用在不同环境，127.0.0.1 不互通，应在来宾内运行测试源。确认已提取附录脚本，停止之前的虚拟包服务，移走上轮测试目录中的 B 文件或使用干净的实验目录。不要覆盖旧证据。

**顺序不可颠倒。** 先启动实包源产生本轮公钥，再构建 A 和 B。保持源进程运行；它在第一次请求时才读取 B，随后将文件保留在内存中。重启服务会换密钥，不能沿用旧 A 的内置公钥。

```powershell
Set-Content -LiteralPath scratch/ota-lab/case.txt -Value ok -Encoding ascii
node scratch/ota-lab/server.mjs --real
```

另开 PowerShell，确认 `test-public.pem` 已生成。以下命令使用现有 electron-builder 的版本覆盖能力，不改仓库 package.json。测试版输出到独立目录。若实现另有版本注入点，必须让三处版本一致，即安装器版本、应用运行时版本和清单版本。每一步失败都应停止，不能复用旧产物。

```powershell
$env:MULTIDECK_OTA_BUILD = 'package-test'
pnpm run build
if ($LASTEXITCODE) { throw 'build failed' }
foreach ($v in '9.8.0','9.8.1') {
    $out = "scratch/ota-lab/win-$v"
    if (Test-Path -LiteralPath $out) { throw "已有输出 $out，请先保留上轮证据" }
    pnpm exec electron-builder --win nsis --x64 --config electron-builder.yml "-c.extraMetadata.version=$v" "-c.directories.output=$out" --publish never
    if ($LASTEXITCODE) { throw "pack $v failed" }
    $exe = @(Get-ChildItem -LiteralPath $out -File -Filter '*.exe')
    if ($exe.Count -ne 1) { throw "缺少唯一 EXE $v" }
    $dest = if ($v -eq '9.8.0') { 'scratch/ota-lab/A.exe' } else { 'scratch/ota-lab/B.exe' }
    [IO.File]::Copy($exe[0].FullName, (Join-Path (Get-Location) $dest), $false)
    $exe[0].VersionInfo | Select-Object ProductVersion,FileVersion
    Get-FileHash -LiteralPath $dest -Algorithm SHA512
}
Remove-Item Env:MULTIDECK_OTA_BUILD
```

确认 A、B 产物版本分别正确，只有 B 在测试源的映射中。安装 A 之前访问本地 API，检查 tag 是 v9.8.1，EXE 的字节数等于 B.exe。若完整性校验需要对照，PowerShell Get-FileHash 默认输出十六进制，清单是 Base64，需对同一字节串做编码转换后再比较。

### 正常升级和反例

1. 在来宾中手动安装 A，记录安装路径、安装范围、权限和 CLI 勾选状态。首次启动后在设置确认当前版本为 9.8.0。只创建无敏感信息的测试笔记、未保存文档和偏好设置，记下文件内容、SHA-256、版本及路径。保留可恢复的 A 环境。恢复快照如果导致密钥变化，重新构建两版。
2. 先设置 `bad-signature` 跑 W02，再切换 `slow` 跑 W03，最后执行 W01。由于缓存会影响请求次数，其他独立反例从干净 A 重新开始。用测试源日志、客户端阶段记录、安装器和主进程启动证据互证。
3. 不把 Chromium 子进程当成重复主进程。核对主窗口、进程角色、安装路径和实际版本。测试完成后退出测试版、停止本地服务、回滚来宾；正式构建前在无测试标志的干净环境重建 main/preload/renderer。

| 编号 | 操作 | 必须观察到的证据 |
| --- | --- | --- |
| W01 | 点「下载更新」，等校验完成后再点「立即重启」 | 在第二次明确点击前，应用不退出且 NSIS 零启动；确认后守卫通过，NSIS 仅启动一次，A 退出，B 自动打开。设置 9.8.1，旧胶囊消失，测试数据与自定义安装位置保留 |
| W02 | 错签、缺签名、坏包各一次 | 前两者无二进制请求，后者有下载但无安装器。A 留在原窗口，可以继续编辑 |
| W03 | 校验完成点「稍后安装」，随后从托盘普通退出再打开 | 不启动安装器；缓存重新校验后仍可主动点「立即重启」，不重复下载完整包 |
| W04 | 下载后半程编辑 Markdown、HTML 或 Office 文档，取消离开确认；再模拟一次保存失败 | 退出被否决，编辑内容、任务和托盘可用。解决后重新点击安装并在 B 验证最后一次修改 |
| W05 | 运行终端命令、后台 Worker 或网页采集，另测隐藏至托盘 | 不终止工作、无自动退出。工作结束后仍等待明确点击，不突然重启 |
| W06 | 在测试适配器中模拟启动失败、迟到响应、重复点击、拒绝授权、重启后仍是 A | 冻结解除，无循环重启和双安装器。旧版仍能运行或给出手动恢复入口 |
| W07 | 用不同快照覆盖默认目录、自定义含空格或中文的目录、CLI 原开与关、普通权限及需要授权环境 | 不改变原安装范围和 PATH 偏好，不嵌套安装目录，不重复快捷方式，授权弹窗单独记录；不能把系统拦截误记为成功 |
| W08 | B 启动后再次检查，随后正常退出 | 同版不再提示，无反复安装和多余进程。普通退出、关闭到托盘、备份恢复等原有退出语义未被破坏 |
| W09 | 运行发布配置的便携包，检测到更高版本；另在测试缓存夹具中预置已验证安装包 | 显示新版说明和 GitHub Releases 链接；不读取安装包缓存进入待重启，不请求资产，不提供应用内安装，调用开始或安装动作也不启动 NSIS。 |

W04 补充反例：历史队列某条写入连续两次失败，随后另一条成功。即使队列排空，也不得退出或启动安装器；保留已验证包，解除界面冻结。首次失败但重试成功则不应被误拦截。

## 3. macOS 实包验收

CI 的 Apple 芯片和 Intel 任务在上传前都必须挂载精确文件名的 DMG，核对内置应用标识、版本与主程序实际架构。此检查不运行应用，不等于系统签名、公证或实机验收。

在隔离 Mac 上复制本手册的 server.mjs 到相同目录。按 Windows 实包相同顺序先启动测试源，再打包、放置 B，最后访问 API。以下为 shell 示例。仓库当前 `pnpm run build:mac` 会先执行 `clean:store` 清理已有配置，本验收直接调用底层打包步骤。对每个架构在相应构建机执行，跨架构包不要混入同一构建输出。使用干净的测试目录，保留旧证据。

```sh
mkdir -p scratch/ota-lab
printf 'ok\n' > scratch/ota-lab/case.txt
node scratch/ota-lab/server.mjs --real
```

```sh
set -eu
export MULTIDECK_OTA_BUILD=package-test
arch=arm64  # Intel 测试机改为 x64
pnpm run generate:mac-assets
pnpm run build
for v in 9.8.0 9.8.1; do
  out="scratch/ota-lab/mac-$arch-$v"
  test ! -e "$out"
  pnpm exec electron-builder --mac dmg "--$arch" --config electron-builder.yml "-c.extraMetadata.version=$v" "-c.directories.output=$out" --publish never
  set -- "$out"/*.dmg
  test "$#" -eq 1 && test -f "$1" || exit 1
  dest="scratch/ota-lab/B-$arch.dmg"
  if [ "$v" = 9.8.0 ]; then dest="scratch/ota-lab/A-$arch.dmg"; fi
  test ! -e "$dest"
  cp "$1" "$dest"
  shasum -a 512 "$dest"
done
unset MULTIDECK_OTA_BUILD
```

| 编号 | 操作 | 通过条件 |
| --- | --- | --- |
| M01 | 从 A 的 DMG 安装至测试机「应用程序」，退出挂载镜像后打开 A。点击「下载更新」 | Apple 芯片选 arm64、Intel 选 x64，只有一个匹配的 DMG 请求。校验成功只打开磁盘映像，A 仍在运行且版本未变 |
| M02 | Apple 芯片机器用 x64 的 A 在 Rosetta 下启动，源中提供 arm64 的 B | 正确识别硬件，优先选择 arm64。缺匹配架构时明确不可用，不按文件顺序取错包 |
| M03 | 关闭 Finder 窗口，卸载磁盘映像，重新点击「打开 DMG」 | 重新验证缓存后才打开。文件缺失、校验失败、打开失败分别走重下、阻断、在访达中显示，不能自动退出 |
| M04 | 保留测试数据，用户自行退出 A，拖动应用替换后重新启动 | 设置显示 9.8.1，数据存在，旧胶囊消失。取消替换后仍是 A，未误报成功 |
| M05 | 模拟或遇到系统阻止启动、权限不足、只读路径 | 尊重系统限制，保留旧版和发布链接，记录具体提示。不得移除隔离属性或关闭系统保护来制造通过结果 |

## 4. 发布演练和交付证据

可重复的 OTA 自动化回归：`pnpm exec vitest run -c vitest.config.ota.ts`。这些测试包括退出守卫、便携版和验签，但不替代 Windows/macOS 实包验收。

- **P01 构建基线。** 使用 pnpm 完成 `pnpm run lint`、`pnpm exec tsc --noEmit -p tsconfig.node.json --composite false --incremental false`、对应 `tsconfig.web.json` 检查和 `pnpm run build`。记录退出码和已有错误。只在改动覆盖现有测试范围时跑对应 Vitest 配置。
- **P02 独立验签。** 用另一对仅供测试的 Ed25519 密钥运行开发方案中的 sign 和 verify，验证三个规范文件名、SHA-512 和清单签名。再把真实签名脚本的输出直接喂给客户端验证函数；改文件、改 tag、换公钥各一次，应失败。测试源自身签名通过不能代替生产脚本交叉验证。
- **P03 正式配置隔离。** 在未设置测试变量的干净进程重建发行配置。检查主进程 bundle、打包资源和公钥指纹，确认无测试私钥、测试公钥、回环更新地址、虚拟包和可配置跳过校验的选项。尝试在正式构建运行时设置测试变量，客户端必须仍请求固定 GitHub 仓库。严禁上传实验包。
- **P04 真实分发边界。** 本地回环只证明协议和客户端逻辑。用公共仓库匿名只读核对 latest、tag、资产 URL 和真实下载重定向域。首个带清单的正式版上线前，若尚无真实签名资产，记作待发布验证；只有获准发布后才能做公开端到端复核。不得为了验收移动现有 tag、改 Release 或借用生产凭据。

报告放在 `scratch/ota-lab/evidence/`，文件名按用例编号。每条记录系统和 CPU、代码提交、运行版本、测试模式、前置数据、操作、预期与实测、请求次数、阶段顺序、截图或日志路径、结论。W01 至少留 A 和 B 的版本页、同一路径、真实安装器启动及数据保留证据。M01 和 M04 分开留存。禁止附带凭据、会话正文或私钥。交付时单列未运行和被阻塞项、最短补测步骤。通过标准为目标平台关键成功路径和失败保护均有实测，不能只看构建绿色。

## 附录本地更新源

默认虚拟包只供 dev-test 使用。`--real` 只读取脚本目录内已准备好的 B 文件，不搜索工作区，也不运行任何文件。只绑定本机回环；服务仅用于本地隔离验收，完成后使用 Ctrl+C 停止。以下代码随手册交付，生成的脚本、公钥和证据只放 scratch。

```js
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const dir = fileURLToPath(new URL('.', import.meta.url))
const root = 'http://127.0.0.1:18761'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const sha = data => createHash('sha512').update(data).digest('base64')
const local = new Map()
const specs = [
  ['win32', 'x64', 'B.exe'],
  ['darwin', 'arm64', 'B-arm64.dmg'],
  ['darwin', 'x64', 'B-x64.dmg']
]
const real = process.argv.includes('--real')
let files
function loadFiles() {
  for (const [os, arch, file] of specs) {
    const path = join(dir, file)
    if (real && existsSync(path)) local.set(file, readFileSync(path))
  }
  if (real && !local.size) throw Error('missing test artifact')
  const dummy = Buffer.alloc(4 * 1024 * 1024, 65)
  return specs.filter(([, , file]) => !real || local.has(file)).map(([platform, arch, file]) => {
    const bytes = local.get(file) || dummy
    const name = platform === 'win32' ? 'MultiDeck.Setup.9.8.1.exe' : 'MultiDeck-9.8.1-' + arch + '.dmg'
    local.set(name, bytes)
    return { platform, arch, name, size: bytes.length, sha512: sha(bytes) }
  })
}
const server = createServer(async (req, res) => {
  try {
    files ??= loadFiles()
    const modeFile = join(dir, 'case.txt')
    const mode = existsSync(modeFile) ? readFileSync(modeFile, 'utf8').trim() : 'ok'
    const version = mode === 'same' ? '9.8.0' : mode === 'older' ? '1.0.0' : '9.8.1'
    const tag = 'v' + version
    const manifest = { schema: 1, appId: 'com.multichat.app', repository: 'max-doo/MultiChat-desk',
      channel: 'stable', tag, version, files: mode === 'missing' ? [] : files }
    if (mode === 'mismatch') manifest.version = '9.8.2'
    const raw = Buffer.from(JSON.stringify(manifest))
    const signature = sign(null, raw, privateKey)
    if (!verify(null, raw, publicKey, signature)) throw Error('sign')
    if (mode === 'bad-signature') signature[0] ^= 1
    const assets = new Map([
      ['multideck-update.json', raw],
      ['multideck-update.json.sig', Buffer.from(signature.toString('base64'))],
      ...files.map(f => [f.name, local.get(f.name)])
    ])
    if (mode === 'unsigned') assets.delete('multideck-update.json.sig')
    const prefix = '/releases/download/' + tag + '/'
    const path = req.url.split('?')[0]
    console.log(mode, path)
    res.setHeader('Cache-Control', 'no-store')
    if (path === '/repos/max-doo/MultiChat-desk/releases/latest') {
      if (mode === 'limited') { res.writeHead(403).end(); return }
      const body = mode === 'empty' ? '' : '## 本地验收\n\n' +
        '- **测试版本** ' + tag + '\n- 记录一条进度\n'.repeat(30) +
        '\n[不可信链接](javascript:void(0))\n\n<img src="invalid" onerror="alert(1)">\n\n末行标记'
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ id: 981, tag_name: tag, name: 'MultiDeck ' + tag,
        draft: false, prerelease: mode === 'pre', published_at: new Date().toISOString(),
        html_url: 'https://github.com/max-doo/MultiChat-desk/releases/tag/' + tag,
        body, assets: [...assets].map(([name, data], i) => ({
          id: i + 1, name, size: data.length, browser_download_url: root + prefix + name
        })) }))
      return
    }
    const name = path.startsWith(prefix) ? path.slice(prefix.length) : ''
    const data = assets.get(name)
    if (!data) { res.writeHead(404).end(); return }
    res.setHeader('Content-Length', data.length)
    if (name.startsWith('multideck-update.')) { res.end(data); return }
    const step = Math.ceil(data.length / 80)
    for (let n = 0; n < data.length && !res.destroyed; n += step) {
      if (mode === 'cut' && n >= data.length / 2) { res.destroy(); return }
      const chunk = Buffer.from(data.subarray(n, n + step))
      if (mode === 'corrupt' && !n) chunk[0] ^= 1
      if (!res.write(chunk)) await new Promise(resolve => {
        const finish = () => { res.off('drain', finish); res.off('close', finish); resolve() }
        res.once('drain', finish)
        res.once('close', finish)
      })
      await wait(mode === 'slow' ? 500 : 100)
    }
    res.end()
  } catch { res.destroy() }
})
server.listen(18761, '127.0.0.1', () => {
  writeFileSync(join(dir, 'test-public.pem'), publicKey.export({ type:'spki', format:'pem' }))
  console.log(root, real ? 'REAL TEST ARTIFACTS' : 'DUMMY, NEVER EXECUTE')
})
```
