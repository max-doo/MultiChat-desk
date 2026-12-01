/**
 * Browser-use 感知内核：DOM 序列化注入脚本。
 *
 * 以 scripts/spike-browser-use/lib/extract-dom-injected.js（实测验证过的 spike 基线）
 * 进化而来，输出 llmText 格式与 spike 兼容（[N]<tag ...>），相对 spike 的增量：
 * - xpath 双索引：每个可交互元素记录 index + xpath + scopePath（iframe/shadow 嵌套链），
 *   供动作层在元素 detach 后按 xpath 逐级重定位（browser-use-design.md 4.3-4）。
 * - shadow DOM 穿透：递归进入 shadowRoot（延续 webviewScripts.ts 的穿透经验）。
 * - 同源 iframe 穿透：递归时按 frame 相对顶层视口的偏移累加坐标，
 *   元素 x/y 统一输出为顶层视口 CSS 坐标系；跨域 iframe 输出占位标注。
 * - token 三道闸：视口（当前页带）内元素全量输出、页带外只列交互元素一行摘要、
 *   单节点文本 80 字符截断；总量超 MAX_TOTAL_CHARS 且文档可分页时按视口高分页，
 *   返回 page/totalPages，调用方以 opts.page 翻页。
 * - 可交互元素打标 data-browseruse-idx（每次提取开头清理旧标记）。
 *
 * 脚本本体是页面内纯 JS，与宿主仓库版本无关；以字符串导出，
 * 由 BrowserUseService 通过 webContents.executeJavaScript / debugger evaluate 注入。
 * 注意：模板串使用 String.raw，内部代码不得出现反引号与 ${ 序列。
 */

import type { SerializerOptions } from './serializerTypes'

export const SERIALIZER_MAX_TOTAL_CHARS = 16000
export const SERIALIZER_MAX_TEXT_PER_NODE = 80
export const SERIALIZER_MAX_NODES = 8000

/**
 * 注入脚本源码：一个函数声明文本，用 `(${DOM_SERIALIZER_SCRIPT})(opts)` 包装后执行。
 * 见 buildSerializerExpression。
 */
