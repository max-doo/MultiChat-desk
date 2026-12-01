/**
 * WorkerUiPlayground —— Worker UI 三件套的 mock 视觉验收场（仅开发用，不进生产挂载）。
 *
 * 用法（dev 环境手动验收）：
 *   在浏览器控制台执行 `window.__workerUiPlayground()` 可将本组件挂载到 document.body
 *   的全屏覆盖层（main.tsx 侧有一行 dev-only 注册）；或临时在任意面板中渲染
 *   <WorkerUiPlayground />。覆盖状态组合：运行中/完成/出错/排队/turn 上限/提问挂起/
 *   归档/多后台 Worker，用于逐项核对 DESIGN.md 视觉与交互行为。
 */
import { useMemo, useState } from 'react'
import type { AgentApprovalRequest, AgentMessage } from '../../../../types/agent'
import type { WorkerRecord, WorkerType } from '../../../../../../shared/types/subagent'
import { AgentSessionStoreProvider } from '../../../../store/agentSessionStore'
import { WorkerCard } from '../WorkerCard'
import { WorkerFleetIndicator } from '../WorkerFleetIndicator'
import { WorkerTranscriptDrawer } from '../WorkerTranscriptDrawer'

function makeWorker(overrides: Partial<WorkerRecord> & { id: string; type: WorkerType; description: string }): WorkerRecord {
  return {
    parentSessionId: 'parent-demo',
    status: 'completed',
    isBackground: false,
    usage: { input: 8200, output: 4100, cacheWrite: 600, toolUses: 7, compactionCount: 0 },
    updates: [],
    startedAt: Date.now() - 12300,
    completedAt: Date.now(),
    consumed: false,
    sessionReleased: false,
    ...overrides
  }
}

const RESULT_SAMPLE = [
  '已完成认证模块重构，变更如下：',
  '',
  '- `auth.ts` 提取 token 刷新逻辑到独立函数 `refreshAccessToken`',
  '- 修复过期判断的时区错误（UTC 与本地时混用）',
  '- 新增 3 个边界测试用例',
  '',
  '验证：`pnpm run lint` 通过，相关测试全部通过。'
].join('\n')

const QUESTION_SAMPLE = '配置里有两个认证域（legacy 与 oauth2），这次重构应该覆盖哪一个，还是两个都改？'

function buildMockWorkers(): WorkerRecord[] {
  const now = Date.now()
  return [
    makeWorker({
      id: 'wk-running',
      type: 'worker',
      description: '重构认证模块',
      status: 'running',
      currentActivity: '正在编辑 auth.ts…',
      turnBudget: { maxTurns: 30, used: 5, phase: 'within' },
      completedAt: undefined,
      startedAt: now - 45000
    }),
    makeWorker({
      id: 'wk-done-scout',
      type: 'scout',
      description: '调查 session 存储',
      status: 'completed',
      result: RESULT_SAMPLE,
      turnBudget: { maxTurns: 15, used: 8, phase: 'within' },
      usage: { input: 12400, output: 3200, cacheWrite: 800, toolUses: 5, compactionCount: 0 },
      updates: [
        { message: '发现 session 存储同时存在 JSON 与 frontmatter 两套路径，以前者为准继续。', at: now - 9000 }
      ]
    }),
    makeWorker({
      id: 'wk-error',
      type: 'reviewer',
      description: '审查 diff-review 变更',
      status: 'error',
      error: 'Provider 返回错误：rate limit exceeded (429)',
      usage: { input: 3100, output: 200, cacheWrite: 0, toolUses: 2, compactionCount: 0 }
    }),
    makeWorker({
      id: 'wk-queued',
      type: 'general',
      description: '整理 release notes',
      status: 'queued',
      isBackground: true,
      turnBudget: { maxTurns: 30, used: 0, phase: 'within' },
      usage: { input: 0, output: 0, cacheWrite: 0, toolUses: 0, compactionCount: 0 }
    }),
    makeWorker({
      id: 'wk-budget',
      type: 'worker',
      description: '全量迁移 lint 配置',
      status: 'aborted',
      result: '（预算耗尽前的部分进展）已完成 12/40 个文件的迁移，剩余文件列表见上。',
      turnBudget: { maxTurns: 10, used: 10, phase: 'exhausted' },
      usage: { input: 40200, output: 15800, cacheWrite: 3100, toolUses: 23, compactionCount: 1 }
    }),
    makeWorker({
      id: 'wk-question',
      type: 'worker',
      description: '重构认证模块',
      status: 'completed',
      pendingQuestion: QUESTION_SAMPLE,
      turnBudget: { maxTurns: 30, used: 4, phase: 'within' },
      updates: [
        { message: 'legacy 与 oauth2 两套认证域并存，影响面评估需要业务决策。', at: now - 30000 }
      ]
    }),
    makeWorker({
      id: 'wk-oracle',
      type: 'oracle',
      description: '评估缓存方案风险',
      status: 'completed',
      result: '方案有三个未验证假设：缓存键的租户隔离、失效风暴、内存上限。建议先回答这三个问题再动手。',
      turnBudget: { maxTurns: 10, used: 3, phase: 'within' }
    })
  ]
}

