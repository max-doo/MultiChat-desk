> Created: 2026-12-01 15:30 (UTC+8)

# Agent 记忆系统设计方案

## 一、背景与目标

工作台 Agent 基于 `@earendil-works/pi-coding-agent` 运行，记忆在会话之间全部丢失。pi 生态虽有现成记忆插件，但主流实现 `pi-memory` 采用环境式注入（每回合把记忆正文拼进 system prompt，上限约 16K 字符），上下文税随记忆量线性增长；`pi-memory-lite` 等轻量实现依赖 SQLite 原生模块或外部服务，均不符合本项目约束。

目标是建立一套**渐进披露、零后台进程、零额外模型线程**的记忆系统：

- 上下文成本固定且可控，不随记忆总量增长。
- 用户可以直接阅读、编辑、迁移所有记忆文件（纯 Markdown）。
- 项目记忆是跨工具资产：任何读取该仓库的编码 Agent（Codex、Claude Code、pi）都能获得记忆路由。
- 复用 pi 内核与仓库已有的机制（原生 AGENTS.md 加载链、隐藏消息注入、权限引擎），不重复造轮子。

架构参照 Claude Code auto memory 的成熟实践（用户规则与机器记忆分层、索引常驻加详情按需），并结合本仓库自身 `.memory/INDEX.md` 路由索引的验证经验。

## 二、总体架构

### 2.1 存储布局

```
<agentDir>/
├── AGENTS.md          # 全局用户规则（用户主权，Agent 经批准可改）
└── MEMORY.md          # 全局通用记忆（Agent 主权）

<工作空间>/
├── AGENTS.md          # 项目规则 + 记忆索引（同一个文件，分区管理）
└── .multideck/memory/
    ├── <topic>.md     # 项目记忆详情页，一个主题一个文件
    └── ...
```

项目的 `AGENTS.md` 内部用标记划分为两个区域：

```markdown
# AGENTS.md
（用户规则区——用户与 Agent 共同维护的自然语言规则，
 重构后须同步校对，Agent 发现与现状矛盾时立即修正）

<!-- multideck:memory-index:start -->
## Memory Index
（机器管理区：一行一条索引，格式 `- [触发词](.multideck/memory/<topic>.md) — 一行摘要`。
 此区域由工具维护，手工编辑会被覆盖；详情见各文件。）
<!-- multideck:memory-index:end -->
```

| 文件/区域 | 性质 | 写入方 | 加载方式 |
| --- | --- | --- | --- |
| 全局 `agentDir/AGENTS.md` | 用户对所有项目的规则 | 用户为主；Agent 修改**必须经用户批准** | pi 原生链注入 system prompt |
| 全局 `MEMORY.md` | Agent 学到的跨项目通用事实 | 仅 Agent | 隐藏消息注入，上限 100 行 |
| 项目 `AGENTS.md` 用户规则区 | 本项目的常驻行为规则 | 用户与 Agent 共同维护（见 3.5 防陈旧机制） | pi 原生链注入 system prompt（祖先链全量） |
| 项目 `AGENTS.md` 记忆索引区 | 机器维护的路由索引 | 仅 `write_memory` 工具，且**结构上只能改写标记区内** | 隐藏消息注入（从原生注入中剥离，见 2.2），上限 100 行 |
| `.multideck/memory/<topic>.md` | 长尾经验的完整内容 | 仅 Agent | 永不自动注入，按需 `read`/`grep` |

关键架构决策的说明：

- **索引放进项目 AGENTS.md 而不是独立 INDEX.md**。三个理由：互操作性——索引随 pi 原生链注入**任何**读取该仓库的 agent，记忆成为跨工具资产而非 MultiDeck 私有物；注入链路收敛——不必为索引单独维护注入通道；防陈旧——AGENTS.md 成为机器也在维护的活文件，Agent 每次写记忆都会接触它，发现规则区矛盾的机会大增。代价是索引区占据每个读取该仓库的 agent 的常驻上下文（上限 100 行，与本方案原来的 INDEX 成本相同，不外溢）。
- **索引是可重建的派生缓存，详情页才是事实源**。每个详情页首行（或 frontmatter）自带一行摘要。索引区被其他 agent 重写、被用户手工编辑冲掉、甚至整段丢失时，扫描详情页即可再生索引——这也是对"多工具共享文件必然互相踩踏"这一现实的结构性防御。
- **全局 MEMORY.md 不进全局 AGENTS.md**：全局规则文件被生态内所有工具读取，塞机器索引会污染用户对"规则文件"的认知；且全局记忆规模小、条目少，全文注入已足够，无需索引层。
- **项目记忆放在项目目录内**：记忆是资产，跟随仓库迁移、备份、多设备同步；写入时不执行任何 git 操作。`.multideck/` 在工作台文件树中是隐藏目录，用户在应用内无法直接查看记忆文件，v1 接受（纯文本可外部编辑；应用内记忆管理界面属后续迭代）。

