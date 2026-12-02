// 导图 Markdown → Freemind `.mm` XML 纯转换（可导入幕布、XMind）。
// 独立于 mindmapExport.ts：不携带 markmap/css 依赖，保持纯函数可测。
import { parseMarkdownToTree, type MindNode } from './mindmapTree'
import { stripMindmapInlineFormat } from './mindmapInlineFormat'

function escapeFreemindAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 将导图 Markdown 序列化为 Freemind `.mm` XML。
 * 行内加粗/高亮标记在画布上是装饰语法，导出剥离为纯文本；
 * ID 做长度截断，避免时间戳累计超出 Freemind 的 ID 长度限制。
 */
export function mindmapMarkdownToFreemindXml(markdown: string): string {
  const tree = parseMarkdownToTree(markdown)
  const lines: string[] = ['<map version="1.0.1">']
  const walk = (node: MindNode, depth: number): void => {
    const indent = '  '.repeat(depth)
    const id = node.id.replace(/[^A-Za-z0-9]/g, '_').slice(-48)
    const text = escapeFreemindAttr(
      stripMindmapInlineFormat(node.content).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
    )
    if (!node.children.length) {
      lines.push(`${indent}<node ID="${id}" TEXT="${text}"/>`)
      return
    }
    lines.push(`${indent}<node ID="${id}" TEXT="${text}">`)
    for (const child of node.children) walk(child, depth + 1)
    lines.push(`${indent}</node>`)
  }
  walk(tree, 1)
  lines.push('</map>')
  return lines.join('\n')
}
