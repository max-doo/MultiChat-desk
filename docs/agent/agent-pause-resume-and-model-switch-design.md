# Agent 断点续跑（暂停/播放）、中途切模型与限流状态收敛设计方案

> Created: 2026-12-07 13:22 (+08:00)
> 状态：设计评审中（待确认后分阶段实施）

---

## 一、背景与目标

### 1.1 痛点与诉求

1. **手动暂停后缺少一键续跑（断点重连）**：用户误触停止按钮或主动暂停以检查进度/更换模型后，目前必须在输入框手动发送“继续”才能恢复，既繁琐又会在聊天记录中插入一条冗余的用户消息气泡。
2. **网络限流/失败后状态卡死（现网 Bug）**：当请求因网络波动、上游限流（429）或额度耗尽失败时，前端按钮有时仍维持停止态、`session` 仍显示为“进行中”，且自动重试退避期间缺乏状态提示。
3. **额度不足时的中途切模型机制不闭环**：模型额度用尽或响应慢时，用户需要中途切换到其他模型/供应商继续未完成任务，现有机制对“运行中切模型何时生效”“退避期/失败后如何一键用新模型续接”缺乏引导与闭环。

### 1.2 核心产品约束（已确认）

- **播放按钮可见性规则**：Composer 右下角主动作按钮**仅在用户手动暂停（末条 assistant 消息为 `status === 'aborted'`）时显示播放按钮（`play_arrow`）**；网络限流或供应商报错失败（`status === 'error'`）**不显示**播放按钮，而是恢复常规发送态并在错误卡片内提供模型切换/重试引导。
- **零对话污染**：点击播放按钮续跑不得在界面中生成一条虚假的“继续”用户气泡，也不应改变当前用户回合序号（`turnCounter`）、会话标题（`title`）或撤回（`rewind`）边界。

---

## 二、外部调研：Codex 与主流 Agent 常规机制

### 2.1 Codex 暂停 / 播放继续机制

由于大模型推理 API（OpenAI Responses / Chat Completions、Anthropic Messages 等）本质上是**无状态的单次 HTTP/SSE 请求**，不存在“冻结某条网络流并在服务端原地恢复”的能力。包括 OpenAI Codex 在内的所有 Agent，其“暂停与播放续跑”底层都是：

> **安全中断（Checkpoint）+ 合法历史归一化 + 零摩擦续跑触发（Resume）**

结合 `openai/codex` 开源仓库（`codex-rs` / `app-server`）源码讨论与公开文档/Issue，Codex 主要由两层机制支撑：

1. **Goal Mode（`/goal`）的原生 Pause / Play 控件**
   - 在 `/goal` 持久目标循环中，`codex-rs` 的 `app-server` 维护显式状态机（`active` / `paused` / `completed`），并持久化会话 JSONL 与目标状态。
   - **Pause**：向 `app-server` 发送 `turn/interrupt` 中止当前 turn，将目标标记为 `paused`。
   - **Play（`/goal resume`）**：由 `app-server` 基于已有 transcript 与当前工作区文件状态，**自动向会话注入一条运行时续跑消息**以发起新的 turn，免去用户手打 `"continue"`。
2. **普通会话的中断与上下文合法化**
   - 普通会话点击 Stop / `Esc` 同样下发 `turn/interrupt` 并触发 `EventMsg::TurnAborted`。
   - **防止孤儿 `tool_call`**：`codex-rs/core/src/context_manager/normalize.rs` 中的 `ensure_call_outputs_present()` 会在构造下一轮请求前扫描历史，对所有未返回结果的 `tool_call` 补齐合成输出 `FunctionCallOutputPayload::from_text("aborted")`，以满足上游 API 强制 `tool_call` 与 `tool_output` 成对的契约。
   - **普通会话的已知缺口**：`openai/codex` GitHub Issue（如 #26257、#43605、#64354）也表明，非 `/goal` 普通会话中历史上同样长期缺乏一键 Resume 按钮，用户常需手动回复 `"continue"` 或利用待审批提示暂挂流程。

### 2.2 主流 Agent 中途切模型与额度不足处理调研

综合 **Claude Code**、**Cursor**、**Codex**、**Cline / Roo Code** 与 **OpenCode**（含 `oh-my-opencode`）的公开设计，业界处理“运行中切模型”与“额度耗尽”遵循四项共识：

