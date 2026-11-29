/**
 * .docx 编辑表面（Lexical 内核 + Word 式页面文档流）。
 *
 * 保真链路：本组件只做编辑表面与渲染层序列化；
 * 引擎级保真组装/验证/原子写全部在主进程 office worker（impl-plan 第 2 节）。
 *
 * - 打开：viewsToLexicalNodes 一次性建树（runData/rawPPr verbatim 入节点载荷）；
 * - 编辑：行为插件保证结构归一 + 锁定防护 + 格式双写；
 * - 保存：serializeEditor → officeedit:save IPC → 验证链/备份/原子写在主进程完成；
 *   块级保真退化（未触碰块保持 original 锚点）由 worker 的签名比较兜底（2.1 节，
 *   内容比较而非操作日志，"改了又改回"自然豁免）；
 * - 冲突：磁盘漂移时由容器层裁决（保留我的/放弃重开/系统打开查看）。
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { createEmptyHistoryState, HistoryPlugin, type HistoryState } from '@lexical/react/LexicalHistoryPlugin'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import {
  $getRoot,
  COMMAND_PRIORITY_LOW,
  DELETE_CHARACTER_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_BACKSPACE_COMMAND,
  REDO_COMMAND,
  SELECTION_CHANGE_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor
} from 'lexical'
import { DocxLockedNode, DocxParagraphNode } from './docxNodes'
import { viewsToLexicalNodes, paragraphVisualOf } from './docxBlockMapping'
import { serializeEditor } from './docxSerialize'
import { DocxBehaviorPlugin, type DocxSelectionSnapshot } from './DocxBehaviorPlugin'
import { DocxToolbar } from './DocxToolbar'
import type {
  OfficeEditModel,
  OfficeEditSaveResult
} from '../../../../../shared/types/officeEdit'
import { totalLockedBlocks } from '../../../../../shared/types/officeEdit'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { AppIcon } from '../../icons/AppIcon'
import './docxEditor.css'

// ---------------------------------------------------------------------------
// 段落视觉装饰插件：根据 meta 给段落 DOM 应用页面对齐/缩进/行距/标题样式
// ---------------------------------------------------------------------------

/**
 * 撤销基准 priming 插件（必须渲染在 HistoryPlugin 之前——React 子组件 effect
 * 先于父级执行，但同级组件按声明顺序执行；本插件的 update 监听器必须先于
 * history 的 applyChange 运行）。
 *
 * 背景：初始内容经由 composer 初始化 update 进入历史（HISTORY_MERGE），
 * 但该提交通常无选区，applyChange 走 DISCARD 分支，historyState.current 保持 null。
 * Lexical 的 getUndoEntry 在 current===null 时返回 null——若用户不做任何光标操作
 * 就进行首笔编辑（或程序化编辑与选区更新被批处理合并、prevSelection 为 null），
 * 首笔 PUSH 被丢弃，该编辑永远无法撤销。
 *
 * 修复：首个携带选区的提交到达时（树已非空且 current 未建立），把该提交之前的
 * 状态（prevEditorState）补记为撤销基准——先注册的次序保证这是 applyChange
 * 尚未消费编辑前的正确基准，首笔编辑自此可正常入栈撤销。
 */
function DocxHistoryPrimingPlugin(props: { historyState: HistoryState }): null {
  const [editor] = useLexicalComposerContext()
  const { historyState } = props
  useEffect(() => {
    return editor.registerUpdateListener(({ editorState, prevEditorState }) => {
      if (historyState.current !== null) return
      if (editorState._selection === null) return
      editorState.read(() => {
        if ($getRoot().getChildrenSize() === 0) return
        historyState.current = { editor, editorState: prevEditorState }
      })
    })
  }, [editor, historyState])
  return null
}

function DocxParagraphStylePlugin(): null {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    const applyStyles = (): void => {
      editor.getEditorState().read(() => {
        const root = $getRoot()
        for (const child of root.getChildren()) {
          if (!(child instanceof DocxParagraphNode)) continue
          const dom = editor.getElementByKey(child.getKey())
          if (!dom) continue
          const visual = paragraphVisualOf(child.getMeta())
          const el = dom as HTMLElement
          el.style.paddingLeft = visual.style.paddingLeft ?? ''
          el.style.paddingRight = visual.style.paddingRight ?? ''
          el.style.textIndent = visual.style.textIndent ?? ''
          el.style.marginTop = visual.style.marginTop ?? ''
          el.style.marginBottom = visual.style.marginBottom ?? ''
          el.style.lineHeight = visual.style.lineHeight ?? ''
          el.style.textAlign = visual.textAlign ?? ''
          el.dataset.docxListMarker = visual.markerText ?? ''
          el.dataset.docxHeading = visual.isHeading ? String(visual.level ?? 1) : ''
        }
      })
    }
    applyStyles()
    return editor.registerUpdateListener(() => {
      applyStyles()
    })
  }, [editor])
  return null
}

// ---------------------------------------------------------------------------
// 主编辑器
// ---------------------------------------------------------------------------

