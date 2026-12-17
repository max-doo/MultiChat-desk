/**
 * 工作台编辑区外壳（文件切换性能优化 2.3）。
 *
 * 职责只剩两件：
 * - 空状态（未打开文档/新标签页/网页标签时编辑器整体退场）；
 * - 文件视图栈编排：按标签保活策略维护每个文件一个的 WorkbenchFileSurface，
 *   活动视图透传真实 store，隐藏视图经门控 store 冻结（display:none 不排版）。
 *
 * 单文件视图的全部实现（分类路由/模式切换/查找替换/滚动恢复/工具栏/旁注）在
 * WorkbenchFileSurface.tsx。保活只在 legacy 文档工作台启用；自由工作台文件面板
 * 上限为 0，行为与改造前完全一致（surfaceKeepAlive.ts 常量即回退开关）。
 */

import { memo, useMemo, useRef, useLayoutEffect, useCallback } from 'react'

import { isNewTabPath, isWebTabPath, useWorkbenchStore } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import {
  createSurfaceStoreApi,
  connectSurfaceStore,
  useWorkbenchPaneStoreApi,
  useFilePaneStoreApiOrNull,
  WorkbenchSurfaceProvider,
  type SurfaceStoreApi
} from '../../store/workbenchPaneContext'
import WorkbenchFileSurface from './WorkbenchFileSurface'
import { syncSurfaceEntries, SURFACE_KEEPALIVE_HIDDEN_LIMIT } from './surfaceKeepAlive'
import { getActiveMarkdownKernelSnapshot } from './markdown/kernelRegistry'

interface WorkbenchEditorProps {
  isActive?: boolean
}

interface SurfaceEntry {
  filePath: string
  api: SurfaceStoreApi | null
  hiddenOrder: number
}

/** 单个视图宿主：负责门控 store 的连接生命周期与 Provider 包装 */
function SurfaceHost({
  api,
  active,
  isActive,
  keepAliveEnabled
}: {
  api: SurfaceStoreApi | null
  active: boolean
  isActive: boolean
  keepAliveEnabled: boolean
}): JSX.Element {
  // 订阅连接随组件挂载：卸载（淘汰/关闭/切工作区）即断开，门控 store 随 GC 释放
  useLayoutEffect(() => {
    if (!api) return undefined
    return connectSurfaceStore(api)
  }, [api])

  const inner = <WorkbenchFileSurface isActive={isActive} />
  if (!api || !keepAliveEnabled) {
    const cls = active ? 'contents' : 'hidden'
    return <div className={cls}>{inner}</div>
  }
  // 保活路径：活动/隐藏双态统一 absolute inset-0（块级格式化上下文），
  // content-visibility 必须用 inline style 驱动：Chromium 对 class/样式表
  // 规则驱动的 cv 切换不走渲染状态保留路径（2026-12-06 微基准实证：
  // inline 9ms vs class 规则 59ms，probe-cvclassflip.mjs）。
  // 同理，wrapper 自身的 className 必须跨状态恒定：元素级样式重算
  // 同样会摧毁 cv 的保留状态（probe-flipvariants.mjs 实证：
  // 纯 inline 翻转 10ms，inline+class 增删 190ms）。
  // 「隐藏态」语义标记转移到 data-surface-hidden 属性——属性变更不触发
  // 任何选择器（无对应规则），不产生元素级样式重算。
  return (
    <WorkbenchSurfaceProvider api={api} active={active}>
      <div
        className="wb-surface"
        data-surface-hidden={active ? undefined : ''}
        // pointer-events 同样是可继承属性，class 驱动会级联失效全子树样式——
        // 与 contentVisibility 一起放在 wrapper 自己的 inline style 上，
        // 失效范围只到 wrapper 为止。
        style={active ? undefined : { contentVisibility: 'hidden', pointerEvents: 'none' }}
      >
        {inner}
      </div>
    </WorkbenchSurfaceProvider>
  )
}

