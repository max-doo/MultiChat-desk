> Created: 2026-11-30 12:45 (+08:00)

# MultiChat → MultiDeck 品牌更名实施方案

## 1. 背景与决策基线

产品从 MultiChat 更名为 MultiDeck。本文档覆盖代码、打包、数据迁移与发布全链路；docs/ 下的历史设计稿、归档文档与 SESSION_LOG/CHANGELOG 的既有记录不改名。

已确认的四个决策：

1. **GitHub 仓库不改名**（`max-doo/MultiChat-desk` 保持）。OTA 检测链路零风险，老版本永远能发现新版本。
2. **`appId` 冻结为 `com.multichat.app`，永久不动**。它是 electron-builder 升级检测的卸载注册表键（`HKLM/HKCU ...\Uninstall\150ef91d-2e36-5271-b3c1-8cfbdc80ffa3` = UUID v5 派生）与 macOS bundleId、Windows AppUserModelID 的来源，用户基本不可见。改动它会导致升级用户双版本并存、数据分裂，且需要在 NSIS 里手写高风险的老版本清理逻辑，收益仅为内部洁癖。
3. **CLI 命令只留新名 `multideck`，不做 `multichat` 兼容 shim**。已复制到用户各项目里的旧 skill 副本中的 `multichat` 调用会失败，缓解靠 SKILL.md 内的迁移提示 + 应用内一键重装入口（见 §8）。
4. **Agent skill 目录改名 `multideck-cli`**，与 `multichat-cli` 切割。

## 2. 机制事实（实施前必读，均经代码/本机实证）

- OTA 是纯轮询 + 手动下载：`src/main/updater/checker.ts` 只比较 GitHub release tag 版本号并打开 release 页面，**不下载包、不读 latest.yml、不看 artifact 文件名**。安装包命名完全自由。
- NSIS 升级检测 = 按 appId 派生的卸载键是否已存在。存在 → 静默跑老卸载器再装。appId 冻结后此链路原样工作，包括老卸载器移除旧 `$INSTDIR\cli` PATH、新安装器补新 PATH。
- 卸载注册表键本机实测：`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\150ef91d-2e36-5271-b3c1-8cfbdc80ffa3`（`UninstallString` 带 `/allusers`，即真实用户中每机器形态也存在，PATH 处理需兼容）。
- 打包态 userData 根目录名 = productName（`%APPDATA%\MultiChat`）；开发态 = package.json `name`（`%APPDATA%\multichat`）；另有 `-dev` 后缀与大小写变体在历史上并存（`src/cli/client.ts` 候选列表证实）。便携版数据在 `<解压目录>\resources\data`，不在 `%APPDATA%`。
- 持久化数据内部标识符（`multichat:workbench_context`、`multichat:fork_origin`、`multichat:user_raw_input` 等 pi-agent custom type，以及 config.json 全部 store key）是**数据格式的一部分，永远不改名**。改名会摧毁存量会话的 rewind/fork。
- 持久化数据目录 `.multichat`（两处：工作区内 annotations/frontmatter-backup/office-backup/settings，与应用 dataPath 下 image/task-results）同样是数据格式，**不改名**——annotations 等按路径键控，改名即断链。同理不改的存量键：`multichat_local_mindmap_markdown`（localStorage 迁移键）、`multiAi*` store key、缓存导出文件 `_meta.app` 导入校验（新版导入同时接受 `MultiChat`/`MultiDeck`，导出写 `MultiDeck`）。
  > **[SUPERSEDED — 2026-12-01 用户决策反转]** 此条中关于目录 `.multichat` 不改名的决策已被用户推翻并执行：工作区级应用元数据目录已全面更名为 `.multideck`（含 annotations/frontmatter-backup/office-backup/settings/diff-review 与 dataPath 下的 image/task-results）。依据：MultiChat 1.3.1 无注释/图片落盘功能，不存在需要兼容的生产数据，直接更名、不做双读兼容。导图迁移源 `.multichat/mindmaps` 与 `.multichat/results` 作为历史事实保留读取路径。本条其余部分（localStorage 迁移键、store key、`_meta.app` 导入校验）不受影响，仍然有效。
