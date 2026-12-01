> Created: 2026-12-01 15:30 (UTC+8)

# Agent 记忆系统设计方案

## 一、背景与目标

工作台 Agent 基于 `@earendil-works/pi-coding-agent` 运行，记忆在会话之间全部丢失。pi 生态虽有现成记忆插件，但主流实现 `pi-memory` 采用环境式注入（每回合把记忆正文拼进 system prompt，上限约 16K 字符），上下文税随记忆量线性增长；`pi-memory-lite` 等轻量实现依赖 SQLite 原生模块或外部服务，均不符合本项目约束。

目标是建立一套**渐进披露、零后台进程、零额外模型线程**的记忆系统：

- 上下文成本固定且可控，不随记忆总量增长。
- 用户可以直接阅读、编辑、迁移所有记忆文件（纯 Markdown）。
- 复用 Agent 已有的文件读写能力完成检索，不引入新依赖。
- 复用 pi 内核与仓库已有的机制（原生 AGENTS.md 加载链、隐藏消息注入、权限引擎），不重复造轮子。

架构参照 Claude Code auto memory 的成熟实践（用户规则与机器记忆分层、索引常驻加详情按需），并结合本仓库自身 `.memory/INDEX.md` 路由索引的验证经验。

## 二、总体架构

### 2.1 两层存储

```
<agentDir>/
├── AGENTS.md          # 全局用户规则（用户主权，Agent 经批准可改）
└── MEMORY.md          # 全局通用记忆（Agent 主权）

<工作空间>/.multideck/memory/
├── INDEX.md           # 项目记忆索引：一行一条（触发词 → 详情文件）
├── <topic>.md         # 项目记忆详情页，一个主题一个文件
└── ...
```

| 文件 | 内容 | 写入方 | 加载方式 |
| --- | --- | --- | --- |
| `AGENTS.md` | 用户写给 Agent 的规则、偏好、禁忌 | 用户为主；Agent 可修改但每次修改必须经用户批准 | pi 原生加载链自动注入 system prompt，本系统不重复建设 |
| `MEMORY.md` | Agent 学到的跨项目通用事实：用户身份、习惯、设备环境 | 仅 Agent | 隐藏消息注入（见 2.2），上限 100 行 |
| 项目 `INDEX.md` | 项目记忆索引 | 仅 Agent | 隐藏消息注入，上限 100 行（约 2K 字符） |
| 项目详情页 | 决策、踩坑、架构约束、环境怪癖的完整内容 | 仅 Agent | 永不自动注入，按需 `read`/`grep` |

两点架构决策的说明：

- 用户规则层**复用 pi 原生机制**。pi 的 resource loader 自动把 `agentDir/AGENTS.md`（以及 cwd 祖先链上的 AGENTS.md/CLAUDE.md）注入 system prompt，无需自写注入代码。由此带来的语义代价需要接受：该文件会被生态内其他 pi/Claude Code 系工具共同读取，它承载的是"用户对所有编码助手"的规则。我们不做产品私有文件名（私有文件名无法被原生链加载），文档和 UI 中如实向用户说明这一共享语义。
- 项目记忆**放在项目目录内**。项目记忆是资产，跟随仓库迁移、备份、多设备同步；写入时不执行任何 git 操作，是否提交由用户决定。`.multideck/` 在工作台文件树中是隐藏目录，用户在应用内无法直接查看记忆文件，v1 接受这一现状（文件本身纯文本，可用外部编辑器打开；应用内记忆管理界面属后续迭代）。

### 2.2 注入通道：静态指令走 system prompt，动态内容走隐藏消息

注入分两个通道，这是与本仓库 `workbenchContext.ts` 既有先例同构的设计：

通道一 `appendSystemPrompt`（会话级冻结）：只放**静态规则文本**——记忆系统在哪里、什么时候写、什么时候查（见 3.3）。它在会话创建时拼入，天然冻结，不受压缩影响，也不与 `systemPromptTrim` 的逐回合强制覆写产生顺序竞争。

通道二 `before_agent_start` 隐藏 custom message（内容寻址刷新）：放**动态内容**——`MEMORY.md` 全文 + 当前工作区 `INDEX.md` 全文。机制复用 `workbenchContext` 模式：

- 首回合注入完整快照（`display: false`，用户不可见）。
- 之后每回合对两个文件内容求哈希，仅在内容变化时重新注入最新完整快照作为追加消息。消息流 append-only，前缀缓存失效范围仅限变化点之后的部分；记忆写入是低频事件，实际成本可忽略。
- `session_compact` 后重置注入状态，下一回合无条件重新注入——保证压缩丢弃消息历史后记忆内容依然在位。