| 模式 | 代表产品 | 核心做法 | 对 MultiDeck 的启示 |
| --- | --- | --- | --- |
| **1. 随时热切（Next-Turn Hot-Swap）** | Claude Code (`/model`)、Cline/Roo Code Profile、Cursor | 对话历史与磁盘状态无缝继承，新模型在下一轮请求直接生效，不清空现有上下文 | MultiDeck 底层 `prepareNextTurn` 已支持热切，只需补齐运行中切换的生效提示 |
| **2. 区分瞬态限流与硬额度耗尽** | Claude Code、Codex、OpenCode | **瞬态 429/503/断连**：指数退避重试 + UI 明确显示等待倒计时；**硬额度耗尽（`insufficient_quota`/订阅窗耗尽）**：立即停试并提示换模型或切 Pay-As-You-Go Key | 必须把 `auto_retry_start` 透传到 UI，防止用户以为卡死；硬配额报错直接引导换模型 |
| **3. 报错后快速切换与再触发** | Cline / Roo Code、Claude Code | 在失败提示处提供 Profile/模型切换入口，用户切换不同供应商/模型后一键沿用原上下文继续 | 在 `AgentCard` 的限流/额度红框内增加“切换模型 → 使用新模型重试”闭环 |
| **4. 自动回退链（Fallback Chain）** | Claude Code (`fallbackModel`)、OpenCode (`fallback_models` + cooldown)、Cursor Auto Pool | 当主模型连续 429/529/配额耗尽时，按用户预设优先级自动切换到备选模型并落盘切换记录 | 适合作为 Phase 3 可选增强（默认关闭、用户显式开启），避免静默切换造成费用意外 |

**跨模型切换的客观代价（全行业共有约束，需对用户透明）**：
- 跨模型或跨供应商切换后，上游 **Prompt Cache 100% 失效**；
- 原模型产出的 `thinking` / 加密 `reasoning` 签名块无法跨模型复用，会被安全丢弃；
- 新模型首轮续跑需要重新预热全部前缀，延迟与输入 token 成本会有所上升，且偶尔会重读 1~2 个关键文件确认现状。

---

## 三、现有 Bug 根因诊断：网络限流失败后会话与按钮卡在“进行中”

通过核查 `@earendil-works/pi-coding-agent` v1.6.0（`dist/core/agent-session.js`、`settings-defaults.js`）、`@earendil-works/pi-ai`（`dist/utils/retry.js`）、`src/main/services/AgentSessionService.ts` 与 `src/renderer/src/store/agentSessionStore.ts`，确认现网“限流失败后按钮不变、session 仍显示进行中”由 **四条因果链** 共同导致：

### 3.1 根因 1（永久卡死主因）：`agent_settled` 漏收尾 `isRunning` 且落在前台过滤之后

1. **触发重试时渲染层保留运行态**：在 `agent-session.js`（`_handleAgentEvent`）中，某轮出现可重试错误（如 429）时，内核发出 `agent_end`，同时通过 `_willRetryAfterAgentEnd()` 附带 `willRetry: true`。渲染层 `agentSessionStore.ts`（L1670-1674）看到 `event.willRetry` 为真时**直接 `return`**，保持 `runningSessionIds`、`isRunning: true` 与 `sessions[].isRunning: true`。
2. **异常路径不会补发第二个 `agent_end`**：若后续 `_prepareRetry()`（含 `_omitRecoveryAttempt()` 等操作）或 `this.agent.continue()` 在重试期间抛出异常或中止，`_startRun()` 会直接跳过循环进入 `finally` 块并发出 `agent_settled`。
3. **渲染层对 `agent_settled` 处理存在双重缺陷**：
   - `agentSessionStore.ts` 中 `case 'agent_settled'`（L2082-2092）位于 `if (sessionId !== currentSessionId) return`（L1786）**之后**——一旦用户在重试期间切去别的会话，该后台会话的 `agent_settled` 会被直接丢弃，`runningSessionIds` 永远残留该 `sessionId`；
   - 即使会话停留在前台，`case 'agent_settled'` 目前**只清理了 `queuedSteering` 和 `queuedFollowUp`**，完全没有清理 `runningSessionIds`、`isRunning` 和 `sessions[].isRunning`！

### 3.2 根因 2（长达数十秒的“假卡死”体感）：缺少 `auto_retry_start` 感知

- `pi-coding-agent` 在 `settings-defaults.js` 默认启用双层重试：内层 provider 重试（`provider.maxRetryDelayMs: 60000`）+ 外层 `AgentSession` 重试（`enabled: true`, `maxRetries: 3`, `baseDelayMs: 2000`, `maxAgentDelayMs: 60000`）。
- 首次 429 发生时，`message_end` 就已经带着 `stopReason: 'error'` 到达渲染层，`agentSessionStore.ts`（L2038-2042）立即把最后一条消息渲染成**红色错误横幅**；而随后内核发出的 `auto_retry_start` 事件在 `agentSessionStore.ts` 中**完全未被监听**。
- 结果是：界面一边显示红色错误提示，一边在长达 14 秒~60+ 秒的指数退避睡眠期间维持“停止按钮 + 进行中”，用户看到的表象就是“已经报错失败了，但状态还卡在运行中”。

