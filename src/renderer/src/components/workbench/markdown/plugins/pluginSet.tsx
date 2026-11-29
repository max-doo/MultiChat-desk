/**
 * UX 插件组合件 —— 装配层在 BlockNoteViewRaw children 单点挂载即可启用
 * 全部交互插件（见交付报告挂接清单）。
 *
 * pasteContext 注入：图片落盘需要 workspacePath/activeFilePath/refreshFileTree，
 * 装配层从 store 注入（pasteWiring.createMarkdownPasteHandler 与拖拽共用同一份）。
 */
import { useEffect } from 'react'
import { useBlockNoteEditor } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { MarkdownLinkInteractions } from './linkInteractions'
import { MarkdownImageInteractions } from './imageInteractions'
import { MarkdownEquationInteractions } from './equationInteractions'
import { MarkdownFootnoteInteractions } from './footnoteInteractions'
import { MarkdownWikiLinkInteractions } from './wikiLinkTypeahead'
import { MarkdownSlashMenu } from './slashMenu'
import { MarkdownInsertReplyBridge } from './insertReply'
import { registerMarkdownFindProvider } from './findProvider'
import { ensureMarkdownUxStyles } from './uxStyles'
import type { PasteHostContext } from './pasteWiring'

/** 查找替换 provider 挂载：注册 markdown 富文本模式的 reveal 实现 */
export function MarkdownFindProviderMount(): null {
  const editor = useBlockNoteEditor()
  useEffect(() => {
    return registerMarkdownFindProvider(
      editor as unknown as BlockNoteEditor,
      () => useWorkbenchStore.getState().activeFileContent ?? ''
    )
  }, [editor])
  return null
}

export interface MarkdownUxPluginSetProps {
  /** 图片落盘上下文（paste/drop 共用）；装配层注入，见交付报告 */
  pasteContext?: () => PasteHostContext
}

export function MarkdownUxPluginSet({ pasteContext }: MarkdownUxPluginSetProps): JSX.Element {
  ensureMarkdownUxStyles()
  return (
    <>
      <MarkdownLinkInteractions />
      <MarkdownImageInteractions />
      <MarkdownEquationInteractions />
      <MarkdownFootnoteInteractions />
      <MarkdownWikiLinkInteractions pasteContext={pasteContext} />
      <MarkdownSlashMenu />
      <MarkdownFindProviderMount />
      <MarkdownInsertReplyBridge />
    </>
  )
}