这个设计同时解决三个场景：会话内新写入的记忆立即可见（写工具刚执行完，下回合哈希即变化）；同工作区并行会话互见（对方写入导致文件内容变化）；用户手工编辑文件会话内生效。

### 2.3 权限与写入边界

`write_memory` 是本系统唯一的记忆写入口，必须在权限引擎中登记，否则未登记工具按 `UNKNOWN_EFFECT` 处理，每次调用都弹审批卡。登记为**专用记忆写入**（kind: write，声明副作用仅限记忆目录），分两档处理：

- `target: 'global'` 与 `target: 'project'`：低风险写入，auto 模式下不弹审批。
- `target: 'rules'`（即改写 `AGENTS.md`）：规则变更是高影响操作，**始终要求用户批准**，不受 auto 模式豁免——这是"Agent 可改但需用户批准"的实现点，批准交互复用现有权限审批链路。

`agentDir` 与项目记忆根目录都登记为 `write_memory` 的合法写路径；Agent 的普通 `write`/`edit` 工具无权写入 `agentDir`（在工作区之外），记忆写入被强制收敛到 `write_memory` 单一入口，格式与索引一致性由此得到硬保证。

## 三、运作机制

### 3.1 召回：文件系统即搜索引擎

不注册任何检索工具。Agent 已有的 `read`/`grep` 就是记忆检索层：`INDEX.md` 的触发词负责路由，`grep` 负责全文兜底，`read` 负责加载详情页。静态指令（见 3.3）告诉模型何时该查。

### 3.2 写入：`write_memory` 工具协议

```
write_memory({
  target: 'global' | 'project' | 'rules',
  action: 'upsert' | 'remove' | 'rewrite',
  key?: string,        // 条目寻址键。global：MEMORY.md 内条目键；project：详情页 slug；rules：规则条目键
  title?: string,      // 一行索引摘要（含触发词），project upsert 时必填
  content?: string     // 正文；rewrite 时为目标文件完整新内容
})
```

三个动作的职责：

- `upsert`：按 key 定位条目，存在则替换、不存在则新增。全局与项目统一用 key 寻址——没有寻址键就无法支持"纠正已有记忆"这一核心场景。
- `remove`：按 key 删除条目；项目记忆同时删除索引行（详情页文件保留为孤儿，成本可忽略，重新启用时由后续 upsert 复活）。
- `rewrite`：原子替换目标文件全文。它是容量管理的闭环关键——`MEMORY.md`/`INDEX.md` 写满时，Agent 读取全文、合并精简、单次 `rewrite` 写回，避免逐条 upsert 在超限状态下无法收敛的死循环。

工具内部硬保证：

- 索引同步：项目 upsert/remove/rewrite 在同一个原子操作中同步 `INDEX.md` 与详情页，不存在只写一边的中间态。
- 容量管控（写入前校验）：写入结果会导致 `MEMORY.md`/`INDEX.md` 超过 100 行时**拒绝写入**，返回当前行数与超限行数，引导 Agent 用 `rewrite` 精简后重试。不做"写入成功但报错"——那会让精简本身陷入无法写入的死循环。
- 冲突取代：upsert 语义天然要求同 key 覆盖；写入纪律（3.3）进一步要求新事实取代旧条目而非并列共存——矛盾记忆并存比没有记忆更糟。
- 并发安全：所有 Agent 会话同处 Electron 主进程，写入走进程内按文件路径的互斥锁 + 临时文件 rename 原子落盘，同工作区并行会话不会产生索引半写状态。
- 秘密过滤：拒绝写入匹配常见密钥格式（API key、token、`password=` 等）的内容。注意边界：这只挡工具路径，用户手工粘贴进记忆文件的秘密不在防护范围，且项目记忆随仓库迁移时误提交即泄露——首次在项目内创建记忆目录时，若检测到 git 管理，在回复中提示用户可自行决定是否提交。
- 无工作区保护：会话 cwd 未绑定有效工作区时，`target: 'project'` 直接报错引导改用 global，防止把项目记忆写进应用安装目录等错误位置。
- 可追溯：条目带日期戳。

### 3.3 写入与召回纪律（静态指令全文）

以下指令文本经 `appendSystemPrompt` 注入，是记忆质量的核心杠杆。设计目标是**防琐碎、只记高价值**，同时控制篇幅：