### 2.1.1 项目 AGENTS.md 规则区与项目记忆的权责边界

两者同处一个文件更需要切开边界。边界不按内容分，按"常驻资格 × 权威性"分：

| | AGENTS.md 用户规则区 | 项目记忆（索引+详情页） |
| --- | --- | --- |
| 性质 | 对 Agent 的**指令**，权威约束 | Agent 的**经验笔记**，自我召回 |
| 作者 | 用户与 Agent 共同维护 | Agent 自主维护 |
| 准入门槛 | 高频、普遍适用——值得每回合占上下文 | 长尾经验——十次任务用到一次也值得留，但不配常驻正文 |

迁移规则：用户纠正若属于长期行为规则（"以后都这样做"），不写记忆，而是直接更新 AGENTS.md 规则区；记忆详情中反复被命中、已成为普遍约束的经验，可在征得用户同意后提炼升入规则区。反向不成立：规则区已有内容不复制进记忆（写入纪律的"不可推导"闸门兜底——规则区本身在上下文里，模型可直接查证）。

### 2.2 注入通道：静态指令与规则走原生链，动态记忆走隐藏消息

pi 在**会话创建时**一次性读取 AGENTS.md 冻结进 system prompt（`resource-loader` 的 `loadProjectContextFiles`），会话内不重读。system prompt 的组装顺序固定为 preamble → tools → rules → docs → addendum（appendSystemPrompt）→ project_context（AGENTS.md）→ skills——**AGENTS.md 天然落在 prompt 尾部**，仅 skills 与 cwd 更靠后，这个位置对前缀缓存友好：头部高复用内容不受尾部内容影响。pi 内核其实支持 `diffSystemPromptSections` 对单个 section 做中途补丁更新，但现有 `systemPromptTrim` 扩展以 forceSystemPrompt 方式返回整串，会把结构化 sections 压平、该机制随之失效；因此本方案不以"中途更新 system prompt"作为任何内容的新鲜度手段。

KV 缓存成本模型需要精确理解：缓存失效不是全有或全无，而是从**第一个变化的字节往后**全部重算。因此正确策略是"头部冻结 + 尾部 append-only"——system prompt 整体在会话内冻结（任何中途改写都会让其后整段对话历史重算，代价极大），需要新鲜度的内容一律以追加消息形式落在消息流尾部，失效范围仅限追加点之后。这个特性对两类内容影响不同，因此注入分三个通道：

通道一 pi 原生链：全局 AGENTS.md + 项目 AGENTS.md **用户规则区**。规则变化低频，创建期冻结是**有意接受**而非妥协——会话内编辑的规则下会话生效，与生态内所有工具行为一致；且编辑规则的回合通常就是用户主动发起的回合，当回合的对话历史尚短，即使考虑缓存代价也很小。实现上用 `DefaultResourceLoader` 的 `agentsFilesOverride` 在注入前**剥离记忆索引区**——否则索引被冻结后就失去意义。

通道二 `appendSystemPrompt`（会话级冻结）：**静态记忆指令**（3.3 全文）。创建期拼入，天然冻结，不参与 `before_agent_start` 的 systemPrompt 覆写竞争。

通道三 `before_agent_start` 隐藏 custom message（内容寻址刷新）：**动态记忆内容**——`MEMORY.md` 全文 + 项目 AGENTS.md 的记忆索引区。机制复用 `workbenchContext.ts` 模式：

