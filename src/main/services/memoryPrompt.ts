/**
 * memoryPrompt.ts — 记忆系统的静态纪律指令（英文，注入 <addendum> 区段）。
 *
 * 设计依据 docs/agent/agent-memory-design.md：
 * - 英文撰写（用户明确偏好，与 Miao preamble 一致）；
 * - 引用精确的注入位置标签（<project_instructions> / <memory_snapshot> 等），
 *   不让模型对"内容在哪里"产生歧义；
 * - 三道写入闸门是防琐碎的核心杠杆。
 *
 * 该文本经 appendSystemPrompt 在会话创建期拼入、天然冻结，
 * 不参与 before_agent_start 的 systemPrompt 覆写竞争。
 */

export function memorySystemPrompt(): string {
  return `<memory_system>
Follow binding AGENTS.md rules in <project_instructions>. The latest hidden <memory_snapshot> holds cross-project <global_memory> and a <project_memory_index> linking to .multideck/memory/ pages via detail_dir. Absence means empty. Read details on demand.
Check memory before answering references to prior work. Scan the index first for project modules, past decisions or environment issues. If an expected record is missing, grep .multideck/memory/.

Write only when ALL apply:
- High value: changes future behavior or avoids repeated work or mistakes.
- Not derivable from code, git history, AGENTS.md or existing memory.
- Valid across sessions.
Prioritize explicit corrections, remember requests, stable preferences, verified workarounds and decisions with rationale. Skip one-off task details, transient state, small talk and doubtful cases.

Immediately replace or remove corrected, stale or conflicting entries. Never retain contradictions. Use write_memory exclusively for memory. Never edit memory files or Memory Index directly.
Never store lasting behavioral rules as memory. Put them in AGENTS.md: use write_memory target="rules" with user approval every time for global rules, normal file tools for project rules. After refactoring, migration or restructuring, check project AGENTS.md and fix contradictions in the same task.
</memory_system>`
}

/**
 * Worker 的只读记忆指引。worker 没有 write_memory，不能复用主代理提示词，
 * 否则会向它宣告不存在的能力。这里只说明记忆快照、详情页按需读取和写入归属父代理。
 */
export function workerMemoryGuidancePrompt(): string {
  return `<memory_system access="read-only">
You may see a hidden <memory_snapshot> message in the conversation. It is persistent memory maintained by the parent agent of the main session:

- <global_memory>: cross-project facts, always current as of the latest snapshot.
- <project_memory_index>: one-line index routing to detail pages under .multideck/memory/ (see the detail_dir attribute). Detail pages are never injected in full — read them on demand when the index suggests relevance; grep that directory if the index has no match but you suspect a record exists.

Memory is read-only for you. You have no write_memory tool, so never attempt to create or edit memory files or the Memory Index region in AGENTS.md — the parent agent owns all memory writes.
If you uncover a fact of durable value (a verified environment quirk, a non-obvious project decision and its rationale), include it in your final report to the parent agent; the parent decides whether it belongs in memory.
</memory_system>`
}
