/**
 * EPUB 预览与轻度编辑隔离 iframe 运行时与 XHTML 纯函数。
 *
 * 预览/编辑 iframe 保持 `sandbox="allow-scripts"`，不开放 `allow-same-origin`。
 * 样式与脚本作为 `workbench-file://epub/<token>/...` 同源资产注入，通过
 * postMessage 与宿主组件通信。
 */
import {
  IFRAME_SCROLLBAR_CSS,
  IFRAME_SCROLLBAR_DARK_THUMB,
  IFRAME_SCROLLBAR_DARK_THUMB_HOVER,
  IFRAME_SCROLLBAR_LIGHT_THUMB,
  IFRAME_SCROLLBAR_LIGHT_THUMB_HOVER
} from './iframeScrollbar'

export const WORKBENCH_EPUB_HOST = 'epub'
export const WORKBENCH_EPUB_MODE_QUERY = 'epub-mode'
export const WORKBENCH_EPUB_ASSET_QUERY = 'epub-asset'
export const WORKBENCH_EPUB_READ_SOURCE = 'multideck-workbench-epub-read'
export const WORKBENCH_EPUB_EDIT_SOURCE = 'multideck-workbench-epub-edit'

export const WORKBENCH_EPUB_STYLE_ID = '__meb_style'
export const WORKBENCH_EPUB_SCRIPT_ID = '__meb_runtime'

export function buildEpubResourceUrl(
  sessionToken: string,
  zipEntryPath: string,
  query?: Record<string, string>
): string {
  const clean = zipEntryPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  const url = new URL(`workbench-file://${WORKBENCH_EPUB_HOST}/${encodeURIComponent(sessionToken)}/${clean}`)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value)
    }
  }
  return url.toString()
}

export function stripBookScripts(xhtml: string): string {
  return xhtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
}

const NON_VOID_HTML_TAGS =
  'title|a|div|span|p|h[1-6]|li|td|th|tr|tbody|thead|tfoot|section|article|aside|header|footer|nav|figure|figcaption|blockquote|pre|code|em|strong|i|b|u|sub|sup|small|label|dt|dd|caption|ul|ol|dl|style|textarea|iframe'