- 首回合注入完整快照（`display: false`，用户不可见）。
- 之后每回合对源内容求哈希，仅在变化时重新注入最新完整快照作为追加消息；消息流 append-only，前缀缓存失效仅限变化点之后，写入低频故成本可忽略。
- `session_compact` 后重置注入状态，下一回合无条件重注——压缩丢弃消息历史后记忆依然在位。

由此会话内新写入的记忆下回合即可见、同工作区并行会话互见、用户或其他工具手改文件也会生效。

### 2.3 权限与写入边界

`write_memory` 是本系统唯一的记忆写入口，必须在权限引擎登记，否则未登记工具按 `UNKNOWN_EFFECT` 处理每次调用都弹审批卡。登记为**专用记忆写入**（kind: write，声明副作用仅限记忆目录与索引标记区），分档处理：

- `target: 'global'` 与 `target: 'project'`：低风险写入，auto 模式下不弹审批。
- `target: 'rules'`（改写**全局** `agentDir/AGENTS.md`）：**始终要求用户批准**，不受 auto 模式豁免。项目 AGENTS.md 的规则区不走此通道——它在工作区内，用普通文件工具经工作区自身审批语义编辑。

普通 `write`/`edit` 工具无权写入 `agentDir`（在工作区之外），记忆写入被强制收敛到 `write_memory` 单一入口。项目侧，`write_memory` 的工具实现**只允许改写索引标记区与 `.multideck/memory/` 目录**——即使 Agent 行为异常也无法通过此工具触碰规则区，这是"索引与用户规则同处一个文件"必须配的结构保证。

## 三、运作机制

### 3.1 召回：文件系统即搜索引擎

不注册任何检索工具。Agent 已有的 `read`/`grep` 就是记忆检索层：索引行的触发词负责路由，`grep` 负责全文兜底，`read` 负责加载详情页。其他编码 agent 读取仓库时同样通过 AGENTS.md 里的索引行获得路由——这是索引放在 AGENTS.md 的核心红利。

### 3.2 写入：`write_memory` 工具协议

为什么不直接用普通 `write`/`edit` 工具编辑记忆文件？`write_memory` 的增量收益在纯文件工具无法提供的硬保证：

- **权限分层**：权限引擎对工作区外路径一律弹审批。没有专用工具，要么每次写全局记忆都弹卡，要么把 agentDir 加进写白名单（AGENTS.md 一并放开，rules 必批的语义落空）。专用工具才能精确实现"global/project 免审批、rules 必批"。
- **容量硬约束**：100 行上限是"上下文成本固定可控"承诺的支柱，纯 edit 没有任何机制强制。索引区与详情页的**原子同步**、秘密过滤同理——这些都是系统固定成本价值主张的承重墙。
- **写入 ergonomics**：upsert 按 key 直改，省去"先读全文再编辑"的一次读取 token，消除匹配失败的格式漂移。
- **并发互斥**：进程内按文件路径的互斥锁只能托管在工具内部。
- **行为可见性**：独立的 `write_memory` 调用让记忆操作在会话 UI 中显式可见，用户能看出 Agent 记了什么。

纪律分工：内容该不该写是 prompt 契约（3.3），结构与格式是工具强制——模型不守纪律的部分靠 prompt，模型无法自律的部分（并发、容量、索引一致）靠工具。

```
write_memory({
  target: 'global' | 'project' | 'rules',
  action: 'upsert' | 'remove' | 'rewrite' | 'rebuild-index',
  key?: string,        // 条目寻址键。global：MEMORY.md 内条目键；project：详情页 slug；rules：规则条目键
  title?: string,      // 一行索引摘要（含触发词），project upsert 时必填
  content?: string     // 正文；rewrite 时为目标文件完整新内容
})
```

四个动作的职责：

- `upsert`：按 key 定位条目，存在则替换、不存在则新增。项目 upsert 在同一原子操作中写详情页并同步索引区。
- `remove`：按 key 删除条目；项目记忆删除索引行（详情页文件保留为孤儿，成本可忽略，后续 upsert 可复活）。
- `rewrite`：原子替换目标内容全文（MEMORY.md 整体，或索引区整体）。它是容量管理的闭环关键——写满时 Agent 读取全文、合并精简、单次 rewrite 写回，避免逐条 upsert 在超限状态下无法收敛的死循环。
- `rebuild-index`：扫描 `.multideck/memory/` 详情页首行摘要，重建索引区。用于索引被其他 agent 或用户手工编辑冲掉后的自愈——因为详情页才是事实源，索引永远可重建。

