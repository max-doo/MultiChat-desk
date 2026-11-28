# Agent 审批体验白话化与权限模式精简设计

> Created: 2026-11-28 20:18 (Asia/Shanghai)

## 背景与问题

MultiChat 工作台 Agent 的目标用户是不懂代码的普通白领。当前审批卡（`ApprovalCard`）的文案由权限引擎的规则模板拼出，存在三个问题：

1. **文案是工程师视角**："命令未列入只读白名单（set-content）""包含受限或未支持的语法节点""AST 语法树过长"这类表述，传达的是"引擎为什么拦"，而不是"批准后会发生什么"。非程序员无法据此做出真实判断，只能无脑允许或无脑拒绝，安全机制形同虚设。
2. **信息层级错位**：等宽字体的命令原文占据了卡片视觉中心，而这恰恰是白领用户最看不懂的部分；真正能帮助决策的信息（会动哪些文件、影响是否在工作区内）没有呈现，尽管引擎在判定时已经掌握了这些事实。
3. **模式设计不友好**：default/auto/bypass 三模式中，default 模式"只读命令直接执行、其他都要确认"，对白领几乎等于逢操作必弹窗，制造审批疲劳；同时 default 与 auto 的差异（工作区内一般命令是否自动执行）对非程序员无法解释。此外作曲器中的"自动模式"标签使用琥珀警告色，把常态工作状态渲染成了警报。

## 目标

- 审批卡信息按白领决策顺序重组：**会发生什么**（人话）→ **在哪里**（项目内/项目外）→ 技术细节（命令原文）降级为可选展开。
- 翻译完全由本地规则生成（确定性、零延迟），不依赖模型生成——文案属于安全边界的一部分，不能由被审查对象（模型输出）自我描述。
- 权限模式精简为两档：自动（auto）与全放行（bypass），移除 default 档。
- 作曲器中"自动模式"标签的文字与图标底色不再使用警告色（琥珀），改为中性色；审批卡片本身保留现有琥珀色警告样式不变。

## 权限模式精简

### 模式变更

- 用户可选模式从 `default / auto / bypass` 变为 `auto / bypass`。
- `parseMode` 的默认返回值改为 `auto`。旧别名迁移规则：`default` 及其别名（`ask`/`restricted`/`readonly`）统一映射到 `auto`（最保守的剩余档，宁可多弹窗不可多放行）；`full`/`acceptEdits`/`build` 维持映射 `auto`；`yolo` 维持映射 `bypass`。
- 持久化配置中的旧值在读取时按同一规则归一化，不做破坏性写回。
- `readonly` 作为内部遗留模式字面值仍被类型系统接受（`ExtendedModeId`），行为不变，但不出现在用户可选列表。

### 描述文案修正

`MODE_DEFINITIONS` 中两档的描述同步修正为与实际判定逻辑一致。特别注意 bypass 的现描述"仅拦截系统破坏与受保护凭据目录"不准确——敏感文件读取、提权、持久化写入在 bypass 下同样弹确认，描述需要修正，避免给用户造成虚假安全感。

### 作曲器（Composer）入口

模式选择菜单移除 default 项。同时修正自动模式的图标底色：当前 auto 使用琥珀色，与"自动模式下不用警告色"的方向冲突，改为中性色（蓝色系与默认强调色一致）；bypass 维持玫红/警告语义。

## 审批叙事（Approval Narrator）

### 架构位置

翻译放在**主进程**，新建 `src/main/services/approvalNarrator.ts`：

- 渲染层只做展示，不理解规则——规则集中在主进程，与判定逻辑同侧演化。
- `decidePermission` 的返回结构扩展一个稳定的 `reasonCode` 枚举字段。当前 reason 字符串是自由文本拼接，不适合做翻译键；枚举化同时让测试和覆盖审计成为可能。原 `reason` 字符串保留，作为技术细节展示与向后兼容。
- `ApprovalRequest`（IPC 载荷）增加可选字段 `narration`，结构为：
  - `category`：审批类别枚举（见下表，与 reasonCode 对应）。
  - `headline`：一句话说明将发生什么（人话）。
  - `location`：影响范围标签，如"项目内""项目外 · 文档""系统目录"（可空）。
  - `consequence`：为什么需要确认（人话，一句）。
  - `facts`：结构化事实（文件名/目录显示名列表、命令头、目标主机类别），供卡片直接渲染，不把路径原文糊在白领用户脸上。
  - 敏感信息（命令原文、完整路径）仍走现有 `args`/`reason`，卡片折叠展示。

