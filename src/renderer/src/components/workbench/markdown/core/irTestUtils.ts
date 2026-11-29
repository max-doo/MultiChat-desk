/**
 * 测试共享工具（非测试文件）：重组与语料读取。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serializeIrBlock } from './irSerialize'
import type { IrBlock } from './irTypes'

export const CORPUS_DIR = join(process.cwd(), 'scratch/markdown-inventory/corpus')

/** 与 markdownSourceMap.parseMarkdownWithFrontmatter 同源的信封剥离（envelope.ts 属 w3 所有权，测试侧自带最小副本） */
const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

export function extractBody(raw: string): string {
  const withoutBom = raw.startsWith('﻿') ? raw.slice(1) : raw
  const match = withoutBom.match(FRONTMATTER_RE)
  return match ? withoutBom.slice(match[0].length) : withoutBom
}

export function loadCorpusBody(name: string): string {
  return extractBody(readFileSync(join(CORPUS_DIR, name), 'utf8'))
}

/** 拼接铁律左式：concat(gapBefore + rawText) + trailingGap */
export function byteConcatInvariant(blocks: IrBlock[], trailingGap: string): string {
  let out = ''
  for (const block of blocks) {
    out += block.gapBefore + block.rawText
  }
  return out + trailingGap
}

/**
 * 模拟组装管道的重组：非空相邻块用空行（\n\n）分隔；
 * 相邻同类型列表项是单列表成员，项间单换行。
 */
export function reassemble(blocks: IrBlock[]): string {
  const parts: string[] = []
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) {
      const prev = blocks[i - 1]
      const curr = blocks[i]
      const bothListItems =
        prev.kind === 'listItem' && curr.kind === 'listItem' && prev.listType === curr.listType
      parts.push(bothListItems ? '\n' : '\n\n')
    }
    parts.push(serializeIrBlock(blocks[i]))
  }
  return parts.join('')
}