### 3.3 根因 3（主渲染口径分裂）：主进程 `active.isRunning` 在重试期间被过早清零

- `AgentSessionService.ts`（L3202-3203）在收到 `agent_end` 时未判断 `willRetry`，直接置 `active.isRunning = false`。
- 这导致主进程快照（`listSessions` / `getSessionMessages` 的 `isRunning`）与渲染层 `runningSessionIds` 口径分裂；且在 `sleep(delayMs)` 退避期间，`isSessionBusyEntry()`（L3425-3439）若恰好未命中其他忙碌条件，存在非 pinned 会话被 `evictIdleSessions` 误淘汰的风险。

### 3.4 根因 4（限流错误模式分类边界）

- `pi-ai/dist/utils/retry.js`（L4-123）已内置两级正则分类：
  - `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`：覆盖 `insufficient_quota`、`quota exceeded`、`billing`、`Monthly usage limit reached`、`available balance`、`GoUsageLimitError`、`FreeUsageLimitError`、`subscription_sharing_usage_limit_exceeded`、智谱 `"code": 1308` 等硬配额耗尽错误（不重试，直接终结）；
  - `RETRYABLE_PROVIDER_ERROR_PATTERN`：覆盖 `429`、`rate limit`、`too many requests`、`overloaded`、`500/502/503/504/520/524`、网络断连与流截断等瞬态错误。
- 但部分国内/第三方聚合网关或自定义中转的限流/余额不足返回体（如中文“余额不足”“配额已用完”“并发超限”）若未命中 `NON_RETRYABLE`，会先触发 3 次退避重试。因此 UI 清晰展示重试进度与允许用户中途切换/中断尤为关键。

### 3.5 修复方案（Phase 1 · P0 前置必做）

1. **主进程 `AgentSessionService.ts`**：
   - `agent_end` 仅当 `!(event as { willRetry?: boolean }).willRetry` 时才将 `active.isRunning` 置为 `false`；
   - `agent_settled` 作为不可绕过的最终收尾边界：无条件置 `active.isRunning = false`、清理残留写锁；
   - `isSessionBusyEntry()` 增加 `entry.session.isRetrying` 检查，禁止淘汰正在退避重试的会话。
2. **渲染层 `agentSessionStore.ts`**：
   - 新增每个会话的重试状态 `retryingBySession: Record<string, { attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string; startedAt: number } | undefined>`；
   - 将 `case 'agent_settled'` **上移至跨会话全局 switch 块**（L1786 `sessionId !== currentSessionId` 过滤之前），统一执行终局收尾：
     - 从 `runningSessionIds` 移除 `sessionId`；
     - 复位当前视图 `isRunning` 与 `sessions[].isRunning`；
     - 清除 `retryingBySession[sessionId]`、`queuedSteering[sessionId]`、`queuedFollowUp[sessionId]`、`workspaceLeases[sessionId]`；
     - 兜底将仍停留在 `status === 'running'` 的尾部 assistant 消息收敛（有错误转 `error`，否则转 `complete`）。
   - 监听 `auto_retry_start`：写入 `retryingBySession[sessionId]`，并在重试开启时（当前处于等待新请求阶段）将先前错误消息上的临时红框降级/替换为重试中状态或同步保留提示；
   - 监听 `auto_retry_end`：清除 `retryingBySession[sessionId]`；当 `event.success === false` 时兜底清理 `runningSessionIds`、`isRunning` 与 `sessions[].isRunning`（覆盖后台会话）。
   - 在 `agent_start` / `message_start`（新 assistant 尝试开始）时清除该会话的 `retryingBySession[sessionId]`，避免新尝试已发出仍显示旧倒计时。
3. **UI 重试态提示（`AgentCard.tsx` / `AgentComposer.tsx`）**：
   - 当 `retryingBySession[currentSessionId]` 存在时，在末尾消息底部展示克制的重试提示条：`正在自动重试（第 ${attempt}/${maxAttempts} 次，约 ${Math.ceil(delayMs / 1000)}s 后重发）`（可附带原始限流摘要）；
   - 一旦 `auto_retry_end(success: false)` 或 `agent_settled` 到达，重试条消失、错误红框稳定呈现、右下角按钮**立即从停止图标切换回普通发送状态**。

---

