// Agent 控制指针：browser-use「AI 正在操作浏览器面板」场景的光标演出图形。
//
// 设计要点：
// - 经典箭头光标（白芯黑边）保证指针语义与深浅底双向可读；
// - 右下叠加主色圆形徽章 + 机器人脸，与普通系统鼠标一眼区分这是 AI 在操作；
// - 热点（指针尖端）固定于 SVG 左上角 (0,0)：叠加层按换算后的 CSS 像素坐标直接
//   translate(x, y) 定位即可，无需额外偏移（坐标换算契约见
//   docs/agent/browser-use-impl-contract.md 第三节）。
//
// 使用形态：React 组件（Overlay 直接渲染）。文件名保持 .ts（契约指定），
// 内部用 createElement 书写；若未来需要把光标注入 webview 内部，
// 可另行导出字符串结构，本期契约未要求。
import { createElement, type CSSProperties } from 'react'

export type AgentCursorKind = 'move' | 'click' | 'type'

export interface AgentCursorProps {
  /** 光标纵向基准尺寸（箭头高度，px），含徽章的视觉高度约为其 1.4 倍 */
  size?: number
  /**
   * 动作语义：
   * - move：常态；
   * - click：涟漪反馈由 Overlay 在热点处另行播放，光标本体不变；
   * - type：机器人眨眼 + 徽章呼吸（呼吸动画由 Overlay 容器类驱动）。
   */
  kind?: AgentCursorKind
  className?: string
  style?: CSSProperties
}

/** SVG 内坐标系边长；热点即 (0,0)，整体视觉包围盒约 (0,0)-(40,44)。 */
const VIEWBOX_SIZE = 48

// 经典箭头路径（24 网格传统光标形状，原热点在 (1,1)，此处平移到 (0,0)）。
const ARROW_PATH =
  'M0 0.2 L0 21.4 L4.9 16.9 L8.1 23.5 L11.3 21.7 L8.1 15.1 L14.1 15.1 Z'

// 眨眼/呼吸样式只注入一次：类型输入态机器人眨眼。
const CURSOR_STYLE_CSS = `
.agent-cursor-badge {
  transform-box: view-box;
  transform-origin: 29px 32px;
}
.agent-cursor-typing .agent-cursor-badge {
  animation: agent-cursor-pulse-kf 1.1s ease-in-out infinite;
}
.agent-cursor-blink {
  transform-box: view-box;
  transform-origin: 29px 31px;
  animation: agent-cursor-blink-kf 0.9s ease-in-out infinite;
}
@keyframes agent-cursor-pulse-kf {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.09); }
}
@keyframes agent-cursor-blink-kf {
  0%, 76%, 100% { transform: scaleY(1); }
  86% { transform: scaleY(0.12); }
}
`

export function AgentCursor({ size = 30, kind = 'move', className, style }: AgentCursorProps): JSX.Element {
  const typing = kind === 'type'
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
      fill: 'none',
      className: typing
        ? `agent-cursor-typing${className ? ` ${className}` : ''}`
        : className,
      style: { overflow: 'visible', display: 'block', ...style },
      'aria-hidden': true
    },
    // 箭头本体：白色柔边托底（深底剥轮廓）+ 白芯 + 深色主描边
    createElement('path', {
      d: ARROW_PATH,
      fill: '#ffffff',
      stroke: 'rgba(255, 255, 255, 0.95)',
      strokeWidth: 4.6,
      strokeLinejoin: 'round'
    }),
    createElement('path', {
      d: ARROW_PATH,
      fill: '#ffffff',
      stroke: '#262626',
      strokeWidth: 1.9,
      strokeLinejoin: 'round'
    }),
    // AI 徽章：主色圆牌 + 机器人脸
    createElement(
      'g',
      { className: 'agent-cursor-badge' },
      // 白色托底外圈：任何底色上把徽章轮廓剥出来
      createElement('circle', { cx: 29, cy: 32, r: 11.8, fill: '#ffffff' }),
      createElement('circle', {
        cx: 29,
        cy: 32,
        r: 9.8,
        fill: '#3b82f6',
        stroke: '#1d4ed8',
        strokeWidth: 1
      }),
      createElement(
        'g',
        { className: typing ? 'agent-cursor-blink' : undefined },
        // 天线
        createElement('circle', { cx: 29, cy: 24.9, r: 0.9, fill: '#ffffff' }),
        // 脸（圆角矩形）
        createElement('rect', {
          x: 24.4,
          y: 27.4,
          width: 9.2,
          height: 7.2,
          rx: 2.2,
          fill: '#ffffff'
        }),
        // 双眼
        createElement('rect', { x: 26.7, y: 29.7, width: 1.7, height: 2.3, rx: 0.85, fill: '#1d4ed8' }),
        createElement('rect', { x: 29.7, y: 29.7, width: 1.7, height: 2.3, rx: 0.85, fill: '#1d4ed8' }),
        // 嘴
        createElement('path', {
          d: 'M27.5 33.3 h3',
          stroke: '#1d4ed8',
          strokeWidth: 0.9,
          strokeLinecap: 'round'
        })
      )
    ),
    createElement('style', null, CURSOR_STYLE_CSS)
  )
}

export default AgentCursor