### 类别枚举与人话翻译规则表

以下枚举覆盖 `decidePermission`、`formatRejectReason`、bash/PS 分析器中**所有**会产生 ask 的分支。每一行：类别（`reasonCode`）→ 触发条件 → headline 模板 → consequence 模板。`{}` 为 facts 插值。

**适用模式约定**：表中 `network-write-*`、`write-*`、`command-*`、`shell-generic` 各行只在 auto 模式可达——bypass 在 `defaultDecision` 提前放行，根本走不到这些分支。bypass 下能弹出的只有 `sensitive-*`、`persistence-write`、`privilege-escalation`、`missing-command`、`unknown-tool-*` 五类。实现时 narration 分发仍然全部生成，不做模式裁剪，避免将来判定顺序调整时漏配文案。

**分发键原则**：reasonCode 的生成必须在 `decidePermission`/`analyzeCommand` 层结合结构化字段（executable、commands[]、writeOps、networkWrite、per-path boundary）综合判定，**不做 rejectReason 字符串的一一映射**。bash 分析器对几乎所有被拒命令只产出笼统的 `denied segment`，而 psAstAnalyzer 会给出 `unwhitelisted command:`/`denied external command:` 等细分前缀——同一命令在两个 shell 下 rejectReason 粒度不同，按文本分发会得到不一致文案。

| reasonCode | 触发来源 | headline（会发生什么） | consequence（为什么要确认） |
|---|---|---|---|
| `sensitive-read` | 读取命中敏感文件规则（.env/密钥/凭证目录） | 读取密码或密钥类文件「{文件名}」 | 这类内容会随对话发送给 AI 服务器，泄露后无法收回 |
| `sensitive-write` | 写入/覆盖命中敏感文件规则（write/edit 写 .env、shell 覆写 id_rsa） | 修改或覆盖密码或密钥类文件「{文件名}」 | 这类文件损坏或泄露后，无法靠文件撤销功能恢复 |
| `persistence-write` | 写 shell 启动配置/自启目录/定时任务 | 修改「{文件名}」，这是一个开机或启动时自动执行的文件 | 写入的内容会在以后每次开机或打开终端时自动运行，事后难以察觉 |
| `privilege-escalation` | bash 的 sudo/doas/su 提权、bash 动态变量命令头、bash 含未解析变量的递归删除（见附录：PowerShell 侧目前无 bypass 级拦截） | 以管理员或更高权限运行命令 | 高权限命令可以改动这台电脑上的任何东西，这种改动不在文件撤销功能的保护范围内 |
| `network-write-git-push` | git push | 把本地修改上传到远程仓库 | 团队其他人会看到这次上传，不能靠本地撤销恢复 |
| `network-write-git-pull` | git pull | 把远程仓库的最新修改合并进这个项目 | 可能覆盖你本地的文件，合并冲突时需要手工处理 |
| `network-write-git-clone` | git clone | 从远程下载一个完整的项目文件夹到本机 | 会引入未经你审阅的代码，其中的脚本可能在本机运行 |
| `network-write-publish` | npm/pnpm publish/deploy/release/unpublish | 把软件包发布到公共仓库 | 发布后任何人都能下载，且通常无法彻底删除 |
| `write-outside-workspace` | write/edit 或 AST 证实的写入落在工作区外 | 修改项目之外的文件「{文件名或目录}」 | 这个文件不属于当前项目，改错了可能影响其他应用或你的个人文档 |
| `write-invalid-path` | 写入目标路径无法静态解析（含动态变量） | 修改一个无法提前确定位置的文件 | 助手给出的路径含有动态内容，执行前无法确认会写到哪里 |
| `cd-outside-workspace` | cd 目标可解析但落在工作区外 | 这条命令会作用于项目之外的文件夹「{目录名}」 | 后续命令会在那个文件夹生效，影响范围超出本项目 |
| `cd-dynamic-target` | rejectReason `unsafe cd target`（目标含变量/无法解析） | 这条命令会先进入一个无法提前确定位置的文件夹 | 文件夹位置在执行时才计算出来，系统无法预先检查影响范围 |
| `command-unparseable` | ast-truncated / parse-error / unparseable | 执行一条系统无法预先分析的命令 | 命令太复杂或太长，无法确认它会不会改动文件，需要你判断 |
| `command-dynamic-redirect` | unresolved redirect target | 把结果保存到一个无法提前确定位置的文件 | 文件名是在执行时才计算出来的，系统无法预先检查它会不会覆盖重要文件 |
| `command-mutating` | denied command / denied segment / AST 证实的写操作 | 执行会修改文件或系统状态的命令「{命令头}」 | 该命令超出了只读范围，具体影响见下方命令内容 |
| `command-unknown` | unwhitelisted command（只读分析外的一般命令） | 运行程序「{命令头}」 | 这不是常见的只读命令，具体影响取决于它做什么，见下方命令内容 |
| `command-external-write` | denied external command | 运行外部程序并带有写入或执行参数「{命令头}」 | 该程序会修改文件或执行其他程序 |
| `command-dynamic-invocation` | 动态调用操作符（& / . / 动态方法调用 / ps 动态命令头） | 动态拼接并执行一段命令 | 命令内容在执行前无法确定，相当于把判断权完全交给助手 |
| `command-env-assignment` | non-local assignment lhs | 修改命令运行环境的配置 | 会影响之后所有命令的运行方式，且改动在对话里不容易被发现 |
| `command-restricted-syntax` | denied/unknown node type、不支持的管道链、未登记的 .NET 类型或方法调用 | 这条命令的写法系统无法预先分析 | 它具体会做什么需要你看一眼下方的命令内容 |
| `command-high-risk-shape` | 高危形态正则（重定向加管道组合、脚本求值 -c/-e、编码命令等）但未命中硬拒绝 | 执行一段内嵌脚本或复合命令 | 这类命令实际做什么藏在参数里，需要你看一眼命令内容 |
| `missing-command` | 执行类调用缺少命令参数 | 执行一个未说明内容的操作 | 助手没有说明要执行什么，无法展示具体内容 |
| `unknown-tool-readonly` | 未登记工具但仅含只读参数（罕见：只在路径非法或敏感时才落审批） | 使用附加工具「{工具名}」读取信息 | 这个工具不是内置功能，系统只能确认它在读取信息，无法确认更多 |
| `unknown-tool-opaque` | 未登记工具且参数不透明 | 使用附加工具「{工具名}」执行操作 | 这个工具不是内置功能，系统无法判断它会做什么 |
| `shell-generic` | 其他落入 ask 的 shell 命令（兜底） | 运行系统命令「{命令头}」 | 该命令需要你的确认才能执行 |

