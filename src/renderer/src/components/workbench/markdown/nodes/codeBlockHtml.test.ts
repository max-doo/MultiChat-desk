/**
 * HTML 代码块内嵌预览纯函数、调度器算法与 IR/高亮往返单测（Node headless）。
 */
import { describe, expect, it } from 'vitest'
import {
  buildHtmlPreviewDocument,
  computeHtmlPreviewStageHeight,
  HTML_EMBED_DEFAULT_HEIGHT,
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_FOLD_MAX_HEIGHT,
  HTML_PREVIEW_MAX_CHARS,
  HTML_PREVIEW_MAX_EXPANDED_HEIGHT,
  HTML_PREVIEW_MESSAGE_SOURCE,
  HTML_PREVIEW_MIN_HEIGHT,
  isFullHtmlDocument,
  isHtmlLanguage,
  isHtmlSourceOversized,
  normalizeHtmlSource,
  parseHtmlPreviewMessage
} from '../../htmlPreview/htmlPreviewUtils'
import {
  computeHtmlPreviewActivations,
  type HtmlPreviewCandidate
} from '../../htmlPreview/htmlPreviewScheduler'
import { parseMarkdownToIr } from '../core/irParse'
import { serializeIrBlock } from '../core/irSerialize'
import { normalizePrismLanguage } from '../plugins/codeHighlight'