## 四、断点重连 / 手动暂停续跑方案（Phase 2 · P1）

### 4.1 MultiDeck `pi` 内核能力核查与技术选型

核查本仓库 `pi-coding-agent` v1.6.0 与 `pi-agent-core` 源码，确认以下 3 条关键事实：

1. **工具中断安全性已由内核保证**：在 `agent-loop.js`（L435-L487）中，一旦 `signal.aborted` 触发，并行/串行工具管线会立即为所有未执行的 `toolCall` 生成合成 `toolResult ("Operation aborted", isError: true)` 并写入 session，不会产生破坏下游 API 契约的孤儿 `toolCall`。
2. **历史投影过滤与跨模型兼容已由内核保证**：`pi-ai` 的 `transform-messages.js`（L177-L180）在每次向 LLM 发请求前，会自动跳过所有 `stopReason === 'aborted' | 'error'` 的不完整 assistant 消息；切换模型时还会自动剥离不匹配的 `thinkingSignature`、归一化跨厂商 `toolCallId` 并降级非视觉模型图片。
3. **两条续跑技术路线对比**：

| 路线 | 实现方式 | 缺陷 / 优势 | 结论 |
| --- | --- | --- | --- |
| **路线 A（不推荐）**：`appendContextEdit` 剔除末尾 aborted + 调底层 `agent.continue()` | 强行满足 `agent.continue()` 末尾不能是 `assistant` 的前置断言 | ① 绕过 `AgentSession._startRun()` / `_prepareRun()`，导致 `before_agent_start`（工作台文件感知、systemPromptTrim、记忆注入）、自动压缩、auto-retry、`agent_settled` **全链失效**；② 无法注入打捞出的半截流式输出 `partialText` | ❌ 淘汰 |
| **路线 B（推荐）**：公开接口 `session.sendCustomMessage({ customType: 'multideck:continue_interrupted', display: false, content }, { triggerTurn: true })` | 构造内部 `role: 'custom'` 续跑指令并触发完整 run | ① 零内核侵入，走完整 `_startRun()` / `_prepareRun()` 生命周期（仓库 Subagent 父通知已在用此接口）；② `messages.js` 自动将其转为合法 `user` 消息发给模型；③ `piMessageConvert.ts`（L127）和 `agentSessionStore.ts` 天然过滤 `role === 'custom'`，**界面零多余气泡** | ✅ **选定** |

### 4.2 断点快照与三类场景化续跑 Prompt

在 `ActiveSessionEntry` 中新增可选字段：

```ts
interruptCheckpoint?: {
  phase: 'llm' | 'tools' | 'settling'
  partialText: string
  modelId: string
  providerId: string
  abortedAt: number
}
```

- **快照捕获时机**：在 `AgentSessionService.abort(sessionId)` 中，**必须在 `await active.session.abort()` 之前同步捕获** `active.agentPhase`、`active.latestPartialText`、`active.modelId`、`active.providerId`。原因：`abort()` 会触发 `agent_end`/`agent_settled`，后者会立即把 `active.latestPartialText` 清空且重置 `agentPhase = 'settling'`。
- **快照清除时机**：用户主动发送新 `prompt()`、执行 `rewindToUserMessage()`、或成功启动一次 `continueSession()` 后清空 `interruptCheckpoint`。

根据断点的真实上下文，后端分三种场景构造隐藏 `custom` 续跑内容（模型可见，UI 不渲染）：

| 场景 | 触发条件 | 隐藏续跑指令内容 |
| --- | --- | --- |
| **A. LLM 流式生成期暂停** | `checkpoint.phase === 'llm'` 且 `partialText.trim()` 非空 | 使用 `<interrupted_partial_response>` 包裹截取至 `INTERRUPT_SALVAGE_CAP`（4000 字符）的半截文本（因为 `pi` 在 abort 异常路径不会把未完成流写入 `agent.state.messages`），指示模型：“用户在你输出过程中暂停了任务，以上是暂停前已产出的内容。请直接从断点衔接完成剩余回答或工具调用，不要从头重复。” |
| **B. 工具执行 / 审批期暂停** | `checkpoint.phase === 'tools'`（或无流式文本，且历史末尾含中止工具） | 指示模型：“上一轮在工具执行或等待确认阶段被用户暂停，部分工具结果可能标记为 `Operation aborted`。请根据上下文中已完成的工具结果与当前工作区实际状态，从断点继续完成任务，不要重复已完成且生效的操作。” |
| **C. 重载 / 重启后恢复（无内存快照）** | `checkpoint` 不存在，但会话分支末尾 assistant 为 `stopReason === 'aborted'`（或跨模型重试触发） | 通用续跑指引：“上一轮任务被中止（或未能完成）。请结合完整对话历史与当前工作区状态，接着完成尚未完成的任务。” |