工具内部硬保证：

- 索引区边界：`write_memory` 对项目 AGENTS.md 的全部修改限定在 `<!-- multideck:memory-index:start/end -->` 标记内；标记不存在时自动追加创建，标记外内容只读。
- 容量管控（写入前校验）：写入结果导致 `MEMORY.md` 或索引区超过 100 行时**拒绝写入**，返回行数统计，引导用 `rewrite` 精简后重试。不做"写入成功但报错"的死循环设计。
- 冲突取代：upsert 语义天然要求同 key 覆盖；写入纪律进一步要求新事实取代旧条目而非并列共存——矛盾记忆并存比没有记忆更糟。
- 并发安全：所有 Agent 会话同处 Electron 主进程，写入走进程内按文件路径的互斥锁 + 临时文件 rename 原子落盘。
- 秘密过滤：拒绝写入匹配常见密钥格式的内容。注意边界：用户手工粘贴进记忆文件的秘密不在防护范围；项目记忆随仓库迁移，误提交即泄露——首次在项目内创建记忆目录时若检测到 git 管理，在回复中提示用户可自行决定是否提交。
- 无工作区保护：会话 cwd 未绑定有效工作区时，`target: 'project'` 直接报错引导改用 global。
- 可追溯：条目带日期戳。

### 3.3 写入与召回纪律（静态指令全文）

以下指令文本经 `appendSystemPrompt` 注入，是记忆质量的核心杠杆。设计目标是**防琐碎、只记高价值**，同时控制篇幅：

```
<memory_system>
你有跨会话持久记忆。全局通用事实在 MEMORY.md（已注入上下文）；
当前项目的记忆索引在 AGENTS.md 的 Memory Index 区（已注入），详情页在 .multideck/memory/ 下按需 read。

【何时写记忆】写入前必须同时通过三道闸门，任一不满足则不写：
1. 高价值：能改变未来行为——避免重犯错误、节省重新推导、或是用户的稳定偏好。
   一次性任务细节、临时状态、寒暄信息不属于此类。
2. 不可推导：无法从代码、git 历史、AGENTS.md 或记忆已有条目中推出。
3. 跨会话有效：换一个会话、过几天再看仍然成立。
典型该写：用户明确纠正你（这是最有价值的记忆）；用户说"记住"；
已验证的环境怪癖与绕行方案；项目决策及其原因。
拿不准就不写。记忆噪音的代价高于漏记。

【何时更新记忆与规则】用户纠正了已记录的事实、发现条目过时、或新事实与旧记忆冲突时，
立即用 write_memory 更新或删除旧条目——取代而非并列。
用户的纠正若是长期行为规则（"以后都这样做"），不要记进记忆，直接更新 AGENTS.md 规则区。
重构、迁移、目录调整后，必须核对 AGENTS.md 规则区是否仍然成立，过时的约束同批修正；
发现 AGENTS.md 与现状矛盾时立即修复，不等用户指出。
写入用 write_memory（global/project/rules 三档），不要直接编辑记忆文件与索引区。

【何时查记忆】任务涉及本项目特定模块、历史决策或环境问题时，先对照 Memory Index
判断有无相关详情页再动手；用户提到"上次""之前""老问题"时先查记忆再回答；
索引未命中但怀疑有记录时，用 grep 扫 .multideck/memory/。
</memory_system>
```

### 3.4 维护

- 删除是维护主力：用户纠正已存事实或记忆不再成立时，upsert/remove 立即处理。
- 容量满时的精简：`rewrite` 闭环，由 Agent 在前台会话内完成——消耗当次会话的模型调用，但属正当工作，不产生后台线程；"零额外模型调用"指无线程化/后台化调用。
- 索引自愈：`rebuild-index` 从详情页再生索引，应对多工具共享文件的踩踏。
- 用户兜底：所有文件纯文本，可手工编辑（索引区会被工具重写，详情页与 MEMORY.md 的手工编辑完全生效）；删除 `.multideck/memory/` 或 `MEMORY.md` 即重置对应记忆。

### 3.5 AGENTS.md 防陈旧机制