export interface WorkbenchDocxEditorHandle {
  /** 序列化当前编辑终态并走 IPC 保存；返回 store 契约的保存结果 */
  saveNow: (force?: boolean) => Promise<{ saved: boolean; reason?: string }>
  hasUnsavedChanges: () => boolean
  /** 放弃修改并重载内容（离开守卫的 discard 路径 / 冲突裁决的 take-disk 路径） */
  discardAndReload: () => void
}

interface WorkbenchDocxEditorProps {
  workspaceRoot: string
  sessionId: string
  model: OfficeEditModel
  onSaveResult?: (result: OfficeEditSaveResult) => void
}

export const WorkbenchDocxEditor = forwardRef<WorkbenchDocxEditorHandle, WorkbenchDocxEditorProps>(
  function WorkbenchDocxEditor(props, ref) {
    const [snapshot, setSnapshot] = useState<DocxSelectionSnapshot | null>(null)
    const editorRef = useRef<LexicalEditor | null>(null)
    const dirtyRef = useRef(false)
    const savingRef = useRef(false)
    const markActiveFileDirty = useWorkbenchStore((s) => s.markActiveFileDirty)
    const [initialModel] = useState(props.model)
    // 外置 history state（dev/prod 一致挂载）：打开即注入"打开态"为撤销基准，
    // 否则 Lexical 的 getUndoEntry 在 current===null 时返回 null——若用户不做任何
    // 光标操作就进行首笔编辑（或程序化编辑与选区更新被批处理合并），该编辑无法撤销。
    // dev 下另暴露给 CDP 验收探查撤销栈。
    const [historyState] = useState<HistoryState>(() => createEmptyHistoryState())

    const initialConfig = useMemo(
      () => ({
        namespace: 'DocxEditor',
        editable: true,
        nodes: [DocxParagraphNode, DocxLockedNode],
        theme: {
          text: {
            bold: 'docx-fmt-bold',
            italic: 'docx-fmt-italic',
            underline: 'docx-fmt-underline',
            strikethrough: 'docx-fmt-strike',
            underlineStrikethrough: 'docx-fmt-underline-strike'
          }
        },
        onError: (error: Error) => {
          console.error('[WorkbenchDocxEditor] Lexical error:', error)
        },
        editorState: () => {
          const root = $getRoot()
          if (root.getChildrenSize() > 0) return
          const nodes = viewsToLexicalNodes(initialModel.blocks)
          for (const node of nodes) {
            root.append(node)
          }
        }
      }),
      []
    )

    const handleContentEdited = useCallback(() => {
      dirtyRef.current = true
      markActiveFileDirty()
    }, [markActiveFileDirty])

    const handleSave = useCallback(
      async (force = false): Promise<{ saved: boolean; reason?: string }> => {
        const editor = editorRef.current
        if (!editor || savingRef.current) return { saved: false, reason: 'busy' }
        savingRef.current = true
        try {
          const { sequence, warnings } = serializeEditor(editor)
          if (warnings.length > 0) {
            console.warn('[docx-save] serialization warnings:', warnings)
          }
          const res = await window.api.officeEditSave({
            workspaceRoot: props.workspaceRoot,
            sessionId: props.sessionId,
            sequence,
            force
          })
          if (!res.success || !res.data) {
            useWorkbenchStore.getState().showNotice(res.error || '保存失败，文件未被修改')
            useWorkbenchStore.setState({ saveStatus: 'error' })
            return { saved: false, reason: 'error' }
          }
          const data = res.data
          props.onSaveResult?.(data)
          if (data.status === 'saved' || data.status === 'skipped-identical') {
            const mtime = data.status === 'saved' ? data.report.mtime ?? null : null
            useWorkbenchStore.setState({
              isDirty: false,
              saveStatus: 'saved',
              conflictDiskContent: null,
              ...(mtime !== null ? { lastSavedAt: mtime } : {})
            })
            return { saved: true }
          }
          if (data.status === 'conflict') {
            useWorkbenchStore.setState({ saveStatus: 'conflict' })
            return { saved: false, reason: 'conflict' }
          }
          if (data.status === 'session-lost') {
            useWorkbenchStore.getState().showNotice('编辑会话已失效，请重新打开文件')
            useWorkbenchStore.setState({ saveStatus: 'error' })
            return { saved: false, reason: 'session-lost' }
          }
          if (data.status === 'verify-failed') {
            console.error('[docx-save] verify failed:', data.detail)
            useWorkbenchStore.getState().showNotice('保存失败，文件未被修改')
            useWorkbenchStore.setState({ saveStatus: 'error' })
            return { saved: false, reason: 'verify-failed' }
          }
          useWorkbenchStore.setState({ saveStatus: 'error' })
          return { saved: false, reason: 'error' }
        } catch (err) {
          console.error('[docx-save] exception:', err)
          useWorkbenchStore.getState().showNotice('保存失败，文件未被修改')
          useWorkbenchStore.setState({ saveStatus: 'error' })
          return { saved: false, reason: 'error' }
        } finally {
          savingRef.current = false
        }
      },
      [props]
    )

    useImperativeHandle(
      ref,
      () => ({
        saveNow: (force?: boolean) => handleSave(force),
        hasUnsavedChanges: () => dirtyRef.current,
        discardAndReload: () => {
          const editor = editorRef.current
          if (!editor) return
          editor.update(() => {
            const root = $getRoot()
            root.clear()
            for (const node of viewsToLexicalNodes(initialModel.blocks)) {
              root.append(node)
            }
          }, { tag: 'docx-init' })
          dirtyRef.current = false
        }
      }),
      [handleSave, initialModel.blocks]
    )

    const lockTotal = totalLockedBlocks(props.model.lockStats)
    const lockHint = useMemo(() => {
      if (lockTotal === 0) return null
      const parts: string[] = []
      const stats = props.model.lockStats
      if (stats.tables > 0) parts.push(`${stats.tables} 个表格`)
      if (stats.images > 0) parts.push(`${stats.images} 张图片`)
      if (stats.passthrough > 0) parts.push(`${stats.passthrough} 个对象`)
      if (stats.revisionParagraphs > 0) parts.push(`${stats.revisionParagraphs} 段修订`)
      if (stats.fieldParagraphs > 0) parts.push(`${stats.fieldParagraphs} 段域`)
      if (stats.atomParagraphs > 0) parts.push(`${stats.atomParagraphs} 段特殊内容`)
      if (stats.contentControlParagraphs > 0) parts.push(`${stats.contentControlParagraphs} 段内容控件`)
      if (parts.length === 0) return null
      return `含 ${parts.join('、')}，为只读`
    }, [lockTotal, props.model.lockStats])

    return (
      <div className="docx-editor-root">
        <LexicalComposer initialConfig={initialConfig}>
          <EditorInner
            editorRef={editorRef}
            snapshot={snapshot}
            setSnapshot={setSnapshot}
            onContentEdited={handleContentEdited}
            lockHint={lockHint}
            historyState={historyState}
          />
        </LexicalComposer>
      </div>
    )
  }
)