> **切模型附加说明**：若 `checkpoint && (checkpoint.modelId !== active.modelId || checkpoint.providerId !== active.providerId)`，在隐藏指令末尾附带一句轻量元提示，告知模型本次从此前模型切换接力继续，直接基于已有结果推进即可。

> **关于跨重启是否持久化 `partialText` 的取舍**：默认方案（Phase 2）仅在内存维护 `interruptCheckpoint`，重启或被空闲淘汰后走场景 C 通用续跑，避免向 JSONL 额外写条目；若未来强需跨重启也保留半截流式文本，可在 Phase 3 于 `abort()` 时按需追加一条轻量 `appendCustomEntry('multideck:interrupt_checkpoint', ...)`。

### 4.3 交互与 UI 状态机（严守“仅手动暂停显示播放按钮”）

#### 1. `canResume` 权威派生条件（`AgentComposer.tsx`）

仅由渲染层消息列表推导，不依赖易失的主进程内存标志（保证切换会话/重载窗口后依然一致）：

```ts
const lastMsg = messages[messages.length - 1]
const hasComposerDraft =
  Boolean(composerInput.trim()) || attachments.length > 0 || imageAttachments.length > 0
const canResumeInterrupted =
  isWorkspaceReady &&
  !isRunning &&
  !isCompacting &&
  !hasActiveApprovals &&
  lastMsg?.role === 'assistant' &&
  lastMsg.status === 'aborted'
```

*(注：`hasActiveApprovals` 确保无未决审批阻塞；`!hasComposerDraft` 决定是否显示播放图标。)*

#### 2. 右下角主动作按钮全状态表

| 会话运行态 | 末条消息状态 | 输入框是否有内容/附件 | 主按钮图标 & 样式 | 点击行为 |
| --- | --- | --- | --- | --- |
| `isRunning === true` | 任意 | 空 | `stop`（蓝色可点） | 调用 `abort()` 暂停并拍快照 |
| `isRunning === true` | 任意 | 有内容 | `arrow_upward`（蓝色可点） | 发送并 steer 介入当前任务 |
| `isRunning === false` | `aborted`（手动暂停） | 空 | **`play_arrow`**（蓝色可点） | **调用 `continueTask()` 断点续跑**；Tooltip：`继续未完成的任务`（切换过模型可提示新模型名） |
| `isRunning === false` | `aborted`（手动暂停） | 有内容 | `arrow_upward`（蓝色可点） | 按用户输入发送新指令（取代盲续跑） |
| `isRunning === false` | `error`（网络/限流/配额失败） | 空 | `arrow_upward`（**置灰禁用**） | **绝不显示播放按钮** |
| `isRunning === false` | `complete` / 无消息 | 空 | `arrow_upward`（置灰禁用） | 无动作 |
| `isRunning === false` | 任意（非运行态） | 有内容 | `arrow_upward`（蓝色可点） | 发送新消息 |

#### 3. `AgentCard.tsx` 暂停状态提示条

目前 `AgentCard.tsx` 仅渲染 `finalMsg.error` 红框，对 `status === 'aborted'` 没有任何视觉反馈。建议当该回合是整个时间线的最后一轮（`isTurnFinal`）、`!isGroupRunning`、`!sessionIsRunning` 且 `finalMsg.status === 'aborted'` 时，在消息内容区底部渲染一条克制的提示条：

- 左侧：`pause` 图标 + `已暂停`（若暂停后用户切过模型，可补充 `· 将使用 <模型名> 继续`）；
- 右侧：轻量 `继续` 按钮（`play_arrow` 小图标），点击行为与 Composer 播放按钮完全一致。

### 4.4 必须遵守的 4 个仓库级工程不变量

