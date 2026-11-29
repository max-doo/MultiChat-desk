/**
 * customImage 自定义块 —— 契约表：content 'none' + props src/alt/title/attrs/angleSrc。
 *
 * 渲染语义移植自 Lexical 版 WorkbenchImageNode：
 * - 图片经 IPC 异步解析（本地路径 → workbench-file:// / dataUrl），
 *   加载中显示占位、失败显示红色虚线错误态；
 * - alt/title 属性还原到 img 标签；
 * - 路径标签（内嵌图片显示「内嵌图片」）。
 *
 * 本轮不迁移的交互（属 w6 波次，接口留档）：
 * - 灯箱（双击/空格/悬浮按钮）、右键菜单（查看大图/外部打开/资源管理器定位/复制地址/删除）；
 * - 接线建议：根元素的 data-mc-image-src / data-mc-image-alt / data-mc-image-title
 *   属性即为事件委托锚点，w6 可在编辑器容器上监听 dblclick/contextmenu 并按属性还原上下文。
 *
 * 键盘语义：无内容原子块，默认内核行为（选中后 Backspace 删块），显式空对象声明。
 */
import { useEffect, useState } from 'react'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { AppIcon } from '../../../icons/AppIcon'
import { classifyImageSource, resolveWorkbenchImageSource } from './imageSourceUtils'

export const customImageConfig = {
  type: 'customImage' as const,
  propSchema: {
    src: { default: '' },
    alt: { default: '' },
    title: { default: undefined, type: 'string' as const },
    attrs: { default: undefined, type: 'string' as const },
    angleSrc: { default: undefined, type: 'boolean' as const }
  },
  content: 'none' as const
}

export function CustomImageRender(props: ReactCustomBlockRenderProps<typeof customImageConfig>): JSX.Element {
  const src = props.block.props.src
  const alt = props.block.props.alt
  const title = props.block.props.title
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)

  const [thumb, setThumb] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)

  const sourceKind = classifyImageSource(src)

  // 请求图片源：http(s)/dataUrl 直接用，本地路径经 IPC 换可流式加载的 fileUrl
  useEffect(() => {
    let cancelled = false
    if (!src) {
      setThumb(null)
      setLoadError(false)
      return
    }
    if (sourceKind === 'local' && !workspacePath) return

    void resolveWorkbenchImageSource(workspacePath, activeFilePath, src).then((res) => {
      if (cancelled) return
      setThumb(res.url)
      setLoadError(res.error)
    })

    return () => {
      cancelled = true
    }
  }, [src, sourceKind, workspacePath, activeFilePath])

  return (
    <div
      className="group relative my-2 inline-block max-w-full"
      data-mc-image-src={src}
      data-mc-image-alt={alt}
      data-mc-image-title={title}
    >
      {loadError ? (
        <div className="flex select-none items-center gap-2 rounded-lg border border-dashed border-red-300 bg-red-50 px-4 py-3 text-body text-red-600 dark:border-red-700 dark:bg-red-950/30 dark:text-red-400">
          <AppIcon name="broken_image" size={19} />
          <span>图片加载失败: {src}</span>
        </div>
      ) : thumb ? (
        <img
          src={thumb}
          alt={alt}
          title={title}
          className="h-auto max-w-full cursor-default rounded-lg border border-black/10 shadow-sm dark:border-white/10"
          draggable={false}
        />
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-black/10 bg-black/5 px-4 py-6 text-body text-text-secondary dark:border-white/10 dark:bg-white/5">
          <AppIcon name="image" size={19} className="animate-pulse" />
          <span>加载中…</span>
        </div>
      )}

      {/* 路径标签（非交互）：w6 波次在此区域内重建悬停工具条（灯箱/外部打开按钮） */}
      <div className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-1 text-caption text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100 dark:bg-gray-900/80">
        <span className="max-w-[200px] truncate px-1 font-mono" title={src}>
          {sourceKind === 'data' ? '内嵌图片' : src}
        </span>
      </div>
    </div>
  )
}

export const customImageBlockSpec = createReactBlockSpec(customImageConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {},
  render: CustomImageRender
})
