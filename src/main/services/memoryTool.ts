/**
 * memoryTool.ts — write_memory 自定义工具：记忆系统的唯一写入口。
 *
 * 设计依据 docs/agent/agent-memory-design.md 3.2。相对纯 write/edit 的硬保证：
 * - 权限分档：global/project 在 auto 模式免审批；rules（全局 AGENTS.md）始终
 *   弹用户批准（permissionPolicy 特判，无 path 参数故白名单无法绕过）。
 * - 容量硬约束：MEMORY.md / 索引区写入前校验 100 行上限，超限拒绝并返回行数。
 * - 索引原子同步：project upsert 同事务写详情页+索引行；修改严格限定在索引
 *   标记区内（spliceIndexRegion 结构上无法触碰标记外内容）。
 * - 秘密过滤：命中常见密钥格式拒绝写入。
 * - 并发互斥：进程内按文件路径互斥锁 + 临时文件 rename 原子落盘。
 */

import type { AgentToolResult } from '@earendil-works/pi-coding-agent'
import { join } from 'path'
import { stat } from 'fs/promises'
import { existsSync } from 'fs'
import {
  MemoryError,
  MEMORY_LINE_CAP,
  globalMemoryOps,
  memoryDirPathOf,
  projectMemoryOps,
  rejectBareRuleHeadings,
  rejectIfSecret,
  requireSlug,
  rulesOps
} from './memoryStore'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

type MemoryTarget = 'global' | 'project' | 'rules'
type MemoryAction = 'upsert' | 'remove' | 'rewrite' | 'rebuild-index'

interface WriteMemoryParams {
  target: MemoryTarget
  action: MemoryAction
  key?: string
  title?: string
  content?: string
}

function errorResult(message: string, details?: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: `write_memory 失败: ${message}` }],
    details: { error: message, ...(details ?? {}) },
    isError: true
  }
}

function okResult(text: string, details: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text }],
    details
  }
}

async function cwdIsValidWorkspace(cwd: string): Promise<boolean> {
  try {
    return (await stat(cwd)).isDirectory()
  } catch {
    return false
  }
}