- 纯运行时内部标识符（`application/x-multichat-workspace-files` MIME、`__multichatWorkbenchPaneRegistry` 全局键、vendor 的 `[multichat-adaptation]` 注释）不出现于任何持久化数据与用户界面，保留不改以控制 diff 面。
- webview 的 User-Agent 由 Chromium 版本拼装（`webviewManager.ts:509`），不含产品名，无需处理。
- electron-builder 的 `extends` 对数组是覆盖语义：`electron-builder-portable.yml` 的 `extraResources` 必须重复声明父配置条目（既有教训，本次改文件名时不得再踩）。
- `extraResources` 按文件系统取文件：改名的文件必须确认已 git 跟踪，否则干净克隆打包静默缺文件。

## 3. 数据目录迁移（核心新增模块）

### 3.1 目标与范围

- 安装版升级用户：`%APPDATA%\MultiChat`（及全部历史变体）整体迁移到 `%APPDATA%\MultiDeck`，包含登录态（Cookies/`Partitions/shared`）、config.json、history、notes、mindmaps、Agent 会话、daemon.token、cli.json。
- 开发态：**不迁移**（详见 §3.2 第 6 条——dev 数据目录被并行工作线共用，静默搬迁风险大于收益；开发者按需手动改名即可）。
- 便携版：**不做迁移**（数据在 resources/data，随解压目录走，无更名问题）。
- 迁移完成后 `cli.json`/`daemon.token` 由正常启动流程重写，无需特殊处理。

### 3.2 新模块 `src/main/userDataMigration.ts`

导出 `migrateLegacyUserData(): void`，同步执行（`fs` 同步 API），契约：

```
输入：无（内部从 app.getPath('userData') 推导目标，从平台配置根推导候选源）
时序约束：必须在 applyInstanceUserDataDir() 与 app.requestSingleInstanceLock() 之前调用
```

逻辑：

1. 便携模式（`portable.txt` 存在）→ 直接返回。
2. 目标目录 = `app.getPath('userData')`（此时未被实例重定向，天然跟随新名）。目标已存在时进入**续拷/自愈**分支（见第 7 条），不直接返回。
3. 候选源（按优先级排序，取第一个存在的目录）：
   - Windows：`%APPDATA%`；macOS：`~/Library/Application Support`；Linux：`$XDG_CONFIG_HOME` 或 `~/.config`
   - 候选名：`MultiChat`、`multichat`、`MultiChat-dev`、`multichat-dev`（大小写敏感文件系统上变体并存过，全部覆盖）
4. 命中候选 → **拷贝迁移**（2026-11-30 起由 rename 改为拷贝，理由见 §3.2a）：逐文件拷贝进目标目录，**排除纯缓存目录**（顶层 `Cache`/`GPUCache`/`Code Cache`/`DawnGraphiteCache`/`DawnWebGPUCache`/`logs`/`Crashpad`，任意深度 `Service Worker/CacheStorage`）与**运行态易失文件**（`lockfile`、`DevToolsActivePort`、`Singleton*`）。**源目录永不删除**，由用户在设置页手动清理（§3.7）。
5. 拷贝的完整性与可续性：
   - 拷贝前在目标写 `.migration-incomplete` 标记，全部拷完删除；标记是"迁移未完成"的唯一权威判据。
   - 单文件先写 `*.migtmp` 再 rename 到位——中断不留半截文件，"存在即完整"，大小不一致必然意味着运行态修改而非拷贝残骸。
   - 单文件失败重试 2 次仍失败则跳过（保留标记），绝不因一个锁文件中止整体拷贝；下次启动续拷补齐。
   - 目标已有且大小一致的文件直接跳过（幂等）；拷贝前检查磁盘剩余空间，不足则整体跳过留待下次（JetBrains 文档记录的迁移事故唯一高频原因就是磁盘不足）。
6. **开发态（未打包）不执行迁移**：开发机的 dev 数据目录被多条并行工作线共用，静默搬走会让仍在运行旧构建的实例面对空目录，风险大于收益。迁移逻辑只在打包版生效。**同时 dev 数据根必须迁离打包版路径**（见 §3.5）：dev 的 `app.getName()` 是小写 package.json name，在 Windows/macOS 大小写不敏感文件系统下与打包版 productName 目录物理相同，dev 残留会让迁移误判"目标已存在"而静默跳过——本机 1.4.0 误装实测中真实发生。
7. 目标已存在时的两条自愈路径：
   - **标记在（拷贝中断过）**：续拷缺失文件；冲突（大小不一致）一律保留目标现状不回退——内容要么是我们自己拷全的、要么是运行态更新的，都不该被旧数据覆盖。
   - **无标记无墓碑、旧目录还在（新版先于迁移启动过的全新 profile，或 1.3.6 事故机）**：事故自愈，一次性填充缺失文件。**同样绝不覆盖**（2026-11-30 二次修订：覆盖式设计在本机实测中把已被使用积累的生产 config.json 回退覆盖，立即废止）——单文件原子写入保证"存在即完整"，冲突必然意味运行态修改或用户数据。填充完成写 `.migration-done` 墓碑，流程只跑一次，不与用户后续的删除行为（config-reset、清库等）对抗。