### 命令意图层（headline 的修饰）

对 `command-unknown`、`command-mutating`、`shell-generic` 三类，按命令头与首参数再细分一层意图前缀，覆盖白领场景最常见的命令，提升 headline 的具体性：

| 命令形态 | headline 前缀 |
|---|---|
| `npm/pnpm/yarn/bun install`（含 i/add） | 下载并安装项目依赖组件，需要联网 |
| `npm/pnpm run xxx`、`npm test` | 运行项目脚本「{脚本名}」 |
| `git fetch/ls-remote` | 从远程仓库获取最新状态，不修改你的文件 |
| `git`（其他非网络写子命令） | 对项目文件做快照或恢复操作（{子命令}） |
| `node/python/py` + 脚本文件 | 运行脚本「{文件名}」 |
| `pip/conda install` | 下载并安装 Python 组件，需要联网 |
| `dotnet build/run/restore` | 构建或运行 .NET 项目 |
| `cargo build/run` | 构建或运行 Rust 项目 |
| `code/cursor` + 路径 | 在编辑器中打开文件 |
| `winget/scoop/choco install` | 在电脑上安装新软件 |
| `mkdir/copy/rename/move`（PowerShell 对应 cmdlet 同） | 文件整理操作（新建/复制/移动） |
| `ffmpeg/magick/pandoc` | 转换媒体或文档格式 |
| 其他 | 按类别模板，不添加前缀 |

意图层只做**前缀修饰**，类别决定的 consequence 不变——避免意图层的不准确覆盖掉风险表达。

### 事实（facts）提取规则

- 文件目标取 AST/pathArguments 中**已证实为写目标**的路径，最多 3 个；显示为文件名加所在位置标签（项目内 / 项目外 · 目录名 / 桌面 / 文档 / 下载），不显示完整绝对路径（在折叠的命令详情中仍可见）。
- 位置分类复用判定阶段已有的 `PathInspection.boundary`，不重新做路径分析。
- 敏感文件只显示文件名（如 `.env`），不显示目录链。
- 命令头取已归一化的 executable（小写、去 `.exe`），不截取参数——参数可能含密钥（引擎有 redactSensitive 逻辑，渲染原文时沿用）。

## 审批卡改版

### 信息层级