function WorkbenchEditor({ isActive = true }: WorkbenchEditorProps): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeTabPath = useWorkbenchStore((s) => s.activeTabPath)
  const openingFilePath = useWorkbenchStore((s) => s.openingFilePath)
  const openTabs = useWorkbenchStore((s) => s.openTabs)
  const mruTabOrder = useWorkbenchStore((s) => s.mruTabOrder)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const createUntitledNote = useWorkbenchStore((s) => s.createUntitledNote)
  const setQuickOpenOpen = useWorkbenchStore((s) => s.setQuickOpenOpen)

  // 保活仅限 legacy 文档工作台：自由工作台文件面板（有独立 Provider）不启用
  const keepAliveEnabled = useFilePaneStoreApiOrNull() === null && SURFACE_KEEPALIVE_HIDDEN_LIMIT > 0

  // 活动文件视图：activeFilePath 与活动标签一致；网页标签/新标签页激活时为 null
  const activeSurfacePath =
    activeFilePath && activeTabPath === activeFilePath ? activeFilePath : null

  // 视图栈缓存：渲染期同步。条目创建/删除均幂等，销毁清理由 React 卸载承担。
  const cacheRef = useRef<Map<string, SurfaceEntry> | null>(null)
  if (cacheRef.current === null) cacheRef.current = new Map()
  const cache = cacheRef.current

  const createApi = useCallback(
    (filePath: string) => createSurfaceStoreApi(wbStoreApi, filePath),
    [wbStoreApi]
  )
  const readFrozen = useCallback((api: unknown) => {
    const state = (api as SurfaceStoreApi).getState()
    const surfaceApi = api as SurfaceStoreApi
    // 冻结快照的特征：getState 与真实 store 当前状态不同引用
    if (state === surfaceApi.realApi.getState()) return null
    return {
      activeFileCategory: state.activeFileCategory,
      activeFileSize: state.activeFileSize,
      isDirty: state.isDirty
    }
  }, [])
  const readMarkdownBlockCount = useCallback((api: unknown) => {
    const kernel = getActiveMarkdownKernelSnapshot(api as SurfaceStoreApi)
    return kernel ? (kernel.editor.document as unknown[]).length : null
  }, [])

  const openTabPaths = useMemo(() => openTabs.map((t) => t.path), [openTabs])

  // 切换工作区：清空全部视图（2.7 立即失效项）。
  // openTabs 清空本身会删除全部条目，但恢复路径同名时可能复用到旧工作区的视图，必须显式清。
  const lastWorkspaceRef = useRef<string | null>(workspacePath)
  const surfaces = useMemo(() => {
    if (lastWorkspaceRef.current !== workspacePath) {
      lastWorkspaceRef.current = workspacePath
      cache.clear()
    }
    return syncSurfaceEntries(
      cache,
      {
        activeSurfacePath,
        openTabPaths,
        mruTabOrder,
        keepAliveEnabled,
        readFrozen,
        readMarkdownBlockCount
      },
      createApi
    )
  }, [
    activeSurfacePath,
    openTabPaths,
    mruTabOrder,
    workspacePath,
    keepAliveEnabled,
    readFrozen,
    readMarkdownBlockCount,
    createApi,
    cache
  ])

  // 视图栈在所有分支中恒定渲染：React 子树位置稳定，隐藏视图不随空态/网页标签切换重建。
  // 活动标签是网页标签时编辑区由 WorkbenchWebTabsHost 接管显示，文件视图全部隐藏存活。
  // 保活路径下栈外包一层 absolute inset-0 宿主（见 index.css 注释）；
  // 非保活路径（自由工作台）保持原样直渲，不改变其布局环境。
  const surfaceStack = (
    <div className={keepAliveEnabled ? 'wb-surface-host' : 'contents'}>
      {surfaces.map((s) => (
        <SurfaceHost
          key={s.filePath}
          api={s.api}
          active={s.filePath === activeSurfacePath}
          isActive={isActive}
          keepAliveEnabled={keepAliveEnabled}
        />
      ))}
    </div>
  )

  if (!activeSurfacePath) {
    // 网页标签激活 / activeFilePath 残留但活动标签不是它（瞬态）：无空态，只留隐藏视图栈
    if (isWebTabPath(activeTabPath) || activeFilePath) {
      return surfaceStack
    }

    const isVirtualNewTab = isNewTabPath(activeTabPath)
    // 打开在途且尚无激活文档：用文档骨架代替空态（感知延迟）。
    // 仅在 activeFilePath 为 null 时到达此分支——文件间切换时旧文档视图保持显示，
    // 不会被骨架闪烁替换。
    if (openingFilePath) {
      return (
        <>
          {surfaceStack}
          <div className="relative flex-1 h-full bg-white dark:bg-gray-900 select-none overflow-hidden" aria-hidden="true">
            <div className="animate-pulse-slow max-w-2xl mx-auto px-10 pt-9 flex flex-col">
              <div className="h-6 w-2/5 rounded-md bg-black/[0.07] dark:bg-white/[0.09]" />
              <div className="h-3 w-1/4 rounded-full bg-black/[0.07] dark:bg-white/[0.09] mt-4" />
              <div className="h-3.5 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-7" />
              <div className="h-3.5 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-3.5" />
              <div className="h-3.5 w-3/4 rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-3.5" />
              <div className="h-3.5 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-6" />
              <div className="h-3.5 w-5/6 rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-3.5" />
              <div className="h-3.5 w-2/5 rounded-full bg-black/[0.06] dark:bg-white/[0.08] mt-3.5" />
            </div>
          </div>
        </>
      )
    }

    const supportsWebTabs = wbStoreApi.getState().supportsWebTabs
    const actions = [
      {
        key: 'new',
        icon: 'note_add',
        label: '新建笔记',
        shortcut: 'Ctrl+N',
        onClick: () => void createUntitledNote()
      },
      {
        key: 'open',
        icon: 'search',
        label: '打开文件',
        shortcut: 'Ctrl+O',
        onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
          const rect = e.currentTarget.getBoundingClientRect()
          setQuickOpenOpen(true, {
            left: rect.left,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width
          })
        }
      },
      // 编辑区网页标签入口：当前新标签页原位变成网页标签并显示起始页。
      // 仅 legacy 文档工作台开放；自由组合文件面板（supportsWebTabs=false）不出现。
      ...(supportsWebTabs && isVirtualNewTab
        ? [
            {
              key: 'web',
              icon: 'public',
              label: '打开网页',
              shortcut: '',
              onClick: () => {
                wbStoreApi.getState().openWebTab('', { replacePath: activeTabPath })
              }
            }
          ]
        : [])
    ]
    const emptyState = (
      <div className="relative flex-1 h-full flex flex-col items-center justify-center p-8 bg-white dark:bg-gray-900 select-none">
        <div className="flex flex-col items-center w-[224px] gap-2">
          <p className="text-body font-medium text-text-secondary/80 mb-2">
            {isVirtualNewTab ? '新标签页' : '未打开任何文档'}
          </p>
          {actions.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              className="group w-full h-10 px-3.5 rounded-xl border border-gray-200/80 dark:border-white/10 bg-gray-50/60 dark:bg-gray-800/50 hover:bg-blue-50/50 dark:hover:bg-primary-fill/10 hover:border-primary/35 text-body text-text-primary flex items-center justify-between transition-all duration-150"
            >
              <span className="flex items-center gap-2.5">
                <AppIcon
                  name={item.icon}
                  size={16}
                  className="text-text-secondary group-hover:text-primary transition-colors"
                />
                <span className="font-medium group-hover:text-primary transition-colors">
                  {item.label}
                </span>
              </span>
              <span className="text-caption text-text-secondary/50 group-hover:text-primary/70 transition-colors">
                {item.shortcut}
              </span>
            </button>
          ))}
        </div>
      </div>
    )
    return (
      <>
        {surfaceStack}
        {emptyState}
      </>
    )
  }

  return surfaceStack
}

export default memo(WorkbenchEditor)