AGENTS.md 的根本风险是"知识落后于代码"：重构后旧约束残留，比没有约束更糟。本系统的对策分三层，按成本递增：

1. **纪律层（v1 主力，零成本）**：3.3 指令中的两条——重构类任务必须把 AGENTS.md 校对纳入同批工作；发现矛盾立即修复。这把"文档随代码腐烂"变成"文档随代码演进"的实时维护。它依赖模型自觉，但因为规则区就在上下文里，矛盾的暴露机会天然很高。
2. **结构层（v1 已含）**：索引区由机器高频维护，AGENTS.md 不再是写一次就没人碰的死文件——Agent 每次写记忆都在接触它，连同规则区一起被"看见"的频率大幅提高。
3. **检测层（明确不做，留作扩展点）**：不做后台定时审计、不做 git diff 触发的自动漂移检测——属于投机复杂度。若日后纪律层被实践证明不够，优先考虑的最小增量是"大型重构任务完成时，由用户在审批环节看到一条 AGENTS.md 校对提醒"，而非自动化检测。

## 四、明确不做

- 不做 heartbeat / 后台蒸馏 Agent。事后蒸馏在信息最贫瘠的时刻做最重要的判断，且每会话叠加固定 token 税；纠正发生的当下由前台 Agent 即时写入，质量和成本都更优。若日后出现"同一纠正反复跨会话重现"的真实漏记证据，再考虑会话结束时单次蒸馏的简化版。
- 不做向量检索 / embedding / qmd 索引。几十到几百条记忆的规模下，`grep` + 索引路由完全够用；原生模块依赖在 Electron 里是明确的构建负担。
- 不引入后台进程。系统全生命周期只有前台 Agent 的工具调用产生读写。
- 子 Agent 会话不注册 `write_memory`，记忆对子 Agent 是只读的（原 v1 决策"不装配记忆"已在 7.3 修订为只读共享语义，原因见该节）。

## 五、实现接入点（概要）

以 pi 扩展形式落地，接入 `AgentSessionService.buildCompressionExtensions` 的 `extensionFactories` 链路（该链路主会话与 Worker 子会话共享，子会话的差异化处理见 7.3）：

- 索引区剥离：`AgentResourceLoader` 利用 `agentsFilesOverride` 在原生注入前剥掉 `<!-- multideck:memory-index -->` 标记区（主会话与 Worker 子会话均开启，见 7.3）。
- 静态指令：加入 `AgentResourceLoader` 的 `appendSystemPrompt` 数组，创建期拼入、天然冻结。
- 动态注入：`before_agent_start` 返回隐藏 custom message（`customType: 'multideck:memory_snapshot'`，`display: false`），按 2.2 的哈希刷新 + compact 重置机制实现；渲染层按既有 hidden custom type 惯例不展示。
- `write_memory` 工具：按 3.2 协议实现；在 `permissionPolicy`/`PermissionEngine` 登记专用 effect 与合法写路径，`target: 'rules'` 始终要求用户批准。
- 不改动 pi 内核，不新增 IPC。记忆文件属用户数据，不进日志、不进遥测；`agentFileChangeTracker` 已忽略 `.multideck`（但注意：对 AGENTS.md 索引区的修改发生在 AGENTS.md 文件上，会正常出现在 diff 审阅中——符合预期，用户可见记忆索引的演化）。

## 六、验收标准

- 新会话上下文包含：pi 原生链注入的 AGENTS.md 规则区（不含索引区）、隐藏消息注入的 MEMORY.md 与索引区；详情页正文不自动出现。同会话内写入记忆后下一回合新索引行可见，压缩后依然可见。
- 用户说"记住：这个仓库只用 pnpm"后，记忆正确落入对应层（项目→详情页+索引行；通用→MEMORY.md），新会话可经索引路由召回细节；用 Codex CLI 等其他 agent 打开同一仓库，也能从 AGENTS.md 看到索引行。
- 纠正已存事实时旧条目被取代而非并列；写入超上限时工具拒绝并返回行数统计，`rewrite` 精简闭环可完成；手工抹掉索引区后 `rebuild-index` 能从详情页完整再生。
- auto 权限模式下 `target: global/project` 连续写入不弹审批；`target: rules` 每次都弹审批；`write_memory` 无法改写索引标记区外的任何字节。
- 无工作区会话写 project 报错；同工作区两个并行会话写入后彼此下一回合互见，索引无半写损坏。
- 全程无后台进程；删除 `.multideck/memory/` 后详情消失但项目其余功能不受影响。

