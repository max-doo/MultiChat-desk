/**
 * UX 插件组合件 —— 装配层在 BlockNoteViewRaw children 单点挂载即可启用
 * 全部交互插件。
 *
 * pasteContext 注入：图片落盘需要 workspacePath/activeFilePath/refreshFileTree，
 * 装配层从 store 注入（pasteWiring.createMarkdownPasteHandler 与拖拽共用同一份）。
 */
import { useEffect } from 'react'
import { useBlockNoteEditor } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { MarkdownLinkInteractions } from './linkInteractions'
import { MarkdownImageInteractions } from './imageInteractions'
import { MarkdownFootnoteInteractions } from './footnoteInteractions'
import { MarkdownWikiLinkInteractions } from './wikiLinkTypeahead'
import { MarkdownSlashMenu } from './slashMenu'
import { MarkdownInsertReplyBridge } from './insertReply'
import { MarkdownTableInteractions } from './tableActions'
import { MarkdownFloatingToolbar } from './floatingToolbar'
import { MarkdownHeadingFoldInteractions, type HeadingFoldAdapterInternal } from './headingFold'
import { MarkdownMarqueeSelection } from './marqueeSelection'
import { registerMarkdownFindProvider } from './findProvider'
import { ensureMarkdownUxStyles } from './uxStyles'
import type { PasteHostContext } from './pasteWiring'

/** 查找替换 provider 挂载：注册 markdown 富文本模式的 reveal 实现 */
export function MarkdownFindProviderMount(): null {
  const editor = useBlockNoteEditor()
  const wbStoreApi = useWorkbenchPaneStoreApi()
  useEffect(() => {
    return registerMarkdownFindProvider(
      editor as unknown as BlockNoteEditor,
      () => wbStoreApi.getState().activeFileContent
    )
  }, [editor, wbStoreApi])
  return null
}

export interface MarkdownUxPluginSetProps {
  /** 图片落盘上下文（paste/drop 共用）；装配层注入，见交付报告 */
  pasteContext?: () => PasteHostContext
  /** 滚动舞台容器（article 元素）——浮动工具栏/表格菜单/折叠按钮的 portal 锚与定位参照 */
  anchorElem?: HTMLElement | null
  /** 装配层共享门面（pane store 正确接线）；缺省时组件各自按缺省 store 自建 */
  facade?: MarkdownEditorFacade
  /** 标题折叠适配器（per-pane 实例由外壳创建，供 MinimalToc 联动）；缺省模块单例 */
  foldAdapter?: HeadingFoldAdapterInternal
}

export function MarkdownUxPluginSet({
  pasteContext,
  anchorElem = null,
  facade,
  foldAdapter
}: MarkdownUxPluginSetProps): JSX.Element {
  ensureMarkdownUxStyles()
  return (
    <>
      <MarkdownFloatingToolbar anchorElem={anchorElem} facade={facade} />
      <MarkdownTableInteractions />
      <MarkdownHeadingFoldInteractions anchorElem={anchorElem} facade={facade} adapter={foldAdapter} />
      <MarkdownLinkInteractions />
      <MarkdownImageInteractions />
      <MarkdownFootnoteInteractions />
      <MarkdownWikiLinkInteractions pasteContext={pasteContext} />
      <MarkdownSlashMenu />
      <MarkdownFindProviderMount />
      <MarkdownInsertReplyBridge />
      <MarkdownMarqueeSelection />
    </>
  )
}
