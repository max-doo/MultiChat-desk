/**
 * 外部文件嵌入块（![[path]]）纯函数、IR 往返、输入规则与 BlockNote schema 往返单测（Node headless）。
 */
import { describe, expect, it } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import type { WorkbenchFileNode } from '../../../../../../shared/types/workbench'
import { buildWorkbenchHtmlEmbedDocument } from '../../../../../../shared/utils/workbenchHtmlEmbed'
import { buildWorkbenchHtmlEmbedUrl } from '../../htmlPreview/htmlPreviewUtils'
import { matchInputRules } from '../core/inputRuleLogic'
import { bnBlockToIr, createMarkdownBnSchema, irBlocksToBnJson } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { serializeIrBlock } from '../core/irSerialize'
import { enablePlugins } from '../harness/harnessDriver'
import {
  classifyEmbeddedFile,
  extensionToPrismLanguage,
  isEmbeddableTypeaheadFile,
  parseEmbedLineRange,
  parseFileEmbedSyntax,
  resolveFileEmbedTarget,
  serializeFileEmbedSyntax,
  sliceCodeByLineRange,
  splitTokensIntoLines
} from './fileEmbedUtils'

function makeFileNode(path: string, extra?: Partial<WorkbenchFileNode>): WorkbenchFileNode {
  const name = path.split('/').pop() || path
  const dot = name.lastIndexOf('.')
  return {
    id: path,
    name,
    path,
    fullPath: `/ws/${path}`,
    isDirectory: false,
    extension: dot > 0 ? name.slice(dot) : '',
    ...extra
  }
}

