/**
 * Markdown 内嵌 HTML 预览与外部 HTML 文件嵌入共用的纯文本/脚本注入工具。
 * 主进程（workbench-file:// 协议）与渲染进程（srcDoc 预览）共享同一份桥接契约。
 */
import { buildIframeScrollbarStyle } from './iframeScrollbar'

export const HTML_PREVIEW_MESSAGE_SOURCE = 'multideck-md-html-preview'
export const WORKBENCH_HTML_EMBED_QUERY = 'workbench-embed'
export const WORKBENCH_HTML_EMBED_FRAME_QUERY = 'frameId'
export const WORKBENCH_HTML_EMBED_AUTORESIZE_QUERY = 'autoResize'

const FULL_DOCUMENT_RE = /(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>])/i

export function isFullHtmlDocument(source: string): boolean {
  return FULL_DOCUMENT_RE.test(source)
}

export function injectHtmlAfterTag(html: string, tagPattern: RegExp, snippet: string): string | null {
  const match = tagPattern.exec(html)
  if (!match) return null
  const idx = match.index + match[0].length
  return `${html.slice(0, idx)}${snippet}${html.slice(idx)}`
}

export function injectHtmlBeforeLastTag(html: string, tagPattern: RegExp, snippet: string): string | null {
  let lastMatch: RegExpExecArray | null = null
  const globalRe = new RegExp(tagPattern.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = globalRe.exec(html)) !== null) {
    lastMatch = m
  }
  if (!lastMatch) return null
  return `${html.slice(0, lastMatch.index)}${snippet}${html.slice(lastMatch.index)}`
}

export function buildHtmlBridgeScript(
  frameId: string,
  options?: { autoResize?: boolean }
): string {
  const autoResize = options?.autoResize !== false
  const safeFrameId = JSON.stringify(frameId).replace(/</g, '\\u003c')
  const safeSource = JSON.stringify(HTML_PREVIEW_MESSAGE_SOURCE)

  const lines = [
    '<script data-mc-html-bridge="1">(function(){',
    `var FRAME_ID=${safeFrameId};`,
    `var SOURCE=${safeSource};`,
    // 拦截外部/相对链接导航，避免 sandbox iframe 跳转到失效页面或空白页；保留锚点跳转
    'document.addEventListener("click",function(e){',
    '  var t=e.target;if(!t||!t.closest)return;',
    '  var a=t.closest("a[href]");if(!a)return;',
    '  var href=(a.getAttribute("href")||"").trim();',
    '  if(href&&href.charAt(0)!=="#"&&!/^javascript:/i.test(href)){e.preventDefault();}',
    '},true);'
  ]

  if (autoResize) {
    lines.push(
      'var lastH=0,lastInner=window.innerHeight||0,lastPost=0,timer=0,broken=false,growths=[];',
      'function measure(){',
      '  var b=document.body,h=document.documentElement;',
      '  var bh=b?Math.max(b.scrollHeight||0,b.offsetHeight||0):0;',
      '  var hh=h?(h.scrollHeight||0):0;',
      '  return Math.ceil(Math.max(bh,hh));',
      '}',
      'function sendNow(){',
      '  if(broken)return;',
      '  var h=measure();',
      '  var inner=window.innerHeight||0;',
      '  if(!(h>0)){lastInner=inner;return;}',
      '  if(lastH>0&&Math.abs(h-lastH)<=2){lastInner=inner;return;}',
      '  if(lastInner>0&&lastH>0){',
      '    var dIn=inner-lastInner,dH=h-lastH;',
      // 阻断 100vh / height:100% 造成的视口扩高 -> scrollHeight 扩高正反馈死循环
      '    if(dIn>0&&Math.abs(dH-dIn)<=4){lastInner=inner;return;}',
      '  }',
      '  if(h>lastH&&lastH>0){',
      '    var now=Date.now();',
      '    growths=growths.filter(function(ts){return now-ts<1500;});',
      '    growths.push(now);',
      '    if(growths.length>=6){broken=true;return;}',
      '  }',
      '  lastH=h;lastInner=inner;lastPost=Date.now();',
      '  try{window.parent.postMessage({source:SOURCE,frameId:FRAME_ID,type:"resize",height:h},"*");}catch(_){}',
      '}',
      'function schedule(){',
      '  if(broken||timer)return;',
      '  var wait=Math.max(0,100-(Date.now()-lastPost));',
      '  timer=setTimeout(function(){timer=0;sendNow();},wait);',
      '}',
      'schedule();',
      'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",schedule);}',
      'window.addEventListener("load",schedule);',
      'if(document.fonts&&document.fonts.ready){document.fonts.ready.then(schedule).catch(function(){});}',
      'if(typeof ResizeObserver!=="undefined"){',
      '  var ro=new ResizeObserver(schedule);',
      '  if(document.body){ro.observe(document.body);}',
      '  else{document.addEventListener("DOMContentLoaded",function(){if(document.body)ro.observe(document.body);});}',
      '}'
    )
  }

  lines.push('})();</script>')
  return lines.join('')
}

/**
 * 为工作台外部 .html/.htm 文件嵌入（经 workbench-file:// 协议）注入高度桥接脚本与兜底样式。
 */
export function buildWorkbenchHtmlEmbedDocument(
  rawHtml: string,
  options: { frameId: string; autoResize?: boolean }
): string {
  const source = rawHtml.replace(/\r\n?/g, '\n')
  const bridgeScript = buildHtmlBridgeScript(options.frameId, { autoResize: options.autoResize })
  const scrollbarStyle = `<style data-mc-iframe-scrollbar="1">${buildIframeScrollbarStyle('light')}</style>`

  if (isFullHtmlDocument(source)) {
    const resetStyle = '<style data-mc-html-reset="1">html,body{background-color:#ffffff;color:#111111;}</style>'
    let doc =
      injectHtmlAfterTag(source, /<head(?:\s[^>]*)?>/i, resetStyle) ??
      injectHtmlAfterTag(source, /<html(?:\s[^>]*)?>/i, resetStyle) ??
      injectHtmlAfterTag(source, /<!doctype\s+[^>]*>/i, resetStyle) ??
      `${resetStyle}${source}`

    doc =
      injectHtmlBeforeLastTag(doc, /<\/head>/i, scrollbarStyle) ??
      injectHtmlBeforeLastTag(doc, /<\/html>/i, scrollbarStyle) ??
      `${doc}${scrollbarStyle}`

    doc =
      injectHtmlBeforeLastTag(doc, /<\/body>/i, bridgeScript) ??
      injectHtmlBeforeLastTag(doc, /<\/html>/i, bridgeScript) ??
      `${doc}${bridgeScript}`
    return doc
  }

  const baseStyle = [
    '<style data-mc-html-base="1">',
    '*,*::before,*::after{box-sizing:border-box;}',
    'html,body{margin:0;padding:0;background:#ffffff;color-scheme:light;color:#262626;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans SC",sans-serif;font-size:14px;line-height:1.6;}',
    'body{padding:16px;display:flow-root;}',
    'img,video,svg{max-width:100%;height:auto;}',
    '</style>'
  ].join('')

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    baseStyle,
    scrollbarStyle,
    '</head>',
    '<body>',
    source,
    bridgeScript,
    '</body>',
    '</html>'
  ].join('')
}