const SELF_CLOSING_NON_VOID_RE = new RegExp(
  `<(${NON_VOID_HTML_TAGS})\\b([^>]*?)\\s*\\/>`,
  'gi'
)
const SVG_OR_MATH_RE = /<(svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi

export function expandSelfClosingNonVoidHtmlTags(xhtml: string): string {
  const preserved: string[] = []
  const masked = xhtml.replace(SVG_OR_MATH_RE, (block) => {
    const token = `__MEB_FOREIGN_${preserved.length}__`
    preserved.push(block)
    return token
  })
  const expanded = masked.replace(SELF_CLOSING_NON_VOID_RE, '<$1$2></$1>')
  if (preserved.length === 0) return expanded
  return expanded.replace(/__MEB_FOREIGN_(\d+)__/g, (_m, idx: string) => preserved[Number(idx)] ?? '')
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function injectEpubBridgeAssets(
  xhtml: string,
  styleUrl: string,
  runtimeUrl: string,
  mode: 'read' | 'edit'
): string {
  const sanitized = expandSelfClosingNonVoidHtmlTags(stripBookScripts(xhtml))
  const linkTag = `<link id="${WORKBENCH_EPUB_STYLE_ID}" rel="stylesheet" type="text/css" href="${escapeXmlAttr(styleUrl)}" />`
  const scriptTag = `<script id="${WORKBENCH_EPUB_SCRIPT_ID}" src="${escapeXmlAttr(runtimeUrl)}"></script>`

  let result = sanitized
  if (/<\/head\s*>/i.test(result)) {
    result = result.replace(/<\/head\s*>/i, `${linkTag}\n</head>`)
  } else if (/<head\b[^>]*\/>/i.test(result)) {
    result = result.replace(/<head\b[^>]*\/>/i, `<head>${linkTag}</head>`)
  } else if (/<body\b/i.test(result)) {
    result = result.replace(/<body\b/i, `<head>${linkTag}</head>\n<body`)
  } else {
    result = `${linkTag}\n${result}`
  }

  if (/<\/body\s*>/i.test(result)) {
    result = result.replace(/<\/body\s*>/i, `${scriptTag}\n</body>`)
  } else if (/<\/html\s*>/i.test(result)) {
    result = result.replace(/<\/html\s*>/i, `${scriptTag}\n</html>`)
  } else {
    result = `${result}\n${scriptTag}`
  }

  if (mode === 'edit' && /<html\b/i.test(result) && !/data-meb-mode=/i.test(result)) {
    result = result.replace(/<html\b/i, '<html data-meb-mode="edit"')
  }
  return result
}

function stripRedundantBodyXmlns(bodyXhtml: string, originalXhtml: string): string {
  const htmlHasXhtmlNs = /<html\b[^>]*\bxmlns\s*=\s*["']http:\/\/www\.w3\.org\/1999\/xhtml["']/i.test(
    originalXhtml
  )
  if (!htmlHasXhtmlNs) return bodyXhtml
  return bodyXhtml.replace(
    /^(<body\b[^>]*?)\s+xmlns\s*=\s*["']http:\/\/www\.w3\.org\/1999\/xhtml["']/i,
    '$1'
  )
}

export function spliceBodyIntoXhtml(originalXhtml: string, serializedBodyXhtml: string): string {
  const cleanBody = stripRedundantBodyXmlns(serializedBodyXhtml.trim(), originalXhtml)
  const normalizedBody = /^<body\b/i.test(cleanBody) ? cleanBody : `<body>${cleanBody}</body>`

  const bodyPairRe = /<body\b[^>]*>[\s\S]*<\/body\s*>/i
  if (bodyPairRe.test(originalXhtml)) {
    return originalXhtml.replace(bodyPairRe, () => normalizedBody)
  }

  const selfClosingBodyRe = /<body\b[^>]*\/>/i
  if (selfClosingBodyRe.test(originalXhtml)) {
    return originalXhtml.replace(selfClosingBodyRe, () => normalizedBody)
  }

  if (/<\/html\s*>/i.test(originalXhtml)) {
    return originalXhtml.replace(/<\/html\s*>/i, () => `${normalizedBody}\n</html>`)
  }

  return (
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!DOCTYPE html>\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml">\n' +
    '<head><meta charset="utf-8" /><title></title></head>\n' +
    `${normalizedBody}\n` +
    '</html>\n'
  )
}

const SHARED_READER_CSS = `
:root {
  --meb-bg: #ffffff;
  --meb-fg: #262626;
  --meb-muted: #595959;
  --meb-link: #2563eb;
  --meb-border: #e5e7eb;
  --meb-code-bg: #f3f4f6;
  --mc-scrollbar-thumb: ${IFRAME_SCROLLBAR_LIGHT_THUMB};
  --mc-scrollbar-thumb-hover: ${IFRAME_SCROLLBAR_LIGHT_THUMB_HOVER};
  --meb-font-size: 17px;
  --meb-line-height: 1.75;
  --meb-max-width: 760px;
}
html[data-meb-surface="paper"] {
  --meb-bg: #ffffff;
  --meb-fg: #262626;
  --meb-muted: #595959;
  --meb-link: #2563eb;
  --meb-border: #e5e7eb;
  --meb-code-bg: #f3f4f6;
}
html[data-meb-surface="sepia"] {
  --meb-bg: #f7f1e3;
  --meb-fg: #3f3425;
  --meb-muted: #706452;
  --meb-link: #9a5b13;
  --meb-border: #d9cdb4;
  --meb-code-bg: #eee4cf;
}
html[data-meb-surface="green"] {
  --meb-bg: #eaf3ec;
  --meb-fg: #25352a;
  --meb-muted: #566c5b;
  --meb-link: #1e6f43;
  --meb-border: #c4d5c8;
  --meb-code-bg: #d6e3d8;
}
html[data-meb-surface="dark"] {
  --meb-bg: #16181e;
  --meb-fg: #e2e6ef;
  --meb-muted: #909aab;
  --meb-link: #60a5fa;
  --meb-border: #2c323f;
  --meb-code-bg: #101217;
  --mc-scrollbar-thumb: ${IFRAME_SCROLLBAR_DARK_THUMB};
  --mc-scrollbar-thumb-hover: ${IFRAME_SCROLLBAR_DARK_THUMB_HOVER};
}
${IFRAME_SCROLLBAR_CSS}
html {
  box-sizing: border-box;
  scroll-behavior: smooth;
}
html[data-meb-surface] {
  background-color: var(--meb-bg) !important;
}
html[data-meb-surface] body {
  background-color: var(--meb-bg) !important;
}
html[data-meb-adapt="1"] {
  color: var(--meb-fg) !important;
}
html[data-meb-adapt="1"] body {
  color: var(--meb-fg) !important;
  font-size: var(--meb-font-size) !important;
  line-height: var(--meb-line-height) !important;
  max-width: var(--meb-max-width) !important;
  margin: 0 auto !important;
  padding: 28px 36px 64px 36px !important;
  box-sizing: border-box !important;
  word-wrap: break-word;
  overflow-wrap: break-word;
}
html[data-meb-adapt="0"] body {
  margin: 0 auto;
  padding: 24px 32px 64px 32px;
  box-sizing: border-box;
  max-width: 960px;
}
html[data-meb-surface="dark"][data-meb-adapt="0"] {
  color: var(--meb-fg) !important;
}
html[data-meb-surface="dark"][data-meb-adapt="0"] body {
  color: var(--meb-fg) !important;
}
html[data-meb-surface="dark"][data-meb-adapt="0"] body :where(
  p,
  div,
  span,
  li,
  dt,
  dd,
  blockquote,
  td,
  th,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  strong,
  em,
  b,
  i,
  u,
  small,
  sup,
  sub
) {
  color: var(--meb-fg) !important;
}
html[data-meb-surface="dark"][data-meb-adapt="0"] a {
  color: var(--meb-link) !important;
}
html[data-meb-adapt="1"] body :where(p, div, span, li, dt, dd, blockquote, td, th, h1, h2, h3, h4, h5, h6) {
  color: inherit;
}
html[data-meb-adapt="1"] body :where(p, li, blockquote) {
  line-height: var(--meb-line-height);
}
html[data-meb-adapt="1"] a {
  color: var(--meb-link) !important;
}
html[data-meb-adapt="1"] pre,
html[data-meb-adapt="1"] code {
  background-color: var(--meb-code-bg);
}
html[data-meb-adapt="1"] blockquote {
  border-left: 3px solid var(--meb-border);
  padding-left: 1em;
  margin-left: 0;
  color: var(--meb-muted);
}
html[data-meb-adapt="1"] hr {
  border: 0;
  border-top: 1px solid var(--meb-border);
}
img, svg, video, canvas {
  max-width: 100% !important;
  height: auto !important;
}
table {
  max-width: 100%;
  border-collapse: collapse;
}
mark.__meb_search_hit {
  background: rgba(250, 204, 21, 0.42);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}
mark.__meb_search_hit.__meb_search_active {
  background: rgba(249, 115, 22, 0.72);
  color: #ffffff;
  outline: 2px solid rgba(249, 115, 22, 0.9);
}
`

export const WORKBENCH_EPUB_READER_STYLE = `${SHARED_READER_CSS}
body img {
  cursor: zoom-in;
}
`

export const WORKBENCH_EPUB_EDITOR_STYLE = `${SHARED_READER_CSS}
body[contenteditable="true"] {
  outline: none !important;
  min-height: calc(100vh - 96px);
  caret-color: var(--meb-link);
}
body[contenteditable="true"] :where(p, h1, h2, h3, h4, blockquote, li):focus {
  outline: none;
}
figure.epub-inserted-figure {
  margin: 1em 0;
  text-align: center;
}
figure.epub-inserted-figure img {
  max-width: 100%;
  height: auto;
}
`

export const WORKBENCH_EPUB_READER_RUNTIME = String.raw`
(function () {
  'use strict';
  var SOURCE = 'multideck-workbench-epub-read';
  var SURFACE_BG = { paper: '#ffffff', sepia: '#f7f1e3', green: '#eaf3ec', dark: '#16181e' };
  var SEARCH_MARK = '__meb_search_hit';
  var SEARCH_ACTIVE = '__meb_search_active';
  var scrollTimer = 0;

  function post(type, payload) {
    try {
      parent.postMessage(Object.assign({ source: SOURCE, type: type }, payload || {}), '*');
    } catch (e) {
      /* parent unavailable */
    }
  }

  function applyStyle(msg) {
    var root = document.documentElement;
    if (!root) return;
    if (msg.surface) root.setAttribute('data-meb-surface', String(msg.surface));
    root.setAttribute('data-meb-adapt', msg.useOriginalStyles ? '0' : '1');
    var surface = String(msg.surface || root.getAttribute('data-meb-surface') || 'paper');
    var surfaceBg = SURFACE_BG[surface] || SURFACE_BG.paper;
    root.style.setProperty('background-color', surfaceBg, 'important');
    if (document.body) {
      document.body.style.setProperty('background-color', surfaceBg, 'important');
      if (surface === 'dark' && msg.useOriginalStyles) {
        document.body.style.setProperty('color', '#e2e6ef', 'important');
      } else {
        document.body.style.removeProperty('color');
      }
    }
    if (typeof msg.fontSize === 'number') {
      root.style.setProperty('--meb-font-size', msg.fontSize + 'px');
    }
    if (typeof msg.lineHeight === 'number') {
      root.style.setProperty('--meb-line-height', String(msg.lineHeight));
    }
    var widthMap = { narrow: '640px', medium: '760px', wide: '940px' };
    if (msg.contentWidth && widthMap[msg.contentWidth]) {
      root.style.setProperty('--meb-max-width', widthMap[msg.contentWidth]);
    }
  }

  function currentScrollRatio() {
    var doc = document.documentElement;
    var body = document.body;
    var scrollTop = window.scrollY || (doc ? doc.scrollTop : 0) || (body ? body.scrollTop : 0) || 0;
    var scrollHeight = Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0);
    var clientHeight = window.innerHeight || (doc ? doc.clientHeight : 0) || 1;
    var maxScroll = Math.max(0, scrollHeight - clientHeight);
    if (maxScroll <= 0) return 0;
    return Math.min(1, Math.max(0, scrollTop / maxScroll));
  }

  function scrollToTarget(msg) {
    if (msg.fragment) {
      var frag = String(msg.fragment);
      var target = document.getElementById(frag);
      if (!target) {
        try {
          target = document.querySelector('[name="' + CSS.escape(frag) + '"]');
        } catch (e) {
          target = null;
        }
      }
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    if (typeof msg.ratio === 'number' && isFinite(msg.ratio)) {
      var doc = document.documentElement;
      var body = document.body;
      var scrollHeight = Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0);
      var clientHeight = window.innerHeight || (doc ? doc.clientHeight : 0) || 1;
      var maxScroll = Math.max(0, scrollHeight - clientHeight);
      window.scrollTo({ top: Math.round(Math.min(1, Math.max(0, msg.ratio)) * maxScroll), behavior: 'auto' });
    }
  }

  function clearSearch() {
    var marks = document.querySelectorAll('mark.' + SEARCH_MARK);
    var parents = new Set();
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      var parent = mark.parentNode;
      if (!parent) continue;
      parents.add(parent);
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    }
    parents.forEach(function (p) {
      if (typeof p.normalize === 'function') p.normalize();
    });
  }

  function highlightSearch(query, activeIndex) {
    clearSearch();
    var q = String(query || '').trim();
    if (!q || !document.body) {
      post('search-count', { count: 0 });
      return;
    }
    var lowerQ = q.toLowerCase();
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        var tag = p.tagName ? p.tagName.toLowerCase() : '';
        if (tag === 'script' || tag === 'style' || tag === 'noscript') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    var current;
    while ((current = walker.nextNode())) {
      nodes.push(current);
    }
    var allMarks = [];
    for (var i = 0; i < nodes.length; i++) {
      var textNode = nodes[i];
      var text = textNode.nodeValue || '';
      var lowerText = text.toLowerCase();
      var pos = lowerText.indexOf(lowerQ);
      if (pos === -1) continue;
      var frag = document.createDocumentFragment();
      var last = 0;
      while (pos !== -1) {
        if (pos > last) {
          frag.appendChild(document.createTextNode(text.slice(last, pos)));
        }
        var mark = document.createElement('mark');
        mark.className = SEARCH_MARK;
        mark.textContent = text.slice(pos, pos + q.length);
        frag.appendChild(mark);
        allMarks.push(mark);
        last = pos + q.length;
        pos = lowerText.indexOf(lowerQ, last);
      }
      if (last < text.length) {
        frag.appendChild(document.createTextNode(text.slice(last)));
      }
      if (textNode.parentNode) {
        textNode.parentNode.replaceChild(frag, textNode);
      }
    }
    if (allMarks.length > 0) {
      var idx = typeof activeIndex === 'number' && activeIndex >= 0 && activeIndex < allMarks.length ? activeIndex : 0;
      var target = allMarks[idx];
      target.classList.add(SEARCH_ACTIVE);
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    post('search-count', { count: allMarks.length });
  }

  function resolveEpubEntryPathFromHref(urlString) {
    try {
      var u = new URL(urlString, window.location.href);
      if (u.protocol === 'workbench-file:' && u.hostname === 'epub') {
        var parts = u.pathname.replace(/^\/+/, '').split('/');
        parts.shift();
        return {
          isInternal: true,
          entryPath: parts.map(function (s) {
            try { return decodeURIComponent(s); } catch (e) { return s; }
          }).join('/'),
          fragment: u.hash ? u.hash.slice(1) : null
        };
      }
      return { isInternal: false, href: u.toString() };
    } catch (e) {
      return { isInternal: false, href: urlString };
    }
  }

  document.addEventListener('click', function (e) {
    var target = e.target;
    if (!(target instanceof Element)) return;
    var anchor = target.closest('a[href]');
    if (anchor) {
      var rawHref = anchor.getAttribute('href') || '';
      if (!rawHref) return;
      e.preventDefault();
      if (rawHref.charAt(0) === '#') {
        scrollToTarget({ fragment: rawHref.slice(1) });
        return;
      }
      var resolved = resolveEpubEntryPathFromHref(rawHref);
      if (resolved.isInternal) {
        post('navigate-link', {
          isExternal: false,
          entryPath: resolved.entryPath,
          fragment: resolved.fragment
        });
      } else {
        post('navigate-link', { isExternal: true, href: resolved.href });
      }
      return;
    }

    var img = target.closest('img');
    if (img) {
      var imgs = Array.prototype.slice.call(document.querySelectorAll('img'));
      var items = [];
      var activeIndex = 0;
      for (var i = 0; i < imgs.length; i++) {
        var itemImg = imgs[i];
        var info = resolveEpubEntryPathFromHref(itemImg.currentSrc || itemImg.src || '');
        if (itemImg === img) activeIndex = items.length;
        items.push({
          entryPath: info.isInternal ? info.entryPath : null,
          src: itemImg.currentSrc || itemImg.src || '',
          alt: itemImg.getAttribute('alt') || ''
        });
      }
      post('image-click', { items: items, activeIndex: activeIndex });
    }
  }, true);

  document.addEventListener('contextmenu', function (e) {
    var sel = window.getSelection();
    var text = sel ? sel.toString().trim() : '';
    if (!text) return;
    e.preventDefault();
    post('selection-contextmenu', {
      text: text,
      clientX: e.clientX,
      clientY: e.clientY
    });
  });

  document.addEventListener('selectionchange', function () {
    var sel = window.getSelection();
    var text = sel ? sel.toString().trim() : '';
    post('selection-change', { hasSelection: text.length > 0 });
  });

  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      post('keydown', { key: 'find' });
      return;
    }
    if (mod && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      post('keydown', { key: 'save' });
      return;
    }
    if (!mod && !e.altKey && !e.shiftKey) {
      var sel = window.getSelection();
      var hasSel = sel && sel.toString().length > 0;
      if (!hasSel && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        post('keydown', { key: e.key });
      }
    }
  });

  window.addEventListener('scroll', function () {
    if (scrollTimer) return;
    scrollTimer = window.setTimeout(function () {
      scrollTimer = 0;
      post('scroll', { ratio: currentScrollRatio() });
    }, 120);
  }, { passive: true });

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (!msg || msg.source !== SOURCE) return;
    if (msg.type === 'apply-style') {
      applyStyle(msg);
    } else if (msg.type === 'scroll-to') {
      scrollToTarget(msg);
    } else if (msg.type === 'highlight-search') {
      highlightSearch(msg.query, msg.activeIndex);
    } else if (msg.type === 'clear-search') {
      clearSearch();
    }
  });

  function emitReady() {
    var doc = document.documentElement;
    var body = document.body;
    post('ready', {
      scrollHeight: Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0),
      clientHeight: window.innerHeight || (doc ? doc.clientHeight : 0) || 0
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', emitReady);
  } else {
    emitReady();
  }
})();
`

export const WORKBENCH_EPUB_EDITOR_RUNTIME = String.raw`
(function () {
  'use strict';
  var SOURCE = 'multideck-workbench-epub-edit';
  var SURFACE_BG = { paper: '#ffffff', sepia: '#f7f1e3', green: '#eaf3ec', dark: '#16181e' };
  var HISTORY_LIMIT = 50;
  var history = [];
  var historyIndex = -1;
  var savedSnapshot = '';
  var dirty = false;
  var recordTimer = 0;
  var isApplyingHistory = false;
  var observer = null;

  function post(type, payload) {
    try {
      parent.postMessage(Object.assign({ source: SOURCE, type: type }, payload || {}), '*');
    } catch (e) {
      /* parent unavailable */
    }
  }

  function applyStyle(msg) {
    var root = document.documentElement;
    if (!root) return;
    if (msg.surface) root.setAttribute('data-meb-surface', String(msg.surface));
    root.setAttribute('data-meb-adapt', msg.useOriginalStyles ? '0' : '1');
    var surface = String(msg.surface || root.getAttribute('data-meb-surface') || 'paper');
    var surfaceBg = SURFACE_BG[surface] || SURFACE_BG.paper;
    root.style.setProperty('background-color', surfaceBg, 'important');
    if (typeof msg.fontSize === 'number') {
      root.style.setProperty('--meb-font-size', msg.fontSize + 'px');
    }
    if (typeof msg.lineHeight === 'number') {
      root.style.setProperty('--meb-line-height', String(msg.lineHeight));
    }
    var widthMap = { narrow: '640px', medium: '760px', wide: '940px' };
    if (msg.contentWidth && widthMap[msg.contentWidth]) {
      root.style.setProperty('--meb-max-width', widthMap[msg.contentWidth]);
    }
  }

  function detectBlockTag() {
    var sel = window.getSelection();
    var node = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    while (node && node !== document.body) {
      var tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'blockquote' || tag === 'p') {
        return tag;
      }
      node = node.parentElement;
    }
    return 'p';
  }

  function emitState() {
    var bold = false;
    var italic = false;
    var underline = false;
    var strikeThrough = false;
    try {
      bold = document.queryCommandState('bold');
      italic = document.queryCommandState('italic');
      underline = document.queryCommandState('underline');
      strikeThrough = document.queryCommandState('strikeThrough');
    } catch (e) {
      /* ignore */
    }
    post('state', {
      dirty: dirty,
      canUndo: historyIndex > 0,
      canRedo: historyIndex >= 0 && historyIndex < history.length - 1,
      formats: {
        bold: bold,
        italic: italic,
        underline: underline,
        strikeThrough: strikeThrough,
        blockTag: detectBlockTag()
      }
    });
  }

  function pushSnapshotNow() {
    if (!document.body || isApplyingHistory) return;
    var snap = document.body.innerHTML;
    if (historyIndex >= 0 && history[historyIndex] === snap) {
      dirty = snap !== savedSnapshot;
      emitState();
      return;
    }
    if (historyIndex < history.length - 1) {
      history = history.slice(0, historyIndex + 1);
    }
    history.push(snap);
    if (history.length > HISTORY_LIMIT) {
      history.shift();
    }
    historyIndex = history.length - 1;
    dirty = snap !== savedSnapshot;
    emitState();
  }

  function scheduleSnapshot() {
    if (isApplyingHistory) return;
    dirty = true;
    emitState();
    if (recordTimer) window.clearTimeout(recordTimer);
    recordTimer = window.setTimeout(function () {
      recordTimer = 0;
      pushSnapshotNow();
    }, 300);
  }

  function doUndo() {
    if (recordTimer) {
      window.clearTimeout(recordTimer);
      recordTimer = 0;
      pushSnapshotNow();
    }
    if (historyIndex <= 0 || !document.body) return;
    isApplyingHistory = true;
    try {
      historyIndex -= 1;
      document.body.innerHTML = history[historyIndex];
      if (observer) observer.takeRecords();
      dirty = history[historyIndex] !== savedSnapshot;
    } finally {
      isApplyingHistory = false;
    }
    emitState();
  }

  function doRedo() {
    if (historyIndex >= history.length - 1 || !document.body) return;
    isApplyingHistory = true;
    try {
      historyIndex += 1;
      document.body.innerHTML = history[historyIndex];
      if (observer) observer.takeRecords();
      dirty = history[historyIndex] !== savedSnapshot;
    } finally {
      isApplyingHistory = false;
    }
    emitState();
  }

  function sanitizeCloneForSerialize(node) {
    if (!node || node.nodeType !== 1) return;
    var el = node;
    el.removeAttribute('contenteditable');
    el.removeAttribute('spellcheck');
    var attrs = Array.prototype.slice.call(el.attributes);
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i].name.indexOf('data-meb-') === 0) {
        el.removeAttribute(attrs[i].name);
      }
    }
    var children = Array.prototype.slice.call(el.children);
    for (var j = 0; j < children.length; j++) {
      var child = children[j];
      if (child.id === '__meb_runtime' || child.id === '__meb_style') {
        if (child.parentNode) child.parentNode.removeChild(child);
        continue;
      }
      if (child.tagName && child.tagName.toLowerCase() === 'script') {
        if (child.parentNode) child.parentNode.removeChild(child);
        continue;
      }
      if (child.tagName && child.tagName.toLowerCase() === 'mark' && child.classList && child.classList.contains('__meb_search_hit')) {
        var text = document.createTextNode(child.textContent || '');
        if (child.parentNode) child.parentNode.replaceChild(text, child);
        continue;
      }
      sanitizeCloneForSerialize(child);
    }
  }

  function serializeBody() {
    if (!document.body) return '<body></body>';
    var clone = document.body.cloneNode(true);
    sanitizeCloneForSerialize(clone);
    return new XMLSerializer().serializeToString(clone);
  }

  function insertImageAtSelection(src, alt) {
    if (!document.body) return;
    document.body.focus();
    var fig = document.createElement('figure');
    fig.className = 'epub-inserted-figure';
    var img = document.createElement('img');
    img.setAttribute('src', String(src || ''));
    img.setAttribute('alt', String(alt || ''));
    fig.appendChild(img);

    var sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      var range = sel.getRangeAt(0);
      if (document.body.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        range.insertNode(fig);
        range.setStartAfter(fig);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        pushSnapshotNow();
        return;
      }
    }
    document.body.appendChild(fig);
    pushSnapshotNow();
  }

  function initEditor() {
    if (!document.body) return;
    document.body.setAttribute('contenteditable', 'true');
    document.body.setAttribute('spellcheck', 'false');
    try {
      document.execCommand('styleWithCSS', false, 'true');
    } catch (e) {
      /* ignore */
    }
    savedSnapshot = document.body.innerHTML;
    history = [savedSnapshot];
    historyIndex = 0;
    dirty = false;

    observer = new MutationObserver(function () {
      scheduleSnapshot();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true
    });

    post('ready', {});
    emitState();
  }

  document.addEventListener('selectionchange', emitState);

  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    var k = e.key.toLowerCase();
    if (k === 's') {
      e.preventDefault();
      post('request-save', {});
    } else if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      doUndo();
    } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
      e.preventDefault();
      doRedo();
    }
  });

  document.addEventListener('click', function (e) {
    var target = e.target;
    if (target instanceof Element && target.closest('a')) {
      e.preventDefault();
    }
  }, true);

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (!msg || msg.source !== SOURCE) return;
    if (msg.type === 'apply-style') {
      applyStyle(msg);
    } else if (msg.type === 'exec') {
      if (document.body) document.body.focus();
      try {
        document.execCommand(String(msg.command || ''), false, msg.value !== undefined ? String(msg.value) : undefined);
      } catch (err) {
        /* ignore */
      }
      pushSnapshotNow();
    } else if (msg.type === 'format-block') {
      if (document.body) document.body.focus();
      try {
        document.execCommand('formatBlock', false, '<' + String(msg.tag || 'p') + '>');
      } catch (err) {
        /* ignore */
      }
      pushSnapshotNow();
    } else if (msg.type === 'highlight') {
      if (document.body) document.body.focus();
      try {
        document.execCommand('hiliteColor', false, msg.color ? String(msg.color) : 'transparent');
      } catch (err) {
        try {
          document.execCommand('backColor', false, msg.color ? String(msg.color) : 'transparent');
        } catch (err2) {
          /* ignore */
        }
      }
      pushSnapshotNow();
    } else if (msg.type === 'insert-image') {
      insertImageAtSelection(msg.src, msg.alt);
    } else if (msg.type === 'undo') {
      doUndo();
    } else if (msg.type === 'redo') {
      doRedo();
    } else if (msg.type === 'mark-saved') {
      if (document.body) {
        savedSnapshot = document.body.innerHTML;
        dirty = false;
        emitState();
      }
    } else if (msg.type === 'serialize') {
      if (recordTimer) {
        window.clearTimeout(recordTimer);
        recordTimer = 0;
        pushSnapshotNow();
      }
      post('serialized', {
        id: msg.id,
        bodyXhtml: serializeBody()
      });
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEditor);
  } else {
    initEditor();
  }
})();
`
