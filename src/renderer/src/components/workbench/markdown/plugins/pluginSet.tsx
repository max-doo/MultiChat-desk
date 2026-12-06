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
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import type { MarkdownEditorFacade } from '../api/editorFacade'
import { MarkdownLinkInteractions } from './linkInteractions'
import { MarkdownImageInteractions } from './imageInteractions'
import { MarkdownEquationInteractions } from './equationInteractions'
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
  // 保活门控：provider 是模块级单槽（「当前活动文件」语义），
  // 多个保活编辑器并存时必须只由活动视图登记（2.4/2.5）；注销函数自带身份守卫
  const surfaceActive = useSurfaceActive()
  useEffect(() => {
    if (!surfaceActive) return
    return registerMarkdownFindProvider(
      editor as unknown as BlockNoteEditor,
      () => useWorkbenchStore.getState().activeFileContent ?? ''
    )
  }, [editor, surfaceActive])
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
      <MarkdownEquationInteractions />
      <MarkdownFootnoteInteractions />
      <MarkdownWikiLinkInteractions pasteContext={pasteContext} />
      <MarkdownSlashMenu />
      <MarkdownFindProviderMount />
      <MarkdownInsertReplyBridge />
      <MarkdownMarqueeSelection />
    </>
  )
}