function buildMockMessages(workerId: string): AgentMessage[] {
  const base = workerId
  return [
    {
      id: `${base}-u1`,
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: '调查 session 存储的实现路径，返回相关文件、入口函数与数据流要点。' }]
    },
    {
      id: `${base}-a1`,
      role: 'assistant',
      status: 'complete',
      content: [
        { type: 'reasoning', reasoning: '先用 find 定位 session 相关文件，再读入口。' },
        {
          type: 'tool-call',
          toolCallId: 't1',
          toolName: 'find',
          args: { pattern: '*session*', path: '.' },
          result: 'src/main/services/SessionManager.ts\nsrc/main/services/AgentSessionService.ts',
          durationMs: 210
        },
        {
          type: 'tool-call',
          toolCallId: 't2',
          toolName: 'read',
          args: { path: 'src/main/services/SessionManager.ts' },
          result: '（文件内容摘要）SessionManager 负责 pi 会话文件的创建/打开/追加……',
          durationMs: 130
        },
        { type: 'text', text: '已定位两条路径，继续读关键入口。' }
      ]
    },
    {
      id: `${base}-u2`,
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: '补充：重点看 fork 会话的处理方式。' }]
    },
    {
      id: `${base}-a2`,
      role: 'assistant',
      status: 'complete',
      content: [
        { type: 'text', text: RESULT_SAMPLE }
      ]
    }
  ]
}