describe('fileEmbedUtils pure helpers', () => {
  it('parseFileEmbedSyntax 与 serializeFileEmbedSyntax 覆盖普通/行范围/别名/非法输入', () => {
    expect(parseFileEmbedSyntax('demo.html')).toEqual({
      target: 'demo.html',
      display: undefined,
      anchor: undefined
    })
    expect(parseFileEmbedSyntax('src/app.ts#L10-L45')).toEqual({
      target: 'src/app.ts#L10-L45',
      display: undefined,
      anchor: 'L10-L45'
    })
    expect(parseFileEmbedSyntax('demo.html|首页交互原型')).toEqual({
      target: 'demo.html',
      display: '首页交互原型',
      anchor: undefined
    })
    expect(parseFileEmbedSyntax('   ')).toBeNull()
    expect(parseFileEmbedSyntax('|onlyDisplay')).toBeNull()

    expect(serializeFileEmbedSyntax('demo.html')).toBe('![[demo.html]]')
    expect(serializeFileEmbedSyntax('src/app.ts#L10-L45', '关键实现')).toBe('![[src/app.ts#L10-L45|关键实现]]')
  })

  it('parseEmbedLineRange 与 sliceCodeByLineRange 支持单行、区间、越界钳制与截断', () => {
    expect(parseEmbedLineRange('L10')).toEqual({ startLine: 10, endLine: 10 })
    expect(parseEmbedLineRange('L10-L45')).toEqual({ startLine: 10, endLine: 45 })
    expect(parseEmbedLineRange('l10-45')).toEqual({ startLine: 10, endLine: 45 })
    expect(parseEmbedLineRange('15-8')).toEqual({ startLine: 8, endLine: 15 })
    expect(parseEmbedLineRange('heading-slug')).toBeNull()
    expect(parseEmbedLineRange(undefined)).toBeNull()

    const code = 'l1\r\nl2\r\nl3\nl4\nl5'
    expect(sliceCodeByLineRange(code, { startLine: 2, endLine: 4 })).toEqual({
      lines: ['l2', 'l3', 'l4'],
      text: 'l2\nl3\nl4',
      startLineNumber: 2,
      totalLines: 5,
      truncated: false
    })
    expect(sliceCodeByLineRange(code, { startLine: 4, endLine: 99 })).toEqual({
      lines: ['l4', 'l5'],
      text: 'l4\nl5',
      startLineNumber: 4,
      totalLines: 5,
      truncated: false
    })
    expect(sliceCodeByLineRange(code, null, 3)).toEqual({
      lines: ['l1', 'l2', 'l3'],
      text: 'l1\nl2\nl3',
      startLineNumber: 1,
      totalLines: 5,
      truncated: true
    })
  })

  it('classifyEmbeddedFile、extensionToPrismLanguage 与 isEmbeddableTypeaheadFile', () => {
    expect(classifyEmbeddedFile('pages/demo.html')).toBe('html')
    expect(classifyEmbeddedFile('demo.HTM')).toBe('html')
    expect(classifyEmbeddedFile('flow.mmd')).toBe('mermaid')
    expect(classifyEmbeddedFile('arch.mermaid')).toBe('mermaid')
    expect(classifyEmbeddedFile('src/main.ts')).toBe('code')
    expect(classifyEmbeddedFile('Dockerfile')).toBe('code')
    expect(classifyEmbeddedFile('logo.png')).toBe('image')
    expect(classifyEmbeddedFile('notes/guide.md')).toBe('other')
    expect(classifyEmbeddedFile('report.pdf')).toBe('other')

    expect(extensionToPrismLanguage('app.tsx')).toBe('tsx')
    expect(extensionToPrismLanguage('index.html')).toBe('markup')
    expect(extensionToPrismLanguage('script.py')).toBe('python')
    expect(extensionToPrismLanguage('Dockerfile')).toBe('bash')

    expect(isEmbeddableTypeaheadFile(makeFileNode('demo.html'))).toBe(true)
    expect(isEmbeddableTypeaheadFile(makeFileNode('app.ts'))).toBe(true)
    expect(isEmbeddableTypeaheadFile(makeFileNode('note.md'))).toBe(false)
    expect(isEmbeddableTypeaheadFile(makeFileNode('src', { isDirectory: true }))).toBe(false)
  })

  it('splitTokensIntoLines 按换行符拆分成行级 token 列表且保留空行', () => {
    const lines = splitTokensIntoLines([
      { text: 'const ', type: 'keyword' },
      { text: 'a = 1\n\nlet ', type: null },
      { text: 'b', type: null }
    ])
    expect(lines).toEqual([
      [
        { text: 'const ', type: 'keyword' },
        { text: 'a = 1', type: null }
      ],
      [],
      [
        { text: 'let ', type: null },
        { text: 'b', type: null }
      ]
    ])
  })

  it('resolveFileEmbedTarget 支持相对路径 ./ ../ 与工作区路径/最短唯一文件名', () => {
    const tree: WorkbenchFileNode[] = [
      {
        id: 'docs',
        name: 'docs',
        path: 'docs',
        fullPath: '/ws/docs',
        isDirectory: true,
        children: [
          makeFileNode('docs/guide.md'),
          makeFileNode('docs/demo.html'),
          makeFileNode('docs/sub/chart.html')
        ]
      },
      makeFileNode('src/app.ts')
    ]

    expect(resolveFileEmbedTarget('./demo.html', 'docs/guide.md', tree).path).toBe('docs/demo.html')
    expect(resolveFileEmbedTarget('../src/app.ts#L10-L20', 'docs/guide.md', tree).path).toBe('src/app.ts')
    expect(resolveFileEmbedTarget('src/app.ts', 'docs/guide.md', tree).path).toBe('src/app.ts')
    expect(resolveFileEmbedTarget('chart.html', 'docs/guide.md', tree).path).toBe('docs/sub/chart.html')
    expect(resolveFileEmbedTarget('missing.html', 'docs/guide.md', tree).path).toBeNull()
  })

  it('buildWorkbenchHtmlEmbedDocument 与 buildWorkbenchHtmlEmbedUrl 正确注入协议与桥接脚本', () => {
    const url = buildWorkbenchHtmlEmbedUrl('workbench-file://local/abc123/D%3A/ws/demo.html', {
      frameId: 'embed-1',
      autoResize: true,
      version: 42
    })
    expect(url).toContain('workbench-embed=1')
    expect(url).toContain('frameId=embed-1')
    expect(url).toContain('autoResize=1')
    expect(url).toContain('v=42')

    const fullDoc = buildWorkbenchHtmlEmbedDocument(
      '<!DOCTYPE html><html><head><style>body{background:#000}</style></head><body><main>hi</main></body></html>',
      { frameId: 'embed-1', autoResize: true }
    )
    expect(fullDoc.indexOf('data-mc-html-reset="1"')).toBeLessThan(fullDoc.indexOf('<style>body{background:#000}</style>'))
    expect(fullDoc.indexOf('data-mc-html-bridge="1"')).toBeLessThan(fullDoc.lastIndexOf('</body>'))
    expect(fullDoc).toContain('::-webkit-scrollbar')
    expect(fullDoc).toContain('--mc-scrollbar-thumb:rgba(31, 31, 31, 0.15)')

    const fragDoc = buildWorkbenchHtmlEmbedDocument('<button>Click</button>', {
      frameId: 'embed-2',
      autoResize: false
    })
    expect(fragDoc).toContain('<!doctype html>')
    expect(fragDoc).toContain('<button>Click</button>')
    expect(fragDoc).not.toContain('ResizeObserver')
    expect(fragDoc).toContain('::-webkit-scrollbar')
    expect(fragDoc).toContain('--mc-scrollbar-thumb:rgba(31, 31, 31, 0.15)')
  })
})