墓碑语义补充：`.migration-done` 只在"发生成过一次完整迁移/自愈流程"时写入；全新安装不留墓碑，但全新安装本就不存在旧目录，自愈条件天然不满足。

### 3.2a 拷贝而非 rename 的决策依据（2026-11-30 修订）

调研业界做法后确认：用户数据迁移中**拷贝保留源**是主流保守派做法——JetBrains 全家桶升级即完整拷贝旧配置目录且永不自动删除（降级时老版本数据原样可见）；Chrome/Edge 的跨浏览器导入同样只拷不删。对立面 Firefox/Chrome 的就地修改方案都以**显式阻止降级**为前提，与我们"老版本随时可装回"的诉求不符。拷贝方案的直接收益：降级零风险、中断可恢复（不存在"残缺目标+源已删"死局——1.3.6 本机实测中最惨的失败模式）；代价是磁盘双倍占用（几百 MB 一次性）与新旧并行使用时数据分叉（一次性更名场景可接受，文档化即可）。原始 rename 方案的缺陷已在 §3.4 记录的事故中全部实证。

### 3.5 dev/打包数据目录隔离（实测事故后的强制约束）

`src/main/index.ts` 在未打包时把 userData 重定向到 `<appData>/<name>-dev`（即 `%APPDATA%\multideck-dev`），与探测文档中历来假设的 `-dev` 后缀约定对齐，与打包版 `%APPDATA%\MultiDeck` 彻底分离。实例子目录 `instance-<id>` 继续挂在其下。本机既有 dev 数据在 `%APPDATA%\multichat`（旧名，不再被新版本读写），无需处理。

### 3.6 安装路径归一化（升级嵌套修复）