```
<memory_system>
你有跨会话持久记忆。全局通用事实在 MEMORY.md（已注入上方上下文）；
当前项目的记忆索引在 .multideck/memory/INDEX.md（已注入），详情页在同目录下按需 read。

【何时写记忆】写入前必须同时通过三道闸门，任一不满足则不写：
1. 高价值：能改变未来行为——避免重犯错误、节省重新推导、或是用户的稳定偏好。
   一次性任务细节、临时状态、寒暄信息不属于此类。
2. 不可推导：无法从代码、git 历史、AGENTS.md 或记忆已有条目中推出。
3. 跨会话有效：换一个会话、过几天再看仍然成立。
典型该写：用户明确纠正你（"不对，应该用 pnpm"——这是最有价值的记忆）；
用户说"记住"；已验证的环境怪癖与绕行方案；项目决策及其原因。
拿不准就不写。记忆噪音的代价高于漏记。

【何时更新记忆】用户纠正了已记录的事实、发现条目过时、或新事实与旧记忆冲突时，
立即用 write_memory 更新或删除旧条目——取代而非并列。
写入用 write_memory（global/project/rules 三档），不要直接编辑记忆文件。

【何时查记忆】任务涉及本项目特定模块、历史决策或环境问题时，先对照 INDEX.md
判断有无相关详情页再动手；用户提到"上次""之前""老问题"时先查记忆再回答；
索引未命中但怀疑有记录时，用 grep 扫 .multideck/memory/。
</memory_system>
```

### 3.4 维护

- 删除是维护主力：用户纠正已存事实或记忆不再成立时，upsert/remove 立即处理。
- 容量满时的精简：`rewrite` 闭环（见 3.2），由 Agent 在前台会话内完成——这消耗当次会话的模型调用，但属于用户会话的正当工作，不产生后台线程；"零额外模型调用"的口径指无线程化/后台化调用。
- 用户兜底：所有文件纯文本，用户可随时手工编辑；删除 `.multideck/memory/` 即重置项目记忆，删除 `MEMORY.md` 即重置全局记忆。

## 四、明确不做

- 不做 heartbeat / 后台蒸馏 Agent。事后蒸馏在信息最贫瘠的时刻做最重要的判断，且每会话叠加固定 token 税；纠正发生的当下由前台 Agent 即时写入，质量和成本都更优。若日后出现"同一纠正反复跨会话重现"的真实漏记证据，再考虑会话结束时单次蒸馏的简化版。
- 不做向量检索 / embedding / qmd 索引。几十到几百条记忆的规模下，`grep` + 索引路由完全够用；原生模块依赖在 Electron 里是明确的构建负担。
- 不引入后台进程。系统全生命周期只有前台 Agent 的工具调用产生读写。
- 子 Agent 会话（SubagentService）v1 不装配记忆：不注入、不注册 `write_memory`。子 Agent 任务聚焦、生命周期短，漏记代价低；它仍可通过工作区内文件工具直接读 `.multideck/memory/`。此为明确的范围决策，后续按需开放。

## 五、实现接入点（概要）

以 pi 扩展形式落地，接入 `AgentSessionService.buildCompressionExtensions` 的 `extensionFactories` 链路（`SubagentService` 不接入）：

- 静态指令：加入 `AgentResourceLoader` 的 `appendSystemPrompt` 数组（与 envPrompt 并列），创建期拼入、天然冻结，不参与 `before_agent_start` 的 systemPrompt 覆写竞争。
- 动态注入：`before_agent_start` 返回隐藏 custom message（`customType: 'multideck:memory_snapshot'`，`display: false`），按 2.2 的哈希刷新 + compact 重置机制实现；渲染层按既有 hidden custom type 惯例不展示。
- `write_memory` 工具：按 3.2 协议实现；在 `permissionPolicy`/`PermissionEngine` 登记专用 effect 与合法写路径，`target: 'rules'` 始终要求用户批准。
- 不改动 pi 内核，不新增 IPC。记忆文件属用户数据，不进日志、不进遥测；`agentFileChangeTracker` 已忽略 `.multideck`，记忆写入不出现在 diff 审阅中（符合预期，避免噪音）。

## 六、验收标准

- 新会话上下文中包含 AGENTS.md（pi 原生链）、MEMORY.md 与当前工作区 INDEX（隐藏消息），且不含任何详情页正文；同会话内写入记忆后下一回合新索引行可见，压缩后依然可见。
- 用户说"记住：这个仓库只用 pnpm"后，记忆正确落入对应层（项目→详情页+索引行；通用→MEMORY.md），新会话可经索引路由召回细节。
- 纠正已存事实时旧条目被取代而非并列；写入超上限时工具拒绝并返回行数统计，`rewrite` 精简闭环可完成。
- auto 权限模式下 `target: global/project` 连续写入不弹审批；`target: rules` 每次都弹审批。
- 无工作区会话写 project 报错；同工作区两个并行会话写入后彼此下一回合互见，索引无半写损坏。
- 全程无后台进程；删除 `.multideck/memory/` 后项目记忆完全消失，不影响其他功能。