describe('htmlPreviewUtils pure helpers', () => {
  it('isHtmlLanguage 仅识别 html / htm（忽略大小写与空白），排除 xml / svg / markup', () => {
    expect(isHtmlLanguage('html')).toBe(true)
    expect(isHtmlLanguage('HTML')).toBe(true)
    expect(isHtmlLanguage('  htm  ')).toBe(true)
    expect(isHtmlLanguage('HTM')).toBe(true)

    expect(isHtmlLanguage('xml')).toBe(false)
    expect(isHtmlLanguage('svg')).toBe(false)
    expect(isHtmlLanguage('markup')).toBe(false)
    expect(isHtmlLanguage('mermaid')).toBe(false)
    expect(isHtmlLanguage('')).toBe(false)
    expect(isHtmlLanguage(null)).toBe(false)
    expect(isHtmlLanguage(undefined)).toBe(false)
  })

  it('normalizeHtmlSource 规范化 CRLF/CR 并裁剪首尾空白', () => {
    expect(normalizeHtmlSource('  <div>\r\n  <span>hi</span>\r</div>  ')).toBe('<div>\n  <span>hi</span>\n</div>')
    expect(normalizeHtmlSource('  \r\n  ')).toBe('')
  })

  it('isFullHtmlDocument 准确区分完整文档与 HTML 片段', () => {
    expect(isFullHtmlDocument('<!DOCTYPE html><html><body>hi</body></html>')).toBe(true)
    expect(isFullHtmlDocument('<html lang="zh"><div>hi</div></html>')).toBe(true)
    expect(isFullHtmlDocument('<head><style>body{}</style></head>')).toBe(true)
    expect(isFullHtmlDocument('<body><p>text</p></body>')).toBe(true)

    expect(isFullHtmlDocument('<div class="card"><h2>标题</h2></div>')).toBe(false)
    expect(isFullHtmlDocument('<button onclick="alert(1)">点我</button>')).toBe(false)
  })

  it('isHtmlSourceOversized 在 512 KiB 边界判定', () => {
    expect(isHtmlSourceOversized('a'.repeat(HTML_PREVIEW_MAX_CHARS))).toBe(false)
    expect(isHtmlSourceOversized('a'.repeat(HTML_PREVIEW_MAX_CHARS + 1))).toBe(true)
  })

  it('computeHtmlPreviewStageHeight 处理 fit / outer / inner 三种滚动模式与折叠阈值', () => {
    expect(computeHtmlPreviewStageHeight(null, true)).toEqual({
      height: HTML_PREVIEW_DEFAULT_HEIGHT,
      frameHeight: HTML_PREVIEW_DEFAULT_HEIGHT,
      scrollMode: 'fit',
      foldable: false,
      scrollable: false
    })
    expect(computeHtmlPreviewStageHeight(null, true, HTML_EMBED_DEFAULT_HEIGHT)).toEqual({
      height: HTML_EMBED_DEFAULT_HEIGHT,
      frameHeight: HTML_EMBED_DEFAULT_HEIGHT,
      scrollMode: 'fit',
      foldable: false,
      scrollable: false
    })
    expect(computeHtmlPreviewStageHeight(24, true)).toEqual({
      height: HTML_PREVIEW_MIN_HEIGHT,
      frameHeight: HTML_PREVIEW_MIN_HEIGHT,
      scrollMode: 'fit',
      foldable: false,
      scrollable: false
    })
    expect(computeHtmlPreviewStageHeight(320, true)).toEqual({
      height: 320,
      frameHeight: 320,
      scrollMode: 'fit',
      foldable: false,
      scrollable: false
    })
    // 480 < measured <= 2400：折叠态走外层容器滚动（iframe 按完整内容高度渲染，不依赖内部滚动条）
    expect(computeHtmlPreviewStageHeight(720, true)).toEqual({
      height: HTML_PREVIEW_FOLD_MAX_HEIGHT,
      frameHeight: 722,
      scrollMode: 'outer',
      foldable: true,
      scrollable: true
    })
    expect(computeHtmlPreviewStageHeight(720, false)).toEqual({
      height: 722,
      frameHeight: 722,
      scrollMode: 'fit',
      foldable: true,
      scrollable: false
    })
    // measured > 2400：走单层 iframe 内部滚动，避免超长 GPU 瓦片与双层滚动条
    expect(computeHtmlPreviewStageHeight(3000, true)).toEqual({
      height: HTML_PREVIEW_FOLD_MAX_HEIGHT,
      frameHeight: HTML_PREVIEW_FOLD_MAX_HEIGHT,
      scrollMode: 'inner',
      foldable: true,
      scrollable: true
    })
    expect(computeHtmlPreviewStageHeight(3000, false)).toEqual({
      height: HTML_PREVIEW_MAX_EXPANDED_HEIGHT,
      frameHeight: HTML_PREVIEW_MAX_EXPANDED_HEIGHT,
      scrollMode: 'inner',
      foldable: true,
      scrollable: true
    })
  })

  it('buildHtmlPreviewDocument 为 HTML 片段包装宿主主题外壳与桥接脚本', () => {
    const lightDoc = buildHtmlPreviewDocument('<div class="box">Hello</div>', {
      frameId: 'f1',
      theme: 'light'
    })
    expect(lightDoc).toContain('<!doctype html>')
    expect(lightDoc).toContain('color-scheme:light;color:#262626')
    expect(lightDoc).toContain('<div class="box">Hello</div>')
    expect(lightDoc).toContain('data-mc-html-bridge="1"')
    expect(lightDoc).toContain('"f1"')
    expect(lightDoc).toContain('ResizeObserver')
    expect(lightDoc).toContain('::-webkit-scrollbar')
    expect(lightDoc).toContain('--mc-scrollbar-thumb:rgba(31, 31, 31, 0.15)')

    const darkDoc = buildHtmlPreviewDocument('<p>Dark</p>', {
      frameId: 'f2',
      theme: 'dark'
    })
    expect(darkDoc).toContain('color-scheme:dark;color:#e5e5e5')
    expect(darkDoc).toContain('--mc-scrollbar-thumb:rgba(214, 228, 255, 0.14)')

    const noAutoResizeDoc = buildHtmlPreviewDocument('<p>Modal</p>', {
      frameId: 'f3',
      theme: 'light',
      autoResize: false
    })
    expect(noAutoResizeDoc).toContain('data-mc-html-bridge="1"')
    expect(noAutoResizeDoc).not.toContain('ResizeObserver')
  })

  it('buildHtmlPreviewDocument 为完整 HTML 文档在 head 前部注入浅色兜底并保留作者覆盖权', () => {
    const full = '<!DOCTYPE html><html><head><title>Demo</title><style>body{background:#111;color:#fff;}</style></head><body><h1>Hi</h1></body></html>'
    const built = buildHtmlPreviewDocument(full, {
      frameId: 'full-1',
      theme: 'dark'
    })
    const resetIdx = built.indexOf('data-mc-html-reset="1"')
    const authorStyleIdx = built.indexOf('<style>body{background:#111;color:#fff;}</style>')
    const scrollbarIdx = built.indexOf('data-mc-iframe-scrollbar="1"')
    const bridgeIdx = built.indexOf('data-mc-html-bridge="1"')
    const bodyCloseIdx = built.lastIndexOf('</body>')

    expect(resetIdx).toBeGreaterThan(-1)
    expect(resetIdx).toBeLessThan(authorStyleIdx)
    expect(scrollbarIdx).toBeGreaterThan(authorStyleIdx)
    expect(built).toContain('--mc-scrollbar-thumb:rgba(31, 31, 31, 0.15)')
    expect(bridgeIdx).toBeGreaterThan(-1)
    expect(bridgeIdx).toBeLessThan(bodyCloseIdx)
  })

  it('parseHtmlPreviewMessage 严格校验载荷来源、类型与高度范围', () => {
    expect(
      parseHtmlPreviewMessage({
        source: HTML_PREVIEW_MESSAGE_SOURCE,
        frameId: 'frame-1',
        type: 'resize',
        height: 240.2
      })
    ).toEqual({
      frameId: 'frame-1',
      type: 'resize',
      height: 241
    })

    expect(parseHtmlPreviewMessage(null)).toBeNull()
    expect(parseHtmlPreviewMessage({ source: 'other', frameId: 'f', type: 'resize', height: 100 })).toBeNull()
    expect(parseHtmlPreviewMessage({ source: HTML_PREVIEW_MESSAGE_SOURCE, frameId: '', type: 'resize', height: 100 })).toBeNull()
    expect(parseHtmlPreviewMessage({ source: HTML_PREVIEW_MESSAGE_SOURCE, frameId: 'f', type: 'click', height: 100 })).toBeNull()
    expect(parseHtmlPreviewMessage({ source: HTML_PREVIEW_MESSAGE_SOURCE, frameId: 'f', type: 'resize', height: 0 })).toBeNull()
    expect(parseHtmlPreviewMessage({ source: HTML_PREVIEW_MESSAGE_SOURCE, frameId: 'f', type: 'resize', height: Number.NaN })).toBeNull()
    expect(parseHtmlPreviewMessage({ source: HTML_PREVIEW_MESSAGE_SOURCE, frameId: 'f', type: 'resize', height: 200_000 })).toBeNull()
  })
})