electron-builder 的目录记忆机制复读卸载注册表键的 `InstallLocation`，`assistedInstaller` 的 `instFilesPre` 又对不含 productName 子串的路径强制追加 `\MultiDeck`——从 1.3.x 自定义路径（如 `D:\Program Files\MultiChat`）升级会嵌套出 `MultiChat\MultiDeck`。修复在 `installer.nsh` `customInit`：安装器初始化时读取注册表 `InstallLocation`，若以 `\MultiChat` 结尾则改写为 `\MultiDeck`（在哪个 hive 读到写回哪个 hive），发生在 `setInstallMode*` 读注册表之前，页面模式与静默模式同样生效。
7. **默认工作区目录迁移**：「文档/MultiChat Vault」存在且「文档/MultiDeck Vault」不存在时整体 rename，并把 userData 下 `config*.json` 中的旧绝对路径引用文本替换为新路径（store key `workbench_lastWorkspacePath` 等含绝对路径；替换覆盖 `\`、`\\`、`/` 三种分隔符形态）。Vault 改名失败时跳过重写，旧路径仍然有效（回退安全）。
8. 全程 try/catch 包裹，失败只 `console.warn` 绝不 throw——迁移失败的最坏结果是用户重新登录，不能阻塞启动。
9. 每次执行结果打一行日志（`[Migration] renamed/copied/skipped/failed: <src> -> <dst>`），便于售后排查。
10. 拷贝降级时源目录删除失败（占用/权限）→ 在目标写 `.migration-incomplete` 标记并保留源；下次启动目标已存在时按标记补删遗留源目录。

### 3.3 调用点与顺序（`src/main/index.ts`）

```ts
applyInstanceUserDataDir()      // dev 实例重定向（生产无操作）
migrateLegacyUserData()         // 新增：迁移的是 userData 根，instance-* 子目录随树免费带走
const gotTheLock = app.requestSingleInstanceLock()
```

顺序约束的理由：实例重定向只影响 dev，迁移目标必须是根目录；单实例锁的互斥键由 userData 派生，必须在迁移确定最终目录后再请求。

### 3.4 已知边界（文档级说明，不做额外工程）

以下边界按 2026-11-30 拷贝化修订后的语义重新表述：

- 拷贝中途个别文件持续被占用（杀软/同步盘）→ 该文件本次跳过，标记保留，下次启动续拷补齐；应用以绝大部分数据正常启动。可接受。
- 用户在迁移后继续使用老版本（手工双装/降级装回）→ 老版本数据原地完好可用，但此后新旧两份数据各自演化不再同步。这是拷贝方案的固有语义，不防御，文档化告知。
- 降级场景（装回 1.3.x 老版本）→ 老版本直接读原目录，数据原样可见（拷贝迁移的核心收益）；前提是用户未在设置里手动清除旧版数据。
- 事故自愈路径（§3.2 第 7 条）只填充不覆盖：若用户在新版空跑期间用过同名文件/配置且与旧版内容不同，旧版本内容不会回来（fill-only 保留现状）。这是刻意的保守选择——回退用户已积累的现状比"少恢复个别配置"伤害更大。

### 3.7 设置页旧数据清理入口

「设置 → 数据与登录 → 缓存」区内新增「旧版数据」行：仅当 `%APPDATA%` 下仍存在 MultiChat 遗留目录时显示（体积实时统计），两步确认后删除遗留目录；删除后入口不再出现。IPC：`migration:get-legacy-info`（体积/路径探测）、`migration:cleanup-legacy`（删除）。清理范围严格限定 `%APPDATA%` 应用数据目录，**绝不触碰「文档」下的 vault**（用户文档）。文件被占用删不净时保留入口并提示，下次可重试。

## 4. CLI 链路改造

### 4.1 命令名与 shim 文件

- `build/cli/multichat.cmd` → 重命名 `multideck.cmd`，内容 `"%~dp0..\MultiChat.exe"` → `"%~dp0..\MultiDeck.exe"`。
- `build/cli/multichat.sh` → 重命名 `multideck.sh`，Darwin 分支 `"$DIR/MacOS/MultiChat"` → `"$DIR/MacOS/MultiDeck"`。
- `electron-builder.yml` 的 `win.extraFiles` 与 `mac.extraFiles` 路径同步更新。
- **不保留 multichat 兼容 shim**（决策 3）。

### 4.2 CLI 客户端与守护进程（必须同版本原子生效）

- `src/cli/index.ts`：`.name('multideck')`、描述文案。
- `src/cli/commands.ts`：帮助文案；`.multichat` 默认 artifact 目录 → `.multideck`。
- `src/cli/client.ts`：
  - 管道名 `\\.\pipe\multichat-daemon` → `multideck-daemon`（POSIX socket 同改）；**必须与 `src/main/instanceContext.ts` 同步改**，两者同包发布、天然同版本，无跨版本兼容需求。
  - `daemonTokenCandidates` 的 appNames 扩为 `['multideck', 'MultiDeck', 'multichat', 'MultiChat']`——保留旧名的理由：外部 agent 的 CLI 会在新版 App 完成迁移/首次写 token 之前探测，且降级用户仍在旧目录。
  - 报错文案（"请先启动 MultiChat" 等）改新名。
- 环境变量统一改前缀 `MULTIDECK_*`（`MULTICHAT_INSTANCE`/`MULTICHAT_DEBUG_PORT`/`MULTICHAT_CLI` → `MULTIDECK_INSTANCE`/`MULTIDECK_DEBUG_PORT`/`MULTIDECK_CLI`），涉及 `instanceContext.ts`、`client.ts`、`dev-instance.mjs`、`instanceId.ts` 注释、`run_task.ps1/sh`。读取侧只认新前缀；**不读旧变量**（决策 3 精神：干净切割，旧 skill 副本整体失效后引导重装）。
- `src/main/services/agentRuntimeEnv.ts`：`MULTICHAT_AGENT_DIR`/`MULTICHAT_RUNTIME_DIR` → `MULTIDECK_AGENT_DIR`/`MULTIDECK_RUNTIME_DIR`；`AgentSessionService.ts` 注入 shell profile 的函数名 `multichat` → `multideck`（PowerShell/bash 两处），注意检查 skill 文档与 prompt 中对旧函数名的引用。

### 4.3 Agent Skill 目录

- `build/skills/multichat-cli/` → `build/skills/multideck-cli/`（git mv），SKILL.md 的 `name:` 字段同步。
- SKILL.md 全文改写：`multichat` 命令 → `multideck`；`cli.json` 探测路径改为 `%APPDATA%\MultiDeck\cli.json`（保留旧路径作为 fallback 说明）；进程探测 `Get-Process MultiChat` → `Get-Process MultiDeck`；卸载键反推 `DisplayName -like 'MultiChat*'` → `'MultiDeck*'`；`MULTICHAT_CLI` → `MULTIDECK_CLI`。
- SKILL.md 顶部新增迁移提示段：旧版复制的 `multichat-cli` skill 与 `multichat` 命令已失效，删除旧目录并重新复制本目录。
- `src/main/cliIntegration.ts` `getSkillDir()`：`skill/multichat-cli` → `skill/multideck-cli`（打包与 dev 两路径）。
- 内部 skills（`build/skills/internal/*`）的 package.json 里 multichat 字样的 name/description 字段顺手改，不影响功能。

## 5. 打包与安装链路

### 5.1 配置文件

- `package.json`：`name: multideck`、`description`、`author: MultiDeck`、版本号升 **1.3.6**。`author` 影响 NSIS 注册表 Publisher 展示。
- `electron-builder.yml`：`productName: MultiDeck`、`nsis.shortcutName: MultiDeck`；`appId` 加注释说明冻结原因（防后人误改）。连锁自动生效项：exe 名 `MultiDeck.exe`、默认安装目录、快捷方式、卸载条目 DisplayName、便携版 zip 文件名。
- **安装包文件名自由改，与 OTA 无关**（检测只比 release tag）。当前 NSIS 未配置 `artifactName`，走 electron-builder 默认 `${productName} Setup ${version}.${ext}`，productName 改后自动产出 `MultiDeck Setup 1.3.6.exe`；便携版 zip 已是 `${productName}-Portable-${version}.${ext}` 参数化。若想进一步统一为连字符风格（如 `MultiDeck-Setup-1.3.6.exe`，避免空格在脚本/URL 中转义），在 yml 顶层加一行 `artifactName` 即可，无副作用。发布到 GitHub release 的资产名一致性只为用户识别与下载体验，不参与任何检测逻辑。
- `electron-builder-portable.yml`：注释里的产品名；`extraResources`/`extraFiles` 数组覆盖语义复查（改文件名时逐条核对父配置条目齐全）。

### 5.2 `build/installer.nsh`

- 安装页文案：`multichat` 命令 → `multideck`，产品名文案更新。
- `StartApp`/`PinToTaskbar` 两处 `$INSTDIR\MultiChat.exe` → `MultiDeck.exe`；pin 脚本内 `MultiChat-taskbar-pin.lnk` 临时文件名 → `MultiDeck-taskbar-pin.lnk`。
- `customInstall` 的 `InstallLocation` 补写逻辑不变（键由 appId 派生，冻结后不动）。
- `un.DeleteLocalCache`：`${APP_FILENAME}` 自动跟随 productName 覆盖新目录；**额外补删老 `%APPDATA%\MultiChat` 与 `%APPDATA%\multichat` 的缓存子目录**——迁移采用 rename 后老目录本不应存在，补删只兜底迁移失败/降级残留的死角，代价是四行 RMDir。
- `customCheckAppRunning` 的 `${APP_EXECUTABLE_FILENAME}`/`${PRODUCT_NAME}` 由 electron-builder 注入自动跟随，无需手改，打包后验证一次实际值。

### 5.3 更新器 `src/main/updater/checker.ts`

- GitHub URL **不动**（决策 1）。
- `User-Agent: MultiChat-Desk` → `MultiDeck`（cosmetic，GitHub API 不校验 UA 内容只要求非空）。

## 6. UI 与文案层

- `src/renderer/index.html` `<title>` → MultiDeck（决定窗口标题）。
- `SettingsPage.tsx` 关于区 logo alt 与名称（:931-932）。
- `cliGuide.ts`、`CliAgentHint.tsx`、`CliIntegrationSection.tsx` 的 CLI 引导文案（命令名、产品名）。
- 其余 renderer 命中（约 67 处含注释）逐个核查：用户可见字符串改；代码注释顺手；`multiAi*` 等历史 store key 迁移逻辑**不动**（数据格式）。
- 主进程用户可见字符串：托盘 tooltip、通知标题、`src/main/index.ts` 运行模式日志等，按同样原则过一遍（main 约 127 处命中，多为注释与内部标识）。
- logo 图标图形本身（`assets/logo.png`/`logo.icns`/`dock-icon.png`）是独立设计任务，本次不换，文档声明。

## 7. 测试与脚本配套

- `scripts/` 下验收脚本（`accept-terminal-packaged.cjs`、`agent-cli-acceptance.mjs`、`probe-*.mjs` 等）中的进程名、exe 路径、管道名、环境变量同步改。这些脚本是打包验收的依赖，不改则验收链路全断。
- `dev-instance.mjs` 用法提示与 env 传递更新。
- `AGENTS.md` 同步（它是活跃工程约定不是历史文档）：数据目录名 `multichat`/`multichat-dev` → 新名、CLI 命令名、skill 分层路径、`clean:store` 说明、`MULTICHAT_INSTANCE` → `MULTIDECK_INSTANCE` 等条款。
- 常青文档（`docs/BUILD_GUIDE.md`、`QUICK_BUILD_REFERENCE.md`、`PORTABLE_BUILD_GUIDE.md`、`USER_GUIDE.md` 等根级指南与 `DOCS_INDEX.md`）按当前有效内容更新产品名/命令名；`agent/`、`workbench/`、`mindmap/`、`archive/` 下历史设计稿不动。

## 8. 发布与回滚

### 8.1 发布检查单

1. `pnpm run lint` → 定向 tsc（node/web 两侧）→ `pnpm run build`。
2. 真打 NSIS 包 + zip 便携版（`pnpm run build:win:all`）。
3. **覆盖安装实测（最关键验收）**：
   - 准备：用 1.3.5 安装包装到自定义目录，启动并登录至少一个平台、产生历史/笔记、勾选 CLI 加 PATH，退出。
   - 安装 1.3.6 → 断言：老目录文件清空、`应用和功能` 只有一条 MultiDeck、`%APPDATA%\MultiChat` 不存在且 `%APPDATA%\MultiDeck` 数据完整（history/notes/config 内容抽查）、PATH 无 `MultiChat` 残留段且含新 `cli`、首启登录态保留、`multideck daemon status` 通。
   - 回归：便携版解压启动数据在 resources/data；卸载新版（勾选清缓存）无残留老目录。
   - 在虚拟机/干净账号做，**不在开发机实测覆盖安装**（保护本机 1.3.5 真实数据）。
4. OTA 验证：1.3.5 老版本 checker 能看到 1.3.6 release（先在 GitHub 发 prerelease/草稿验证 API 返回）。
5. 独立 worker 验收：spec 符合性审核 + 真机功能验收两路（按项目惯例）。

### 8.2 已知遗留（release notes 声明）

- 用户手动固定到任务栏的老图标升级后失效，需重新固定（Windows 无 API 清理）。
- **[2026-12-01 补遗·已修复] 用户级开始菜单的 `MultiChat.lnk` 在升级中幸存**：electron-builder 卸载旧版时按注册表 ShortcutName 删快捷方式，但删除动作随卸载器 SHELL_CONTEXT 走单一视图——allusers 卸载流程只清理共享开始菜单，用户级（`%APPDATA%\...\Start Menu\Programs`）残留的 lnk 成为死角。该 lnk 内嵌 `System.AppUserModel.ID`（com.multichat.app，与冻结 appId 一致）却指向已删除的 `MultiChat.exe`，Windows 任务栏按 AUMID 反向匹配优先命中它，导致升级用户跳转列表显示旧名 "MultiChat"、任务栏图标因目标缺失而空白。本项在当初实施清单中完全盲区（只考虑了任务栏固定图标）。修复：1.3.6 尚未发布，修复直接合入 1.3.6 安装包——`customInstall` 执行 `MbRemoveLegacyShortcuts`，按字面路径删除用户级与共享两级开始菜单/桌面的 `MultiChat.lnk` 及其目录。已升级用户手工删除残留 lnk 后重启应用即恢复。
- 手工加过 PATH 的用户（未走安装器复选框）会留一段指向已删除旧目录的死 PATH（无害死重）。
- 旧 skill 副本失效，需按新 SKILL.md 提示重拷。
- 降级安装老版本不恢复数据。

### 8.3 回滚预案

代码层回滚 = revert 更名 PR。已发布回滚场景复杂（用户数据已迁移到新目录，回滚版读旧目录为空），因此 **1.3.6 发布前的覆盖安装实测是硬性门禁**，实测不过不发布。

## 9. 实施顺序建议

1. 冻结面确认：`appId`、持久化 custom type、store key 三类不改清单入评审。
2. 迁移模块 + 调用点（独立可验）。
3. 打包配置 + installer.nsh + CLI 四件套 + skill 目录（一批，编译期互相依赖）。
4. 环境变量与管道名原子切换（main/cli/scripts 一批）。
5. UI 文案层清扫。
6. 文档同步（AGENTS.md、常青指南、DOCS_INDEX）。
7. 验证链：lint/tsc/build → 打包 → 覆盖安装实测 → 独立 worker 验收。