## 七、实施说明（2026-12-01 17:25 实现定稿）

已实现，实现相对设计稿的具体化与偏差记录如下：

- **落地文件**：`src/main/services/memoryStore.ts`（存储编排层）、`memoryTool.ts`（write_memory 工具）、`memoryPrompt.ts`（纪律指令）、`src/main/extensions/memorySnapshot.ts`（动态注入扩展）；接线在 `AgentSessionService` 三个会话创建点（new/resume/fork）。
- **纪律指令改为英文**（用户拍板），且引用精确的注入位置标签：规则在 system prompt 的 `<project_instructions>`，记忆在隐藏消息 `<memory_snapshot>` 内的 `<global_memory>` / `<project_memory_index>`——消除"文件已注入"措辞与实际注入形态的歧义。
- **写入工具注册通道**：`write_memory` 走 `customTools`（沿用 web_search/image_gen 既有模式）而非扩展注册，效果等价。
- **rules upsert 的 key 格式**：与详情页 slug 同规则（1-64 位小写字母/数字/连字符），作为 `## <key>` 小节标题写入全局 AGENTS.md——放弃自然语言标题匹配（标题 editdistance 匹配是格式漂移重灾区），小节级精确替换、其余内容逐字节保留。
- **空记忆墓碑**：记忆从有到无时注入一次 `<memory_snapshot empty="true" />` 纠正消息流中的旧快照；从未注入过或压缩重置后为空时不注入（零成本承诺优先）。
- **注入状态存放**：lastHash 存服务层会话条目（`ActiveSessionEntry.lastInjectedMemoryHash`）而非扩展闭包，防止资源加载器 reload 重注册工厂导致状态丢失与双重注入；`navigateTree` rewind 改写历史后同步重置。
- **权限实现**：`write_memory` 登记 kind=write/paths=declared；`decidePermission` 特判——rules 任何模式弹审批（bypass 不豁免、白名单因无 path 参数结构性无法命中、NO_ALWAYS_ALLOW 隐藏"总是允许"按钮），global/project 在 auto/bypass 直通、readonly 拒绝；memory-rules-write 新增理由码同步五个登记点（policy 枚举、shared 类型、CATEGORY_LABELS、NO_ALWAYS_ALLOW、narrator switch）。
- **已知偏差**：`write_memory` 对 AGENTS.md 索引区的修改**不会**出现在 diff 审阅（file change tracker 依赖工具 args 的 path 参数，write_memory 无此参数）——记忆操作本身作为工具调用在会话 UI 可见，设计稿"符合预期"一句按此修正理解；项目记忆绑定 cwd（即会话工作区根），祖先目录 AGENTS.md 中的索引区不参与注入（边界决策）。
- **冒烟验证**：`scratch/memory-smoke/` 三组脚本共 87 项断言全过（存储编排、工具编排、权限裁决、真实 pi DefaultResourceLoader 剥离、注入状态机）；tsconfig.node/web 类型检查与 eslint 全清，pnpm run build 通过。运行时端到端验收（真实会话写入-召回-压缩重注）以独立 worker 验收为准。

### 7.1 独立审查返修（2026-12-01 第二轮）

规格审查 worker 实证发现两类硬违约与一批腐蚀型缺陷，已全部修复并固化进冒烟回归（smoke4）：