describe('htmlPreviewScheduler computeHtmlPreviewActivations', () => {
  function makeCandidate(overrides: Partial<HtmlPreviewCandidate> & { frameId: string }): HtmlPreviewCandidate {
    return {
      top: 100,
      bottom: 300,
      height: 200,
      isCurrentlyMounted: false,
      isActiveSurface: true,
      ...overrides
    }
  }

  it('非激活 tab（isActiveSurface=false）或零高度容器立即卸载', () => {
    const res = computeHtmlPreviewActivations(
      [
        makeCandidate({ frameId: 'inactive', isCurrentlyMounted: true, isActiveSurface: false }),
        makeCandidate({ frameId: 'hidden', isCurrentlyMounted: true, height: 0 })
      ],
      { viewportHeight: 800 }
    )
    expect(res.nextMountedIds.size).toBe(0)
    expect(res.hasMorePending).toBe(false)
  })

  it('迟滞窗口：未挂载块需进入 ±0.5 屏才挂载，已挂载块保留至 ±1.5 屏', () => {
    // vh = 800: mountZone [-400, 1200], keepZone [-1200, 2000]
    const candidates: HtmlPreviewCandidate[] = [
      // 在 1300..1500（处于 keepZone 内但超出 mountZone）
      makeCandidate({ frameId: 'already-mounted-keep', top: 1300, bottom: 1500, isCurrentlyMounted: true }),
      makeCandidate({ frameId: 'unmounted-wait', top: 1300, bottom: 1500, isCurrentlyMounted: false }),
      // 超过 keepZone（> 2000）应卸载
      makeCandidate({ frameId: 'far-unmount', top: 2100, bottom: 2300, isCurrentlyMounted: true }),
      // 进入 mountZone
      makeCandidate({ frameId: 'in-mount', top: 200, bottom: 400, isCurrentlyMounted: false })
    ]
    const res = computeHtmlPreviewActivations(candidates, { viewportHeight: 800 })
    expect(res.nextMountedIds.has('already-mounted-keep')).toBe(true)
    expect(res.nextMountedIds.has('unmounted-wait')).toBe(false)
    expect(res.nextMountedIds.has('far-unmount')).toBe(false)
    expect(res.nextMountedIds.has('in-mount')).toBe(true)
  })

  it('超出 maxActive 时保留距离视口中心最近的候选', () => {
    const candidates: HtmlPreviewCandidate[] = Array.from({ length: 8 }, (_, idx) =>
      makeCandidate({
        frameId: `f-${idx}`,
        // vh=1000, center=500; idx=0 在 0..100 (dist 450), idx=4 在 400..500 (dist 50)
        top: idx * 100,
        bottom: idx * 100 + 100,
        isCurrentlyMounted: true
      })
    )
    const res = computeHtmlPreviewActivations(candidates, {
      viewportHeight: 1000,
      maxActive: 6
    })
    expect(res.nextMountedIds.size).toBe(6)
    // 最远的 f-0（dist 450）与 f-7（dist 250? wait: idx=7 center=750 dist=250, idx=1 center=150 dist=350）被淘汰
    expect(res.nextMountedIds.has('f-0')).toBe(false)
    expect(res.nextMountedIds.has('f-1')).toBe(false)
    expect(res.nextMountedIds.has('f-4')).toBe(true)
    expect(res.nextMountedIds.has('f-5')).toBe(true)
  })

  it('单帧新挂载受 maxNewMountsPerTick 限制并标记 hasMorePending', () => {
    const candidates: HtmlPreviewCandidate[] = [
      makeCandidate({ frameId: 'a', top: 350, bottom: 450, isCurrentlyMounted: false }),
      makeCandidate({ frameId: 'b', top: 200, bottom: 300, isCurrentlyMounted: false }),
      makeCandidate({ frameId: 'c', top: 50, bottom: 150, isCurrentlyMounted: false }),
      makeCandidate({ frameId: 'already', top: 600, bottom: 700, isCurrentlyMounted: true })
    ]
    const tick1 = computeHtmlPreviewActivations(candidates, {
      viewportHeight: 800,
      maxActive: 6,
      maxNewMountsPerTick: 2
    })
    // already 保持挂载，新挂距离 center=400 最近的 a 与 b，c 留待下一帧
    expect(tick1.nextMountedIds).toEqual(new Set(['already', 'a', 'b']))
    expect(tick1.hasMorePending).toBe(true)
  })
})

describe('HTML fenced codeBlock IR 与 Prism 往返保真', () => {
  it('```html 围栏经 parseMarkdownToIr -> serializeIrBlock 逐字节保真', () => {
    const markdown = '```html\n<div class="card">Hello</div>\n```'
    const parsed = parseMarkdownToIr(markdown)
    expect(parsed.blocks.length).toBe(1)
    expect(parsed.blocks[0].kind).toBe('codeBlock')
    if (parsed.blocks[0].kind === 'codeBlock') {
      expect(parsed.blocks[0].language).toBe('html')
    }
    expect(serializeIrBlock(parsed.blocks[0])).toBe(markdown)
  })

  it('Prism normalizePrismLanguage 将 html 与 htm 归一为 markup', () => {
    expect(normalizePrismLanguage('html')).toBe('markup')
    expect(normalizePrismLanguage('htm')).toBe('markup')
  })
})