describe('fileEmbed IR 往返、输入规则与 BlockNote schema 往返', () => {
  it('独占一行 ![[...]] 往返逐字节保真，段落中间不升级为块', () => {
    const samples = [
      '![[demo.html]]',
      '![[src/app.ts#L10-L45]]',
      '![[demo.html|交互原型]]'
    ]
    for (const md of samples) {
      const parsed = parseMarkdownToIr(md)
      expect(parsed.blocks.length).toBe(1)
      expect(parsed.blocks[0].kind).toBe('fileEmbed')
      expect(serializeIrBlock(parsed.blocks[0])).toBe(md)
    }

    const inlineDoc = parseMarkdownToIr('请参考 ![[demo.html]] 的效果')
    expect(inlineDoc.blocks.length).toBe(1)
    expect(inlineDoc.blocks[0].kind).toBe('paragraph')
  })

  it('键入 ] 时独占行 ![[demo.html]] 触发 fileEmbed 块转换，行中仍走 wikiLink', () => {
    const blockAction = matchInputRules(
      { text: '![[demo.html]]', trigger: 'type', typedChar: ']' },
      { elementEligible: true, hasNextBlock: false }
    )
    expect(blockAction).toEqual({
      type: 'convertBlock',
      ruleId: 'fileEmbed',
      remainderStart: '![[demo.html]]'.length,
      spec: {
        type: 'fileEmbed',
        target: 'demo.html',
        display: undefined,
        anchor: undefined,
        insertBeforeInsteadOfReplace: true
      }
    })

    const inlineAction = matchInputRules(
      { text: '参考 ![[demo.html]]', trigger: 'type', typedChar: ']' },
      { elementEligible: true, hasNextBlock: true }
    )
    expect(inlineAction?.type).toBe('replaceInline')
    expect(inlineAction?.ruleId).toBe('wikiLink')
  })

  it('BlockNote schema 双向转换保留 target / display / anchor', () => {
    const ir = parseMarkdownToIr('![[src/app.ts#L10-L45|核心逻辑]]').blocks
    const { jsonBlocks } = irBlocksToBnJson(ir)
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: jsonBlocks as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)

    expect(editor.document.length).toBe(1)
    const backIr = bnBlockToIr(editor.document[0] as never)
    expect(backIr.kind).toBe('fileEmbed')
    expect(serializeIrBlock(backIr)).toBe('![[src/app.ts#L10-L45|核心逻辑]]')
  })
})