- **C1 容量半写**：upsert 原顺序为先详情后索引，容量拒绝时详情页已落盘成孤儿。修复：容量预检在合并条目集上先行（agentsPath 锁内），通过后详情页与索引在同一锁内顺序落盘。
- **C2 字节腐蚀**：`spliceIndexRegion` 原实现归一化换行导致标记区外 CRLF 被改写为 LF。修复：索引区定位与拼接全程在原始字节上进行（`findIndexRegionRaw` + `readRawTextIfExists`），标记外内容逐字节透传，索引区内部按文件主导换行符重写。rules 小节同理重写为行区间外科手术——代码围栏内的 `## ` 不再被当作小节标题，小节间空行与行尾空白原样保留。
- **M2 幽灵小节**：MEMORY.md 条目标题改为日期强制（`## key · YYYY-MM-DD`），正文里不带日期的二级标题永远算条目内容，replace/remove 语义恢复正确。
- **M3/Mi1 注入状态机**：压缩与 rewind 后统一置 `force` 哨兵——下一回合无论哈希是否巧合相同都按当前真实状态强制重注一次（快照或空墓碑），覆盖"残留旧快照"全部剧本；代价上限一条 20 token 小消息，换取状态机简单且全剧本正确。
- **M4 跨会话写竞态**　`write_memory` 按目标锁定全局 MEMORY.md、全局 AGENTS.md 或项目 AGENTS.md 和对应的记忆详情页。普通 write/edit 写入相同路径时也使用这把锁。记忆工具单独处理，不进入普通文件的撤销记录。
- **M5 git 提示**：首次创建项目记忆目录且检测到 `.git` 时，upsert 结果附提交决策提示。
- **Mi2/Mi3**：rebuild-index 对详情页摘要做秘密形状扫描（命中跳过并报告）；rules 单条正文超 100 行拒绝写入（全局规则注入每个会话 system prompt，属成本承诺范围）。

### 7.2 运行时验收返修（2026-12-01 第三轮）

运行时验收 worker 在真实模型回合下验证通过验收项 1-5 与容量预检、围栏保护回归，并发现两处残余缺陷，已修复：

- **P1 索引区定位正则跨行吞字节**：`findIndexRegionRaw` 初版用 `\s*`（含 `\r\n`）匹配标记行，会吞掉标记前后的空行并把 `\r` 孤悬在区外，CRLF 文件经一次写入即出现标记粘连与混合换行。修复：弃用正则，改为字面定位 + 行边界手工展开，`region.end` 定义为 end 标记行内容末尾（行尾换行字节归外部保留）。smoke4 新增 C2b/C2c 字节级断言精确复刻验收实证场景。
- **P3 rules 正文裸 `## ` 标题**：会被小节解析器当作新小节边界，upsert/remove 后残留孤儿。修复：写入期护栏——围栏外裸二级标题拒绝写入并引导改用 `###` 或代码围栏。
- **验收项 6 的已知行为记录**：`newSession` 的 cwd 缺省 fallback 到 `process.cwd()`（dev 下即仓库根），`cwdIsValidWorkspace` 只检查目录存在——无工作区保护分支在 dev 实例结构性不可达，project 写入会落进仓库根的 `.multideck/`。v1 接受该行为并记录于此；后续如需收紧，语义选项是"cwd 等于 process.cwd 回退值时拒绝 project 写入"。

### 7.3 子代理记忆语义修订（2026-12-01 第四轮，业界实践对照后）

对照业界实践（Claude Code 子代理冻结快照、Letta 多代理共享记忆块）审查后发现：原 v1 决策"子会话不装配记忆"与实现事实不符且语义不自洽——子会话经共享 `buildCompressionExtensions` 实际收到 `<memory_snapshot>` 动态注入，却没有解释该内容的纪律指令，构成"有内容、无说明"的中间态；同时索引区在原生链冻结一份、隐藏消息又新鲜注入一份，双倍占上下文。本轮将子代理语义定稿为**只读共享**，而非设计稿原述的零装配：

- **保留快照注入**：Worker 子会话继续经共享扩展链路接收 `<memory_snapshot>`——子代理读取项目经验本身有价值，且剥离成本高于补齐说明。
- **专用只读指引**：子会话拼入 `workerMemoryGuidancePrompt()`（`memoryPrompt.ts`），刻意不复用主版本 `memorySystemPrompt()`——主版本声明了 write_memory / rules 审批等写入路径，原样注入等于向 worker 宣称一套它不具备的能力。worker 版本只解释快照语义、详情页按需 read/grep、记忆写入归属父代理，并建立产出回流约定：worker 发现的持久价值事实写进交付报告，由父代理裁决是否落记忆。
- **剥离索引区**：子会话 loader 同样开启 `stripMemoryIndex`，消除"冻结副本 + 新鲜快照"双份索引的重复注入。
- **不注册 write_memory 不变**：记忆写入仍收敛于主会话单一入口，多 writer 竞态问题在结构上不存在。