export function WorkerUiPlayground(): JSX.Element {
  const workers = useMemo(buildMockWorkers, [])
  const [drawerWorkerId, setDrawerWorkerId] = useState<string | null>(null)
  const [log, setLog] = useState<string[]>([])

  const drawerWorker = workers.find((w) => w.id === drawerWorkerId) ?? null
  const drawerMessages = useMemo(
    () => (drawerWorkerId ? buildMockMessages(drawerWorkerId) : []),
    [drawerWorkerId]
  )
  const backgroundActive = workers.filter((w) => w.isBackground && (w.status === 'running' || w.status === 'queued'))
  const fleetWorkers = backgroundActive.length > 0
    ? backgroundActive
    : [workers[0], workers[3]].filter(Boolean) // mock：无后台活动时借用运行中/排队条目演示

  const record = (action: string): void => {
    setLog((prev) => [`${new Date().toLocaleTimeString()} ${action}`, ...prev].slice(0, 8))
  }

  const cardCallbacks = {
    onViewTranscript: (id: string) => {
      setDrawerWorkerId(id)
      record(`查看过程 ${id}`)
    },
    onSteer: (id: string) => {
      setDrawerWorkerId(id)
      record(`转向 ${id}`)
    },
    onAbort: (id: string) => record(`停止 ${id}`),
    onResume: (id: string, prompt: string) => record(`续跑 ${id}: ${prompt}`)
  }

  // 审批镜像 mock：workerMeta 归因请求 + 无归因主会话请求各一，
  // 验证抽屉底部镜像区的归因头展示与按钮可达性（点击走实例 store，无后端时静默失败）。
  const mockApprovals = useMemo<AgentApprovalRequest[]>(
    () => [
      {
        requestId: 'mock-approval-worker',
        sessionId: 'parent-demo',
        toolCallId: 'tc-1',
        toolName: 'shell',
        args: { command: 'python scripts/migrate.py --force' },
        reason: '受限模式下需要确认方可执行该操作',
        workerId: 'wk-running',
        workerMeta: { type: 'worker', description: '重构认证模块', parentSessionId: 'parent-demo' },
        narration: {
          category: 'command-mutating',
          headline: '运行一个 Python 迁移脚本',
          consequence: '脚本会修改工作区文件，强制执行不逐文件确认',
          categoryLabel: '命令执行',
          facts: ['python scripts/migrate.py --force'],
          noAlwaysAllow: false
        }
      },
      {
        requestId: 'mock-approval-main',
        sessionId: 'parent-demo',
        toolCallId: 'tc-2',
        toolName: 'write',
        args: { path: 'src/config.json' },
        reason: '受限模式下需要确认方可执行该操作'
      }
    ],
    []
  )

  return (
    <AgentSessionStoreProvider instanceKey="ai">
    <div className="relative h-full overflow-hidden bg-app text-body">
      <div className="h-full overflow-y-auto p-4 max-w-3xl">
        <h1 className="text-title font-semibold text-text-primary mb-1">Worker UI Playground</h1>
        <p className="text-caption text-text-secondary mb-4">
          覆盖：运行中 / 完成 / 出错 / 排队 / turn 上限 / 提问挂起 / oracle 只读徽章 / 后台指示条 / 抽屉。
        </p>

        <section className="mb-6">
          <h2 className="text-label font-medium text-text-secondary mb-2">后台活动指示（FleetIndicator）</h2>
          <WorkerFleetIndicator
            workers={fleetWorkers}
            onOpenTranscript={(id) => {
              setDrawerWorkerId(id)
              record(`fleet 打开 ${id}`)
            }}
          />
        </section>

        <section className="mb-6">
          <h2 className="text-label font-medium text-text-secondary mb-2">WorkerCard 全状态</h2>
          {workers.map((worker) => (
            <WorkerCard key={worker.id} worker={worker} cwd={undefined} {...cardCallbacks} />
          ))}
          <h2 className="text-label font-medium text-text-secondary mt-4 mb-2">冻结态（跨重启）</h2>
          <WorkerCard worker={workers[1]} frozen {...cardCallbacks} />
        </section>

        <section>
          <h2 className="text-label font-medium text-text-secondary mb-2">操作日志</h2>
          <div className="text-caption text-text-secondary space-y-0.5 font-mono">
            {log.length === 0 ? '（尚无操作）' : log.map((line, idx) => <div key={idx}>{line}</div>)}
          </div>
        </section>
      </div>

      {drawerWorker && (
        <WorkerTranscriptDrawer
          worker={drawerWorker}
          messages={drawerMessages}
          anchor={{ top: 0, height: window.innerHeight, rightGap: 0 }}
          archived={drawerWorker.id === 'wk-budget'}
          onClose={() => setDrawerWorkerId(null)}
          onSteerSubmit={(id, message) => record(`steer ${id}: ${message}`)}
          onAbort={(id) => record(`抽屉停止 ${id}`)}
          onResume={(id, prompt) => record(`抽屉续跑 ${id}: ${prompt}`)}
          pendingApprovals={mockApprovals}
        />
      )}
    </div>
    </AgentSessionStoreProvider>
  )
}

export default WorkerUiPlayground