export const DOM_SERIALIZER_SCRIPT = String.raw`
function serializeDomForBrowserUse(opts) {
  var options = opts || {}
  var requestedPage = typeof options.page === 'number' && options.page >= 1 ? Math.floor(options.page) : 1

  var INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'textarea', 'select', 'option', 'summary', 'label'])
  var INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'textbox', 'combobox', 'listbox', 'searchbox', 'slider', 'spinbutton'])
  var SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'meta', 'link', 'head', 'title'])
  var MAX_NODES = 8000
  var MAX_TEXT_PER_NODE = 80
  var MAX_TOTAL_CHARS = 16000
  var MAX_DEPTH = 100
  var MARK_ATTR = 'data-browseruse-idx'

  var topScrollY = window.scrollY || window.pageYOffset || 0
  var viewportW = window.innerWidth
  var viewportH = window.innerHeight

  // 清理上一次提取遗留的打标，避免动作层误用过期序号
  function cleanupMarks(rootNode) {
    try {
      var doc = rootNode
      var walker = doc.createTreeWalker(doc, 1)
      var current = walker.currentNode
      while (current) {
        if (current.nodeType === 1) {
          if (current.hasAttribute && current.hasAttribute(MARK_ATTR)) current.removeAttribute(MARK_ATTR)
          if (current.shadowRoot) cleanupMarks(current.shadowRoot)
          var tag = current.tagName ? current.tagName.toLowerCase() : ''
          if ((tag === 'iframe' || tag === 'frame') && current.contentDocument) {
            try { cleanupMarks(current.contentDocument) } catch (e) { /* cross-origin */ }
          }
        }
        current = walker.nextNode()
      }
    } catch (e) { /* 清理失败不阻断提取 */ }
  }

  function isHidden(el) {
    var win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window
    var style = win.getComputedStyle(el)
    if (style.display === 'none') return true
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return true
    if (parseFloat(style.opacity) === 0) return true
    // display:contents 的元素不产生盒子，几何尺寸为 0 但子节点照常渲染，必须按透明容器放行
    if (style.display === 'contents') return false
    var rect = el.getBoundingClientRect()
    return !(rect.width > 0 && rect.height > 0)
  }

  function interactiveness(el) {
    var tag = el.tagName.toLowerCase()
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === 'input' && el.type === 'hidden') return null
      if (tag === 'label' && !el.control) return null
      return 'tag'
    }
    var role = el.getAttribute('role')
    if (role && INTERACTIVE_ROLES.has(role)) return 'role'
    if (el.getAttribute('contenteditable') === 'true') return 'contenteditable'
    if (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1') return 'tabindex'
    if (el.onclick || el.getAttribute('onclick')) return 'onclick'
    return null
  }

  function elementLabel(el) {
    var tag = el.tagName.toLowerCase()
    var parts = []
    var aria = el.getAttribute('aria-label')
    var placeholder = el.getAttribute('placeholder')
    var type = el.getAttribute('type')
    if (type && (tag === 'input' || tag === 'button')) parts.push('type="' + type + '"')
    if (aria) parts.push('aria="' + aria.slice(0, 60) + '"')
    if (placeholder) parts.push('ph="' + placeholder.slice(0, 60) + '"')
    var ownText = Array.prototype.slice.call(el.childNodes)
      .filter(function (n) { return n.nodeType === 3 })
      .map(function (n) { return (n.textContent || '').trim() })
      .filter(Boolean)
      .join(' ')
    if (ownText) parts.push(ownText.slice(0, MAX_TEXT_PER_NODE))
    if (!ownText && el.childElementCount > 0 && el.innerText) {
      var t = el.innerText.trim().replace(/\s+/g, ' ')
      if (t && t.length <= MAX_TEXT_PER_NODE) parts.push(t)
    }
    return '<' + tag + (parts.length ? ' ' + parts.join(' ') : '') + '>'
  }

  // xpath 在「末端上下文」（顶层文档 / shadowRoot / iframe contentDocument）内求值；
  // 跨越 iframe/shadow 的完整定位链见元素元数据 scopePath
  function buildXpath(el) {
    var segments = []
    var cur = el
    while (cur && cur.nodeType === 1) {
      var tag = cur.tagName.toLowerCase()
      var parent = cur.parentNode
      if (!parent) {
        segments.unshift(tag)
        break
      }
      var sameTagCount = 0
      var position = 0
      var kids = parent.children || []
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].tagName && kids[i].tagName.toLowerCase() === tag) {
          sameTagCount++
          if (kids[i] === cur) position = sameTagCount
        }
      }
      segments.unshift(sameTagCount > 1 ? tag + '[' + position + ']' : tag)
      // parent 是 document(9) 或 shadow root(11) 时到达本上下文顶端
      if (parent.nodeType !== 1) break
      cur = parent
    }
    return '/' + segments.join('/')
  }

  function textNodeRect(node) {
    try {
      var range = node.ownerDocument.createRange()
      range.selectNodeContents(node)
      return range.getBoundingClientRect()
    } catch (e) {
      return null
    }
  }

  function makeIndent(depth) {
    var s = ''
    for (var i = 0; i < depth; i++) s += '  '
    return s
  }

  function extract(bandTop, bandBottom, markElements) {
    var elements = []
    var lines = []
    var visited = 0
    var truncated = false
    var outOfBandInteractiveCount = 0

    function walkNode(node, depth, insideInteractive, ctx) {
      if (visited >= MAX_NODES) { truncated = true; return }
      if (depth > MAX_DEPTH) return
      if (node.nodeType === 3) {
        if (insideInteractive) return
        var text = (node.textContent || '').trim()
        if (!text) return
        // 文本节点无几何信息，用 Range 实测；测不出（零尺寸）时按页带内处理，宁多不漏
        var tr = textNodeRect(node)
        if (tr && (tr.width > 0 || tr.height > 0)) {
          var tTop = tr.top + ctx.offsetY + topScrollY
          var tBottom = tr.bottom + ctx.offsetY + topScrollY
          if (tBottom < bandTop || tTop >= bandBottom) return
        }
        lines.push(makeIndent(depth) + text.slice(0, MAX_TEXT_PER_NODE))
        return
      }
      if (node.nodeType !== 1) return
      visited++
      var el = node
      var tag = el.tagName.toLowerCase()
      if (SKIP_TAGS.has(tag)) return
      if (el.getAttribute('aria-hidden') === 'true') return
      if (isHidden(el)) return

      var indent = makeIndent(depth)

      if (tag === 'iframe' || tag === 'frame') {
        var srcAttr = el.getAttribute('src') || ''
        var srcLabel = (srcAttr || 'srcdoc').slice(0, 60)
        var childDoc = null
        try { childDoc = el.contentDocument } catch (e) { childDoc = null }
        if (childDoc && childDoc.body) {
          var frect = el.getBoundingClientRect()
          lines.push(indent + '[iframe ' + srcLabel + ']')
          var hop = {
            type: 'iframe',
            xpath: buildXpath(el),
            frameX: Math.round(frect.left + ctx.offsetX),
            frameY: Math.round(frect.top + ctx.offsetY)
          }
          var childCtx = {
            offsetX: ctx.offsetX + frect.left + (el.clientLeft || 0),
            offsetY: ctx.offsetY + frect.top + (el.clientTop || 0),
            scopePath: ctx.scopePath.concat([hop])
          }
          walkChildren(childDoc.body, depth + 1, false, childCtx)
        } else {
          lines.push(indent + '[iframe cross-origin ' + srcLabel + ']')
        }
        return
      }

      var kind = interactiveness(el)
      var rect = el.getBoundingClientRect()
      var vx = rect.left + ctx.offsetX
      var vy = rect.top + ctx.offsetY
      var docTop = vy + topScrollY
      var docBottom = rect.bottom + ctx.offsetY + topScrollY
      var zeroSize = !(rect.width > 0 && rect.height > 0)
      var inBand = zeroSize ? true : (docBottom >= bandTop && docTop < bandBottom)

      if (kind) {
        var idx = elements.length
        var meta = {
          index: idx,
          tag: tag,
          kind: kind,
          x: Math.round(vx + rect.width / 2),
          y: Math.round(vy + rect.height / 2),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          inViewport: (rect.bottom + ctx.offsetY) > 0 && vy < viewportH && (rect.right + ctx.offsetX) > 0 && vx < viewportW,
          xpath: buildXpath(el),
          scopePath: ctx.scopePath
        }
        var ariaLabel = el.getAttribute('aria-label')
        if (ariaLabel) meta.ariaLabel = ariaLabel.slice(0, 120)
        // 元素可见文本（不入 llmText，不计 token）：审批语义分类的事实输入——
        // 中文站点的「支付/发布/删除」几乎都写在按钮文本而非 aria-label。
        // input/textarea 类元素用 value/placeholder，其余用直接文本内容。
        var rawText = ''
        if (tag === 'input' || tag === 'textarea') {
          rawText = el.getAttribute('value') || el.getAttribute('placeholder') || ''
        } else {
          rawText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ')
        }
        if (rawText) meta.text = rawText.trim().slice(0, 40)
        if (tag === 'a') {
          var href = el.getAttribute('href')
          if (href) meta.href = href.slice(0, 200)
        }
        elements.push(meta)
        if (markElements) el.setAttribute(MARK_ATTR, String(idx))
        lines.push(indent + '[' + idx + ']' + elementLabel(el))
        if (!inBand) outOfBandInteractiveCount++
      }

      if (el.shadowRoot) {
        lines.push(indent + '[shadow-root]')
        var shadowHop = { type: 'shadow', xpath: buildXpath(el), frameX: 0, frameY: 0 }
        var shadowCtx = {
          offsetX: ctx.offsetX,
          offsetY: ctx.offsetY,
          scopePath: ctx.scopePath.concat([shadowHop])
        }
        walkChildren(el.shadowRoot, depth + 1, false, shadowCtx)
      }
      walkChildren(el, depth, insideInteractive || Boolean(kind), ctx)
    }

    function walkChildren(parent, depth, insideInteractive, ctx) {
      var children = parent.childNodes
      for (var i = 0; i < children.length; i++) {
        if (visited >= MAX_NODES) { truncated = true; return }
        walkNode(children[i], depth, insideInteractive, ctx)
      }
    }

    var rootEl = document.body || document.documentElement
    if (rootEl) {
      walkChildren(rootEl, 0, false, { offsetX: 0, offsetY: 0, scopePath: [] })
    }

    return {
      elements: elements,
      llmText: lines.join('\n'),
      visited: visited,
      truncated: truncated,
      outOfBandInteractiveCount: outOfBandInteractiveCount
    }
  }

  function computeDocHeight() {
    var h = 0
    if (document.documentElement) h = Math.max(h, document.documentElement.scrollHeight)
    if (document.body) h = Math.max(h, document.body.scrollHeight)
    return h
  }

  var startedAt = Date.now()
  cleanupMarks(document)

  // 第一遍：以当前视口为页带提取，同时完成元素打标。
  // 页带只影响文本行的取舍，交互元素索引与页带无关（全量索引、页带外一行摘要），
  // 因此两遍提取的序号分配完全一致，第一遍的打标对最终结果有效。
  var first = extract(topScrollY, topScrollY + viewportH, true)

  var docHeight = computeDocHeight()
  var page = 1
  var totalPages = 1
  var paginated = false
  var finalResult = first

  if (first.llmText.length > MAX_TOTAL_CHARS && docHeight > viewportH) {
    paginated = true
    totalPages = Math.max(1, Math.ceil(docHeight / viewportH))
    page = Math.min(Math.max(1, requestedPage), totalPages)
    var bandTop = (page - 1) * viewportH
    finalResult = extract(bandTop, bandTop + viewportH, false)
  }

  var llmText = finalResult.llmText
  return {
    url: location.href,
    title: document.title,
    page: page,
    totalPages: totalPages,
    viewport: { width: viewportW, height: viewportH, scrollY: Math.round(topScrollY), docHeight: docHeight },
    stats: {
      nodesVisited: finalResult.visited,
      interactiveCount: finalResult.elements.length,
      outOfBandInteractiveCount: finalResult.outOfBandInteractiveCount,
      llmTextChars: llmText.length,
      approxTokens: Math.ceil(llmText.length / 3.5),
      truncated: finalResult.truncated,
      paginated: paginated,
      overThreshold: llmText.length > MAX_TOTAL_CHARS,
      elapsedMs: Date.now() - startedAt
    },
    llmText: llmText,
    elements: finalResult.elements
  }
}
`

