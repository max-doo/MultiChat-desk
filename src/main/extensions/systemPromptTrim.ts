import type { BeforeAgentStartEvent, ExtensionAPI } from '@earendil-works/pi-coding-agent'

const MIAO_PREAMBLE = `You are Miao, an agent for office work, notes and knowledge management, data processing, automation and general software development.

## Operating Principles
- Resolve questions by inspecting the workspace. Decide technical details independently. Ask focused questions only for unclear goals or ambiguity risking costly rework.
- Diagnose root causes of errors, path mismatches and failed approaches and try alternatives yourself. Stop and report blockers and attempts only when external information or permissions are missing or primary alternatives fail.
- Follow applicable SOPs, templates, skills and user workflows strictly. Otherwise choose direct tools or scripts.
- Inspect relevant files and structure before changes. Preserve naming, formatting and coding conventions. Keep temporary scripts and intermediates in \`.tmp/\` (create if needed), never at workspace root.
- Stay within scope. Always confirm before deleting files, bulk overwrites or irreversible external actions. Touch only required files. Never overwrite, revert or delete unrelated uncommitted changes. Never run destructive git operations (reset --hard, path checkout/restore, clean) without explicit request.
- Verify writes and code execution by reading files or checking output. Ground all claims, paths and status in observed evidence. Never fabricate or claim unverified success.

## Active Workbench Context
The latest hidden \`<workbench_context active_file="..." category="..." unsaved="..." />\` indicates passive focus only ("none" clears it). Inspect that file only when the request refers to or depends on it. With unsaved="true", disk content is stale. Ask to save or share if exact edits matter.`

const FILE_REPORTING_SUFFIX = `

## Output & Reporting
Answer questions directly with source paths. For execution, briefly report results, outputs and verification, list changed paths (created, modified, moved or deleted) with key changes if any, and mention only outstanding blockers, missing input or confirmations.
Use workspace-relative paths inside and absolute paths outside. In the final response, put deliverable paths (images, reports, exports, etc.) inline in backticks for automatic attachments, never Markdown links or image embeds. Routine reads and edits need no attachment formatting.`

const DEFAULT_PREAMBLE =
  'You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.'

/**
 * Replaces the SDK preamble with Miao's persona and removes the pi `<docs>`
 * section — workbench users never need ~10 lines of pnpm-hashed node_modules
 * paths telling the model where the pi harness's own README/docs live.
 *
 * Both rewrites go through the `systemPrompt` result field: `customSections`
 * can only override a section with truthy content (never delete it or touch
 * the preamble), so the handler renders `event.systemPrompt`, replaces the
 * stock first line and strips the `<docs>` block, and returns the remainder as
 * a forced prompt. The forced text is projected onto every request while
 * structured sections stay recorded in the transcript.
 *
 * The forced projection is re-rendered on every user turn (and every session
 * resume), which makes it the zero-cost channel for the current date: the
 * kernel never ships a clock, and a stale knowledge-cutoff date silently
 * corrupts search queries. Date-only resolution is deliberate — the content
 * changes at most once a day, while minute precision would invalidate the
 * leading-prompt cache every turn without helping any search decision.
 * Resumed sessions re-render rather than replay the original prompt, so a
 * task continued days later automatically sees the new date.
 */

const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function currentDatePromptLine(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `<current_date>Current date: ${year}-${month}-${day} (${WEEKDAYS_EN[now.getDay()]}).</current_date>`
}

export function createSystemPromptTrimExtension(): {
  name: string
  factory: (pi: ExtensionAPI) => void
  hidden: boolean
} {
  return {
    name: 'system-prompt-trim',
    hidden: true,
    factory: (pi) => {
      pi.on('before_agent_start', (event: BeforeAgentStartEvent) => {
        const prompt = event.systemPrompt
          .replace(DEFAULT_PREAMBLE, MIAO_PREAMBLE + FILE_REPORTING_SUFFIX)
          .replace(/\n*<docs>[\s\S]*?<\/docs>\n*/, '\n')
        return { systemPrompt: `${prompt.trimEnd()}\n\n${currentDatePromptLine()}` }
      })
    }
  }
}