1. **快照必须在 `abort()` 前捕获**：已在 4.2 节明确，防止 `agent_end` 清空 `latestPartialText`。
2. **`ChangedFilesCard` 同 `turnIndex` 合并保护（关键防回归）**：
   - `AgentSessionService.ts` 的 `persistFileChanges()`（L2503）每次写盘前会执行 `rm(dir, { recursive: true, force: true })` 清理旧 `file-changes` 目录，假设每次新 run 对应一个新的 `turnIndex`。
   - 由于 `sendCustomMessage` 不会新增 `role: 'user'` 条目，续跑前后的 `getLiveUserTurnCount(active)` **完全相同**！如果用户在第 N 轮改了文件 A 后点暂停（文件 A 已以 `turnIndex = N` 落盘），接着点播放续跑并改了文件 B，新 run 结束时若直接覆写目录，**文件 A 的改动记录与 `.before` 撤销基线将被彻底抹除**。
   - **解法**：在 `continueSession()` 发起续跑前为 `active` 标记 `continuationTurnIndex = this.getLiveUserTurnCount(active)`（或在 `finalizeAndPersistFileChanges()` 落盘时通过 `withFileOpsLock` 读取磁盘现有 `index.json`）；若现有记录存在且 `existing.turnIndex === targetTurnIndex`，则执行**同轮安全合并**：
     - 同一路径保留**更早的 `baseline` 快照与 `.before` blob**（确保一键撤销能回到首次暂停前的原始文件状态）；
     - `target` 快照与 `.after` blob 更新为最新终态，重新计算 `added/deleted` 行数；
     - 已存在的 `fileStatus[path]` 若此前是 `'undone'` 而本次续跑再次修改了它，重置为 `'applied'`；未再修改的同轮已有文件保留其 `files` 条目、blobs 与状态。
3. **串行链、入站计数与压缩互斥**：
   - `continueSession(sessionId, editorContext?)` 必须与 `prompt()` 共用同一条 `active.interruptChain` promise 链，防止连续双击播放或与 `prompt()`/`abort()` 竞态；
   - 必须维护 `active.promptIngress` 计数并在 `isCompacting` 时等待或入 `pendingCompactionPrompts`（注意 `pendingCompactionPrompts` 需支持 `kind: 'prompt' | 'continue'` 区分，避免压缩完误发成可见用户气泡）；
   - `sendCustomMessage(...).catch()` 必须像 `dispatchPrompt()`（L3898-3913）一样捕获同步异常（如新切换的模型无 API key）并向前端转发合成的 `agent_end`（带 `error` 字段），避免前端卡在无限 `running` 占位态。
4. **双 AI 侧栏实例隔离**：
   - `continueTask()` 在 `agentSessionStore` 内仅操作当前 `currentSessionId` 并通过主进程统一事件总线广播，不引入全局单例状态，天然兼容主/副两个 `WorkbenchAiSidebar` 实例。

---

## 五、中途切模型机制设计（额度不足 / 限流 / 慢模型）

结合第 2 节主流 Agent 实践，对“切模型”按用户所处的 4 个实际阶段分别做闭环设计：

### 5.1 场景 1：运行中（工具循环期）直接切模型 — Next-Turn Hot-Swap + 明确提示

- **现状核实**：`agent-session.js`（L598-L624）的 `_installAgentNextTurnRefresh` 在每次工具批结束准备下一轮 LLM 请求时，会自动读取最新的 `this.agent.state.model`。因此运行中通过 `AgentModelPicker` 调用 `setModel` 后，**下一轮工具推理已自动使用新模型**。
- **缺口补齐**：当前切换后没有任何提示，用户不知道“已立即生效 / 下一步生效 / 无效”。
  - **改造**：在 `AgentSessionService.setModel()` 中，若当前 `active.isRunning && !active.session.isRetrying`，返回 `{ appliedTiming: 'next_turn' }`（或由前端依据 `isRunning` 判定），UI 在模型选择器旁/顶部给出轻提示：`已切换至 <新模型>，将在下一步生效（点击暂停后播放可立即重跑当前步）`。

### 5.2 场景 2：运行中（思考慢/卡住）想立刻换模型 — 暂停 → 切模型 → 播放续跑

- 用户点击停止（`abort()`）→ 在 `AgentModelPicker` 选新模型 → 点击右下角蓝色 `play_arrow` 播放按钮。
- `setModel()` 已预先完成鉴权检查（`checkAuth`）、写入会话偏好（`providerId`/`modelId`）并记录 `appendModelChange`；随后 `continueSession()` 自动携带断点打捞文本用新模型无缝接管。

### 5.3 场景 3：自动重试退避期间（429 等待 2s~60s）切模型 — 立即中断旧模型退避并切换重试

- **痛点**：主模型 429 后正在 `sleep(delayMs)` 退避等待，用户此时在面板切换了有额度的模型，如果仍傻等旧模型的 timer（最长 60s）且下一轮还可能因为退避参数/旧请求上下文不清晰受阻，体验极差。
- **方案**：在 `AgentSessionService.setModel()` 中检测 `if (active && active.session.isRetrying)`：
  - 先完成新模型校验与 `active.session.setModel(modelObj)`；
  - 调用 `active.session.abortRetry()` + `await active.session.abort()` 结束旧模型的退避等待与本轮残余 run；
  - 随即通过 `continueSession(sessionId)`（或提供开关/按钮确认，推荐切换后直接续跑或由 UI 提供一键触发——由于用户正在运行中主动切模型，目的是立刻摆脱限流，直接中断旧退避并用新模型续跑最符合直觉；需在 UI 明确提示“已切换至 `<新模型>` 并立即重连”）。

