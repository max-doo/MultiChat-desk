/**
 * wikiLink 自定义 inline（atom）—— 契约表：content 'none' + props target/display/anchor。
 *
 * 渲染语义移植自 Lexical 版 WorkbenchWikiLinkNode：
 * - 芯片 = 文件类型图标 + 显示名；显示名缺省为 wikiLinkDefaultDisplay(target)
 *   （去扩展名文件名；带锚点显示「文档 > 锚点」）；
 * - 目标在工作区中不存在时为 missing 态（虚线/琥珀色 + 缺失圆点图标，
 *   由共享器件 WorkbenchFileChip 的 missing 变体承担）。
 *
 * 点击打开目标文件的交互属 w6 波次：解析所需的完整上下文已在芯片 title 与
 * InlineContentWrapper 的 data-inline-content-props 数据属性上，事件委托可还原。
 */
import { useMemo } from 'react'
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { FileChipIcon, FileChipMissingIcon, WorkbenchFileChip } from '../../WorkbenchFileChip'
import { resolveWikiLinkTargetFromTree, wikiLinkDefaultDisplay } from './wikiLinkResolution'

export const wikiLinkConfig = {
  type: 'wikiLink' as const,
  propSchema: {
    target: { default: '' },
    display: { default: undefined, type: 'string' as const },
    anchor: { default: undefined, type: 'string' as const }
  },
  content: 'none' as const
}

export function WikiLinkRender(
  props: ReactCustomInlineContentRenderProps<typeof wikiLinkConfig, StyleSchema>
): JSX.Element {
  const target = props.inlineContent.props.target
  const display = props.inlineContent.props.display ?? wikiLinkDefaultDisplay(target)
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const resolution = useMemo(
    () => resolveWikiLinkTargetFromTree(target, fileTree),
    [target, fileTree]
  )
  const missing = resolution.path === null

  return (
    <WorkbenchFileChip
      missing={missing}
      label={display}
      title={missing ? `${target}（未找到目标文件）` : resolution.path ?? target}
      icon={
        missing || !resolution.node ? (
          <FileChipMissingIcon />
        ) : (
          <FileChipIcon absPath={resolution.node.fullPath || resolution.node.path} name={resolution.node.name} />
        )
      }
    />
  )
}

export const wikiLinkInlineSpec = createReactInlineContentSpec(wikiLinkConfig, {
  render: WikiLinkRender
})