export async function createMemoryTool(cwd: string, agentDir: string) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox 是 pi 的传递依赖；运行时经 Node 解析，TS 侧无类型声明可用。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const memoryPath = join(agentDir, 'MEMORY.md')
  const globalAgentsPath = join(agentDir, 'AGENTS.md')

  return defineTool({
    name: 'write_memory',
    label: 'Write Memory',
    description:
      '写入/更新/删除持久记忆。target: global=全局 MEMORY.md 通用记忆（跨项目）；' +
      'project=当前项目记忆（详情页 .multideck/memory/<key>.md + AGENTS.md 索引行原子同步）；' +
      'rules=全局用户规则文件 AGENTS.md 的 ## 小节（用户每次都会收到批准请求）。' +
      'action: upsert 按 key 新增或替换；remove 按 key 删除；rewrite 整体重写' +
      '（global=MEMORY.md 全文，project=索引区，rules 不支持）；rebuild-index 仅 project，' +
      '从详情页扫描重建索引区。行数上限 ' + MEMORY_LINE_CAP + '，超限会被拒绝。',
    promptSnippet: 'persist high-value facts, corrections, and preferences across sessions',
    promptGuidelines: [
      'Write memory only when it passes all three gates from the memory_system instructions: high value, non-derivable, valid across sessions. When in doubt, do not write.',
      'Use target="project" for project-specific facts (key = detail-page slug, title = one-line index summary with trigger words), target="global" for cross-project facts.',
      'Long-term behavioral rules ("always do X") belong in AGENTS.md, not memory: use target="rules" for global rules (user approval is required every time) or edit the project AGENTS.md rules region with normal file tools.',
      'When a fact changes, upsert the same key to supersede the old entry — never keep contradicting entries side by side.',
      'If a write is rejected for exceeding the line cap, read the file, merge and condense entries, then use action="rewrite" once.'
    ],
    parameters: Type.Object({
      target: Type.Union([Type.Literal('global'), Type.Literal('project'), Type.Literal('rules')], {
        description: 'global=全局记忆 MEMORY.md；project=项目记忆（详情页+索引）；rules=全局用户规则 AGENTS.md（每次需用户批准）'
      }),
      action: Type.Union(
        [Type.Literal('upsert'), Type.Literal('remove'), Type.Literal('rewrite'), Type.Literal('rebuild-index')],
        { description: 'upsert 新增/替换；remove 删除；rewrite 整体重写；rebuild-index 重建项目索引（仅 project）' }
      ),
      key: Type.Optional(
        Type.String({ description: '条目键：1-64 位小写字母/数字/连字符。project 为详情页 slug；global 为条目键；rules 为 ## 小节标题' })
      ),
      title: Type.Optional(
        Type.String({ description: '一行索引摘要（含触发词），project upsert 必填' })
      ),
      content: Type.Optional(
        Type.String({ description: '正文；rewrite 时为目标整体新内容' })
      )
    }),
    async execute(_toolCallId: string, params: WriteMemoryParams): Promise<AgentToolResult<Record<string, unknown>>> {
      try {
        const { target, action } = params

        // ---- 参数矩阵校验 ------------------------------------------------
        if (action === 'rebuild-index' && target !== 'project') {
          return errorResult(`rebuild-index 仅适用于 target:'project'`)
        }
        if (action === 'rewrite' && target === 'rules') {
          return errorResult(`rules 不支持 rewrite（全文重写用户规则文件风险过高），请用 upsert/remove 按小节操作`)
        }
        const needsKey = action === 'upsert' || action === 'remove'
        const key = needsKey ? requireSlug(params.key, 'key') : undefined
        if (action === 'upsert' && (params.content === undefined || params.content.trim() === '')) {
          return errorResult(`upsert 必须提供非空 content`)
        }
        if (action === 'rewrite' && params.content === undefined) {
          return errorResult(`rewrite 必须提供 content（目标整体新内容）`)
        }

        // ---- 秘密过滤（对全部入参文本） ----------------------------------
        const scanned = [params.title, params.content].filter((v): v is string => typeof v === 'string')
        for (const text of scanned) {
          rejectIfSecret(text, '写入内容')
        }

        // ---- 分发 --------------------------------------------------------
        if (target === 'global') {
          const ops = globalMemoryOps(memoryPath)
          if (action === 'upsert') {
            const result = await ops.upsert(key!, params.content!)
            return okResult(`已写入全局记忆条目「${key}」（MEMORY.md 现 ${result.lines} 行）。`, {
              target, action, key, lines: result.lines
            })
          }
          if (action === 'remove') {
            const result = await ops.remove(key!)
            if (!result.found) return errorResult(`全局记忆中不存在条目「${key}」`, { target, action, key })
            return okResult(`已删除全局记忆条目「${key}」（MEMORY.md 现 ${result.lines} 行）。`, {
              target, action, key, lines: result.lines
            })
          }
          // rewrite
          const result = await ops.rewrite(params.content!)
          return okResult(`已整体重写 MEMORY.md（现 ${result.lines} 行）。`, {
            target, action, lines: result.lines
          })
        }

        if (target === 'rules') {
          if (action === 'upsert') rejectBareRuleHeadings(params.content!)
          const ops = rulesOps(globalAgentsPath)
          if (action === 'upsert') {
            const result = await ops.upsert(key!, params.content!)
            return okResult(
              `已${result.created ? '新增' : '更新'}全局规则小节「## ${key}」（${globalAgentsPath}）。`,
              { target, action, key, created: result.created }
            )
          }
          if (action === 'remove') {
            const result = await ops.remove(key!)
            if (!result.found) return errorResult(`全局规则中不存在小节「## ${key}」`, { target, action, key })
            return okResult(`已删除全局规则小节「## ${key}」。`, { target, action, key })
          }
          return errorResult(`rules 仅支持 upsert/remove`)
        }

        // target === 'project'
        if (!(await cwdIsValidWorkspace(cwd))) {
          return errorResult(
            `当前会话工作目录（${cwd}）不是有效工作区，无法写入项目记忆；跨项目事实请改用 target:'global'。`,
            { target, cwd }
          )
        }
        const ops = projectMemoryOps(cwd)
        if (action === 'upsert') {
          if (!params.title || params.title.trim() === '') {
            return errorResult(`project upsert 必须提供 title（一行索引摘要，含触发词）`)
          }
          // 首次创建记忆目录且项目在 git 管理下时，附带一次提交决策提示：
          // 项目记忆随仓库迁移，误提交秘密即泄露，这句提示是该风险条款的落地手段。
          const firstCreation = !existsSync(memoryDirPathOf(cwd))
          const result = await ops.upsert(key!, params.title, params.content!)
          const gitHint =
            firstCreation && existsSync(join(cwd, '.git'))
              ? ' 注意：该项目受 git 管理，记忆文件会随仓库迁移，请自行决定是否提交 .multideck/memory/（涉敏内容建议 gitignore）。'
              : ''
          return okResult(
            `已写入项目记忆「${key}」（详情页 .multideck/memory/${key}.md，索引区现 ${result.entries} 条）。${gitHint}`,
            { target, action, key, entries: result.entries, lines: result.lines, ...(gitHint ? { gitDetected: true } : {}) }
          )
        }
        if (action === 'remove') {
          const result = await ops.remove(key!)
          if (!result.found) return errorResult(`项目记忆索引中不存在条目「${key}」`, { target, action, key })
          return okResult(
            `已从索引删除项目记忆「${key}」（详情页文件保留，重新 upsert 同 key 可复活）。`,
            { target, action, key, entries: result.entries }
          )
        }
        if (action === 'rewrite') {
          const result = await ops.rewriteIndex(params.content!)
          return okResult(`已重写项目记忆索引区（现 ${result.entries} 条，${result.lines} 行）。`, {
            target, action, entries: result.entries, lines: result.lines
          })
        }
        // rebuild-index
        const result = await ops.rebuildIndex()
        const skippedNote = result.skipped.length > 0 ? `；跳过 ${result.skipped.length} 个无法解析摘要的文件: ${result.skipped.join(', ')}` : ''
        return okResult(`已从详情页重建项目记忆索引（${result.entries} 条）${skippedNote}。`, {
          target, action, entries: result.entries, skipped: result.skipped
        })
      } catch (error) {
        if (error instanceof MemoryError) {
          return errorResult(error.message, { code: error.code, ...(error.details ?? {}) })
        }
        const message = error instanceof Error ? error.message : String(error)
        return errorResult(`未预期错误: ${message}`)
      }
    }
  })
}