### 5.4 场景 4：额度耗尽 / 限流彻底失败（`status === 'error'`）后的“换模型续接”引导

- **严守产品约束**：`status === 'error'` 时，Composer 右下角主按钮**保持置灰普通发送图标，绝不显示播放按钮**。
- **参照 Cline / Claude Code 的错误卡内闭环设计**：
  1. 在前端新增轻量工具函数 `isQuotaOrRateLimitError(errorText?: string): boolean`（匹配 `429`、`rate limit`、`too many requests`、`quota`、`insufficient_quota`、`billing`、`limit reached`、`available balance`、`overloaded`、`1308`、`余额`、`额度`、`配额`、`限流` 等常见中英文报错）。
  2. 在 `AgentCard.tsx`（L594-L598 红色错误横幅下方），当该条 `error` 消息为**会话最后一条消息**、当前 `!sessionIsRunning` 时，记录/比对“报错时的模型”与“当前活跃模型（`activeProvider:activeModel`）”：
     - **情况 A（尚未更换模型）**：在错误框底部展示引导条与按钮：
       `提示：当前模型可能额度不足或触发限流` + **[切换模型]** 按钮（点击直接触发打开 `AgentComposer` 的 `AgentModelPicker`，或通过轻量 store/事件信号拉起选择器，同时可附带“打开供应商设置”辅助入口）。
     - **情况 B（用户已切换到另一模型）**：在错误框底部展示确认行动按钮：
       **[使用 `<新模型显示名>` 继续任务]**（点击复用同一条 `agent:continue` 通道，在无新用户气泡的前提下用新模型接续上文继续完成任务）。
  - **为什么这样设计更合理**：既严格保持了“播放按钮只在手动暂停时出现”的简洁心智，又让“额度用完换个模型接着干”的流程从“手动输入继续”缩减成“选模型 → 点一下”。

### 5.5 场景 5（Phase 3 可选演进，本次不默认启用）：自动 Fallback 回退链

- 参考 Claude Code (`fallbackModel`) 与 OpenCode (`fallback_models`)，后续可在设置页提供 **“限流/配额耗尽自动切换备选模型”**（默认关闭，用户显式配置有序备选列表 `Array<{ providerId, modelId }>` 并开启）。
- 触发边界：仅当主模型遇到 `NON_RETRYABLE` 配额耗尽或耗尽全部 `auto_retry` 次数后触发；切换前发送一条对用户可见的非阻塞通知/状态条，防止用户对计费变化不知情。

---

## 六、架构修改清单与分阶段实施计划

### 6.1 跨层文件修改清单

遵循 `src/main` → `src/preload` → `src/renderer` 严格分层与 IPC 同步规范：

| 层级 | 文件路径 | 核心改动 |
| --- | --- | --- |
| **共享类型** | `src/shared/types/agentRuntime.ts`（或扩展事件定义） | 视需要补充 `AgentContinuePayload` / 重试事件类型声明 |
| **Main 服务** | `src/main/services/AgentSessionService.ts` | ① `agent_end(willRetry)` / `agent_settled` / `isSessionBusyEntry(isRetrying)` 状态收敛；<br>② `ActiveSessionEntry.interruptCheckpoint` 在 `abort()` 前捕获；<br>③ 新增 `continueSession()`（走 `interruptChain` + `promptIngress` + 压缩守卫 + 三场景隐藏 `sendCustomMessage` + `.catch()` 合成 `agent_end`）；<br>④ `finalizeAndPersistFileChanges()` 同 `turnIndex` 合并保护；<br>⑤ `setModel()` 返回生效时机并处理 `isRetrying` 退避期切换 |
| **IPC 域层** | `src/main/ipc/agent.ts` | 注册 `agent:continue` handler（调用 `agentSessionService.continueSession`），并返回 `{ success, error? }`；同步 `agent:set-model` 可选返回 `{ appliedTiming, resumedFromRetry }` |
| **Preload 桥接** | `src/preload/index.ts`<br>`src/preload/index.d.ts` | 暴露 `agentContinue(sessionId, editorContext?)`；类型自动派生到 `src/renderer/src/env.d.ts` |
| **Renderer 类型** | `src/renderer/src/types/agent.ts` | 补充 `AgentRetryState`（`attempt`/`maxAttempts`/`delayMs`/`errorMessage`）与消息元数据（如报错时模型标识，用于判定错误后是否已换模型） |
| **Renderer Store** | `src/renderer/src/store/agentSessionStore.ts` | ① `agent_settled` 上移至跨会话全局分支，强制清 `runningSessionIds`/`isRunning`/`retryingBySession`；<br>② 处理 `auto_retry_start` / `auto_retry_end`；<br>③ 新增 `continueTask()` action；<br>④ 新增打开模型选择器的轻量触发信号（供错误卡“切换模型”按钮唤起） |
| **Renderer UI** | `src/renderer/src/components/workbench/agent/AgentComposer.tsx`<br>`src/renderer/src/components/workbench/AgentCard.tsx` | ① `AgentComposer`：`canResumeInterrupted` 渲染蓝色 `play_arrow` 播放按钮（仅限手动暂停 `aborted`），运行中切模型提示，响应唤起 `AgentModelPicker`；<br>② `AgentCard`：自动重试倒计时提示条、手动暂停 `已暂停 + 继续` 提示条、限流/额度错误卡内“切换模型 / 使用新模型重试”操作区 |

