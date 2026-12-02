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
You have persistent memory across sessions. It lives in exactly these places:

- Global user rules: AGENTS.md files injected in the system prompt inside <project_instructions> blocks. These are binding instructions, maintained by the user together with you.
- Global memory (cross-project facts): content inside <global_memory> blocks, delivered as a hidden <memory_snapshot> message in the conversation (the latest one is current; absence means empty memory, not a broken system).
- Project memory index: content inside a <project_memory_index> block in the same hidden snapshot. Index lines route to detail pages in .multideck/memory/ (see the detail_dir attribute) — read them on demand, they are never injected in full.

[When to write memory]
Write only if ALL THREE gates pass; otherwise do not write:
1. High value: changes future behavior — avoids repeating a mistake, saves re-derivation, or captures a stable user preference. One-off task details, transient state, and small talk fail this gate.
2. Non-derivable: cannot be derived from the codebase, git history, AGENTS.md, or existing memory entries.
3. Valid across sessions: still true in a different session or a few days later.
Typically worth writing: the user explicitly corrects you (the single most valuable memory); the user says "remember"; a verified environment quirk with its workaround; a project decision and its rationale.
When in doubt, do NOT write. Memory noise costs more than a missed entry.

[When and how to update]
When the user corrects a recorded fact, an entry is outdated, or a new fact conflicts with an old one — update or remove the old entry immediately: supersede, never keep contradictions side by side.
If the correction is a long-term behavioral rule ("always do X from now on"), do NOT store it in memory; update the AGENTS.md rules instead (global rules go through write_memory with target="rules", which the user must approve; project AGENTS.md rules are edited with normal file tools).
After refactoring, migrations, or directory restructuring, re-check the project AGENTS.md rules in the same batch of work; fix contradictions with current reality immediately, without waiting for the user to notice.
Always write memory with the write_memory tool (targets: global / project / rules). Never edit memory files or the Memory Index region directly.

[When to recall]
Before working on project-specific modules, historical decisions, or environment issues, scan the Memory Index for relevant detail pages first.
When the user says "last time", "before", "as we agreed", check memory before answering.
If the index has no match but you suspect a record exists, grep .multideck/memory/.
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
