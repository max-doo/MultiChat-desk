import type { BeforeAgentStartEvent, ExtensionAPI } from '@earendil-works/pi-coding-agent'

const SECTION_NAME = 'deferred_tools'

/**
 * 目录探针：以代表性工具判定整组 deferred 工具的注册与激活状态。
 * - browser_*：9 个工具（tool_search("browser") 一次全激活）
 * - webai_*：5 个工具（tool_search("webai") 一次全激活）
 */
const BROWSER_PROBE_TOOL = 'browser_navigate'
const WEBAI_PROBE_TOOL = 'webai_ask'

const BROWSER_CATALOG_LINE =
  '- browser_*: first call tool_search with query "browser" for page navigation, pane listing, structure, clicks, typing, scrolling, waits, PDF pages, screenshots or non-chat controls or downloads on foreground Web AI panels (expectDownload=true only for requested downloads).'

const WEBAI_CATALOG_LINE =
  '- webai_*: first call tool_search with query "webai" for platform login checks, opening Web AI panels, asking one or more Web AI platforms, parallel comparisons, deep research, follow-ups or reading full foreground replies.'

/**
 * deferred 工具的可发现目录：各工具组以 `exposure: 'deferred'` 注册，schema
 * 不进系统提示词，模型无法感知其存在——这里按组注入极小的名称+用途+搜索词索引，
 * 让模型能主动通过 tool_search 激活。
 *
 * 自消除：某一组被激活后其对应行立即消失（sections diff 机制自动更新）；
 * 全部可用组均激活后整个 section 被剔除，直到会话结束不再占用 token。
 *
 * 注册顺序约束：本扩展必须排在 system-prompt-trim 之前——trim 将渲染后的提示词
 * 冻结为 forceSystemPrompt，排在其后的 sections 写入永远不会被模型看到。
 */
export function createDeferredToolsCatalogExtension(): {
  name: string
  factory: (pi: ExtensionAPI) => void
  hidden: boolean
} {
  return {
    name: 'deferred-tools-catalog',
    hidden: true,
    factory: (pi) => {
      pi.on('before_agent_start', (event: BeforeAgentStartEvent) => {
        const sections = event.systemPromptOptions.sections
        const allTools = pi.getAllTools()
        const activeTools = pi.getActiveTools()
        const pendingLines: string[] = []

        const browserRegistered = allTools.some((tool) => tool.name === BROWSER_PROBE_TOOL)
        const browserActive = activeTools.includes(BROWSER_PROBE_TOOL)
        if (browserRegistered && !browserActive) {
          pendingLines.push(BROWSER_CATALOG_LINE)
        }

        const webaiRegistered = allTools.some((tool) => tool.name === WEBAI_PROBE_TOOL)
        const webaiActive = activeTools.includes(WEBAI_PROBE_TOOL)
        if (webaiRegistered && !webaiActive) {
          pendingLines.push(WEBAI_CATALOG_LINE)
        }

        if (pendingLines.length > 0) {
          sections[SECTION_NAME] =
            'Tool groups not yet loaded (their schemas are not declared yet):\n' +
            pendingLines.join('\n')
        } else {
          delete sections[SECTION_NAME]
        }
      })
    }
  }
}