### 6.2 分阶段实施计划

#### Phase 1：修复限流/失败状态卡死（P0，独立可先验收）
1. 修改 `AgentSessionService.ts` 的 `agent_end` / `agent_settled` / `isSessionBusyEntry` 运行态判定。
2. 修改 `agentSessionStore.ts`，将 `agent_settled` 移至全局分发并清理 `runningSessionIds`、`isRunning`、`retryingBySession`，接入 `auto_retry_start` / `auto_retry_end`。
3. 在 `AgentCard.tsx` 渲染重试中倒计时条；验证 429 退避、退避中途被取消、以及重试耗尽后按钮 100% 恢复可发送态。

#### Phase 2：手动暂停播放续跑 + 中途切模型闭环（P1）
1. 主进程 `AgentSessionService.ts` 实现 `interruptCheckpoint`、`continueSession()` 与同 `turnIndex` 文件变更合并保护，补齐 `setModel()` 退避期切换逻辑。
2. 打通 `agent:continue` IPC 与 Preload 契约。
3. 实现 `agentSessionStore.continueTask()`、`AgentComposer.tsx` 播放按钮（严格仅在 `aborted` 时出现）以及 `AgentCard.tsx` 暂停条与限流/额度错误卡换模型重试闭环。

#### Phase 3：可选增强（P2，按需评审后决定）
1. 跨重启 `partialText` 持久化（`appendCustomEntry`）。
2. 用户自配置并显式启用的备选模型 Fallback Chain。

---

## 七、验证与验收计划

### 7.1 静态检查与构建门禁
- `pnpm run lint`
- `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false`
- `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`
- `pnpm run build`

### 7.2 桌面端真实环境端到端验收矩阵（`pnpm run dev` / CDP）

| 用例编号 | 场景 | 预期结果 |
| --- | --- | --- |
| **T1** | LLM 流式生成文本到一半，点击停止暂停，随后直接点右下角 `play_arrow` | 界面不出现“继续”用户气泡；模型无缝衔接前文半截内容继续输出，不从头重复 |
| **T2** | 暂停后通过 `AgentModelPicker` 切换到另一个供应商/模型，再点 `play_arrow` | 新模型成功接管续跑，上下文不丢失、无 `thinkingSignature`/工具 ID 报错；Prompt Cache 预期失效属正常 |
| **T3** | 第 N 轮先修改文件 A，再在工具执行期点暂停，点播放续跑后修改文件 B | `ChangedFilesCard` 仍同时包含文件 A 与文件 B；点击撤销可将文件 A 恢复到首次暂停前基线 |
| **T4** | 触发 429 瞬态限流（自动重试退避中） | 界面清晰展示“自动重试中 (1/3)…”；退避期间切换去后台会话再切回，最终失败后按钮必定恢复正常，不再卡在停止态 |
| **T5** | 触发硬额度耗尽报错（`insufficient_quota` / `quota exceeded`） | Composer 右下角**绝不显示播放按钮**；错误卡内提示“切换模型”，换模型后卡内出现“使用新模型重试本轮”，点击可正常续跑 |
| **T6** | 暂停后切去其他会话再切回（触发淘汰或重启应用恢复历史） | 右下角仍能识别末条 `aborted` 并显示播放按钮，点击走场景 C 成功续跑 |
| **T7** | 主/副双 AI 侧栏同时打开不同会话，一侧暂停/重试失败 | 两侧状态、播放按钮、`retryingBySession` 完全隔离互不串扰 |
