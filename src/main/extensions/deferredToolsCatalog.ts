import type { BeforeAgentStartEvent, ExtensionAPI } from '@earendil-works/pi-coding-agent'

const SECTION_NAME = 'deferred_tools'

/**
 * 目录探针：以 browser_navigate 为代表判定整组 browser_* 工具的状态。
 * 8 个工具同进同出（tool_search("browser") 一次全激活），无需逐一检查。
 */
const BROWSER_PROBE_TOOL = 'browser_navigate'

const CATALOG_SECTION =
  'Tool groups not yet loaded (their schemas are not declared yet):\n' +
  '- browser_* (8 tools): browser pane automation — open URLs, click, type, scroll, read page structure, read PDF text by page range, take screenshots. ' +
  'When a task involves operating a browser or interacting with a web page, first call tool_search with query "browser" to load the whole group at once.'

/**
 * deferred 工具的可发现目录：浏览器工具组以 `exposure: 'deferred'` 注册，schema
 * 不进系统提示词，模型无法感知其存在——与 skill 目录同理，这里注入一个极小的
 * 名称+用途+搜索词索引，让模型能主动通过 tool_search 激活。
 *
 * 自消除：browser 工具组激活后目录立即消失（sections diff 机制自动从系统提示词
 * 剔除），之后直到会话结束都不再占用 token；resume/fork 后 transcript 回放激活
 * 状态，目录同样不会出现。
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
        // 显式 allowlist 的 worker 会话可能根本没注册 browser 工具，目录不得虚报。
        const registered = pi.getAllTools().some((tool) => tool.name === BROWSER_PROBE_TOOL)
        const active = pi.getActiveTools().includes(BROWSER_PROBE_TOOL)
        if (registered && !active) {
          sections[SECTION_NAME] = CATALOG_SECTION
        } else {
          delete sections[SECTION_NAME]
        }
      })
    }
  }
}
