import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI } from '@earendil-works/pi-coding-agent'
import type { AgentEditorContext } from '../../shared/types/agentRuntime'

export const WORKBENCH_CONTEXT_CUSTOM_TYPE = 'multichat:workbench_context'

export interface WorkbenchContextExtensionBridge {
  consumePending: () => AgentEditorContext | null | undefined
  getLastInjected: () => AgentEditorContext | null | undefined
  setLastInjected: (ctx: AgentEditorContext | null) => void
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function contextsEqual(a: AgentEditorContext | null | undefined, b: AgentEditorContext | null | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.activeFilePath === b.activeFilePath &&
    (a.category ?? null) === (b.category ?? null) &&
    Boolean(a.isDirty) === Boolean(b.isDirty)
  )
}

function formatWorkbenchContextTag(ctx: AgentEditorContext | null): string {
  if (!ctx) {
    return '<workbench_context active_file="none" />'
  }
  const attrs = [`active_file="${escapeXmlAttr(ctx.activeFilePath)}"`]
  if (ctx.category) {
    attrs.push(`category="${escapeXmlAttr(ctx.category)}"`)
  }
  attrs.push(`unsaved="${ctx.isDirty ? 'true' : 'false'}"`)
  return `<workbench_context ${attrs.join(' ')} />`
}

/**
 * Injects the user's currently open workbench file as a hidden custom message
 * right after the triggering user prompt (append-only, preserving LLM prefix caches).
 * Skips injection when state has not changed since the previous injected turn.
 */
export function createWorkbenchContextExtension(bridge: WorkbenchContextExtensionBridge): {
  name: string
  factory: (pi: ExtensionAPI) => void
  hidden: boolean
} {
  return {
    name: 'workbench-context',
    hidden: true,
    factory: (pi) => {
      pi.on('session_compact', () => {
        bridge.setLastInjected(null)
      })

      pi.on('before_agent_start', (event: BeforeAgentStartEvent): BeforeAgentStartEventResult | void => {
        if (event.messageType !== 'user') return
        const pending = bridge.consumePending()
        if (pending === undefined) return

        const lastInjected = bridge.getLastInjected()
        // Never emit a clearing tag on the very first turn if nothing was ever active.
        if (pending === null && !lastInjected) {
          bridge.setLastInjected(null)
          return
        }
        if (lastInjected !== undefined && contextsEqual(pending, lastInjected)) {
          return
        }

        bridge.setLastInjected(pending)
        return {
          message: {
            customType: WORKBENCH_CONTEXT_CUSTOM_TYPE,
            content: formatWorkbenchContextTag(pending),
            display: false
          }
        }
      })
    }
  }
}