1. **标题行**：固定为"需要你的确认"，加类别 chip（人话类别名，如"读取敏感文件""项目外修改""联网发布"，不再显示 `powershell` 这类技术工具名）。
2. **headline**：一句话会发生什么（正文强调）。
3. **consequence**：为什么需要你确认（次级文字）。
4. **facts 行**：受影响文件/位置的紧凑 chips（有则显示）。
5. **命令详情**：默认折叠为单行"查看命令内容"，点击展开原文（等宽字体），供愿意核实的用户或请程序员朋友代为查看。
6. **按钮**：允许 / 总是允许 / 拒绝。

### 样式

- **审批卡片**：维持现有琥珀色警告样式不变。审批意味着操作被打断、需要人做决定，警告色与此语义匹配，两模式统一。
- **作曲器模式标签**：自动模式的文字与图标底色由琥珀色改为中性色（与默认强调色一致的蓝色系）——模式标签是常驻状态指示而非警告，不应使用警告色；全放行维持玫红色。

### "总是允许"简化

当前实现要求用户手写 glob 模式（`npm *`），对非程序员不可用。改为：

- 点击"总是允许"直接按**自动生成的模式**（命令头加 ` *`；文件工具为 `**`）加入白名单，不再展开输入框。
- 按钮旁一行小字说明效果："以后同类操作不再询问"。
- 高级用户仍可在设置中管理白名单（现有 allowlist 管理入口保留）。
- 敏感文件、提权、持久化三类**不显示**"总是允许"按钮——这类确认是设计来每次都问的，引擎侧本来也不允许白名单覆盖敏感目标，UI 不应给出无效承诺。

## 验收标准

1. `MODE_DEFINITIONS` 与作曲器菜单只剩 auto/bypass 两项；持久化或 IPC 传入 `default`/`readonly`/`restricted`/`ask` 一律按 auto 处理，行为不回退。
2. 遍历翻译规则表的每个 reasonCode：用能触发该类别的真实命令/文件操作在 `pnpm run dev` 中各触发一次审批，卡片 headline/consequence/位置标签与人话规则表一致，无引擎黑话（"白名单""AST""语法节点"等词不出现在卡片首屏）。
3. 作曲器中自动模式标签无琥珀警告色（中性色）；审批卡片在两模式下均维持琥珀警告样式。
4. 敏感文件审批不出现"总是允许"按钮；普通类别点击"总是允许"后，同命令头的下一次调用不再弹窗。
5. 命令详情默认折叠，展开后内容与改版前一致。
6. `pnpm run lint` 与 `pnpm run build` 通过；主进程与渲染层类型检查（`tsconfig.node.json`/`tsconfig.web.json`）无新增错误。
7. 审批语义本身不变：本批改动只改"如何表达"，不改 allow/ask/deny 的判定结果（`reasonCode` 与原有 ask 分支一一对应，无新增放行或拦截）。

## 明确不做

- 不用模型生成审批文案（安全边界文案必须确定性生成）。
- 不调整审批判定逻辑与 hard-deny 清单。
- 不做命令执行的沙箱化（见前置评估，Windows 侧等待 MXC 成熟）。
- 不改 ChangedFilesCard 撤销链路。

## 附录：审查发现的引擎事实（不在本次修复范围）

以下两点由独立审查在源码核实，属于权限引擎现状的如实记录，供后续单独评估，本批改动不改变它们：

1. **`git fetch` 的 auto 放行是死路径**：`externalCommandGate` 的 git 只读子命令白名单不含 fetch，被 gate 拒绝后 `highRisk` 为 true，而 `defaultDecision` 的 networkRead 放行要求 `!highRisk`——注释中"git fetch may auto-run in auto"在分析器可用时永远到不了。`git fetch` 实际会弹审批并落入通用命令文案。
2. **PowerShell 侧没有 bypass 级提权/动态命令拦截**：`bypassRequiresApproval` 只有 bash 分析器会设置（sudo/动态变量命令头/含未解析变量的递归删除）；psAstAnalyzer 的 `dynamic command` 只是普通 rejectReason，`runas` 仅出现在高危形态正则中——这些在 bypass 模式下静默放行。两个 shell 的 bypass 防线不对称。
3. **`PermissionDecisionResult` 需要扩展暴露写目标标记**：bash 分析器填充 `writeTargets` 而 psAstAnalyzer 不写（写目标混在 `pathArguments`），narrator 提取受影响文件 facts 依赖该扩展（每个 path 的 `isWrite` 标记），本次会一并实现。