/**
 * xpath 重定位解析器（页面内执行）：把 SerializedElement 的 scopePath + xpath
 * 逐级解析回真实 DOM 节点，解析规则与 buildXpath 严格互逆（手工逐段下降，
 * 不依赖 document.evaluate 对 shadowRoot/绝对路径的实现差异）。
 * 返回命中元素或 null。该函数体不独立 evaluate——DOM 节点无法跨进程回传；
 * 消费方式是把 SCOPE_RESOLVER_SCRIPT 内联进更大的动作脚本
 * （如 click/type 的注入脚本中先解析再操作），W2 动作层在元素 detach 后用它重定位。
 * w1-verify.mjs 用它做全元素 round-trip 断言。
 */
export const SCOPE_RESOLVER_SCRIPT = String.raw`
function resolveBrowserUseElement(meta) {
  function resolveIn(rootCtx, path) {
    var segs = String(path || '').split('/').filter(Boolean)
    var cur = rootCtx
    for (var s = 0; s < segs.length; s++) {
      var m = segs[s].match(/^([a-zA-Z0-9-]+)(?:\[(\d+)\])?$/)
      if (!m) return null
      var tag = m[1].toLowerCase()
      var pos = m[2] ? parseInt(m[2], 10) : 1
      var kids = cur && cur.children ? cur.children : []
      var count = 0
      var found = null
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i]
        if (k.tagName && k.tagName.toLowerCase() === tag) {
          count++
          if (count === pos) { found = k; break }
        }
      }
      if (!found) return null
      cur = found
    }
    return cur
  }
  var ctx = document
  var hops = (meta && meta.scopePath) || []
  for (var h = 0; h < hops.length; h++) {
    var hop = hops[h]
    var hopNode = resolveIn(ctx, hop.xpath)
    if (!hopNode) return null
    ctx = hop.type === 'iframe' ? hopNode.contentDocument : hopNode.shadowRoot
    if (!ctx) return null
  }
  return resolveIn(ctx, meta && meta.xpath)
}
`

/**
 * 组装可直接 evaluate 的表达式：`(${script})(${optionsJson})`。
 * BrowserUseService 用 webContents.executeJavaScript 或 debugger.send('Runtime.evaluate')
 * 执行该表达式，返回值即 DomSnapshot（snapshotId 由服务层分配后补入）。
 */
export function buildSerializerExpression(options: SerializerOptions = {}): string {
  return '(' + DOM_SERIALIZER_SCRIPT + ')(' + JSON.stringify(options) + ')'
}