interface EditorInnerProps {
  editorRef: React.MutableRefObject<LexicalEditor | null>
  snapshot: DocxSelectionSnapshot | null
  setSnapshot: (snapshot: DocxSelectionSnapshot | null) => void
  onContentEdited: () => void
  lockHint: string | null
  historyState: HistoryState
}

function EditorInner(props: EditorInnerProps): JSX.Element {
  const [editor] = useLexicalComposerContext()
  const { editorRef, snapshot, setSnapshot, onContentEdited, lockHint, historyState } = props

  useEffect(() => {
    editorRef.current = editor
    // 开发态验收钩子：CDP 下 Input.dispatchKeyEvent 无法到达 Electron webContents，
    // 拆分/删除守卫等键盘链路改经 Lexical 命令分发做程序化验收（同 __workbenchStore 模式）
    if (import.meta.env.DEV) {
      const devWindow = window as unknown as {
        __docxEditor?: LexicalEditor
        __docxCmd?: object
        __docxHistory?: HistoryState | null
        __docxLab?: (scenario: string) => Promise<object>
      }
      devWindow.__docxEditor = editor
      devWindow.__docxHistory = historyState
      devWindow.__docxCmd = {
        INSERT_PARAGRAPH_COMMAND,
        DELETE_CHARACTER_COMMAND,
        KEY_BACKSPACE_COMMAND,
        UNDO_COMMAND,
        REDO_COMMAND
      }
      import('./docxLab')
        .then((mod) => {
          devWindow.__docxLab = mod.runDocxLab
        })
        .catch(() => undefined)
    }
    return () => {
      editorRef.current = null
      if (import.meta.env.DEV) {
        delete (window as unknown as { __docxEditor?: LexicalEditor }).__docxEditor
        delete (window as unknown as { __docxHistory?: HistoryState | null }).__docxHistory
      }
    }
  }, [editor, editorRef, historyState])

  useEffect(() => {
    return editor.registerCommand(
      SELECTION_CHANGE_COMMAND,
      () => false,
      COMMAND_PRIORITY_LOW
    )
  }, [editor])

  const handleUndo = useCallback(() => {
    editor.dispatchCommand(UNDO_COMMAND, undefined)
  }, [editor])

  const handleRedo = useCallback(() => {
    editor.dispatchCommand(REDO_COMMAND, undefined)
  }, [editor])

  return (
    <div className="docx-editor-frame">
      <DocxToolbar editor={editor} snapshot={snapshot} onUndo={handleUndo} onRedo={handleRedo} />
      {lockHint && (
        <div className="docx-lock-hint">
          <AppIcon name="lock" size={12} />
          <span>{lockHint}</span>
        </div>
      )}
      <div className="docx-page-scroll">
        <div className="docx-page">
          <RichTextPlugin
            contentEditable={<ContentEditable className="docx-content-editable" />}
            placeholder={<div className="docx-placeholder" />}
            ErrorBoundary={LexicalErrorBoundary}
          />
          <DocxBehaviorPlugin onSelectionSnapshot={setSnapshot} onContentEdited={onContentEdited} />
          <DocxParagraphStylePlugin />
          <DocxHistoryPrimingPlugin historyState={historyState} />
          <HistoryPlugin externalHistoryState={historyState} />
        </div>
      </div>
    </div>
  )
}
