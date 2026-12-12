/**
 * 编号引擎（footnoteNumbering）与双链解析（wikiLinkResolution）纯逻辑测试：
 * - collectFootnoteStateFromBnDocument 遍历 BN document JSON 的语义对齐；
 * - computeNextFootnoteId 递增/跳过占用；
 * - markdown 源码扫描变体跳过 frontmatter/围栏/行内代码；
 * - 双链解析优先级、最短形态规则、锚点显示语义。
 */
import { describe, expect, it } from 'vitest'
import type { WorkbenchFileNode } from '../../../../../../shared/types/workbench'
import {
  collectFootnoteStateFromBnDocument,
  collectFootnoteStateFromMarkdown,
  computeNextFootnoteId
} from './footnoteNumbering'
import {
  composeWikiLinkMarkdown,
  computeWikiLinkTarget,
  resolveWikiLinkTarget,
  wikiLinkDefaultDisplay
} from './wikiLinkResolution'
import { resolveDocRelativePath, workspacePathToDocRelative } from './imageSourceUtils'

describe('workspacePathToDocRelative —— 工作区路径换算为文档相对路径', () => {
  it('同级目录直接引用文件名', () => {
    expect(workspacePathToDocRelative('docs/note.md', 'docs/pic.png')).toBe('pic.png')
  })

  it('文档在子目录、图片在上级时向上回溯', () => {
    expect(workspacePathToDocRelative('docs/deep/note.md', 'assets/pic.png')).toBe('../../assets/pic.png')
  })

  it('文档在工作区根时原样返回工作区路径', () => {
    expect(workspacePathToDocRelative('note.md', 'assets/pic.png')).toBe('assets/pic.png')
  })

  it('公共前缀仅到目录段粒度', () => {
    expect(workspacePathToDocRelative('docs/a/note.md', 'docs/assets/pic.png')).toBe('../assets/pic.png')
  })

  it('activeFilePath 为空时退化为工作区路径', () => {
    expect(workspacePathToDocRelative(null, 'assets/pic.png')).toBe('assets/pic.png')
  })

  it('与 resolveDocRelativePath 互逆', () => {
    const cases: Array<[string, string]> = [
      ['docs/note.md', 'docs/pic.png'],
      ['docs/deep/note.md', 'assets/pic.png'],
      ['note.md', 'assets/pic.png']
    ]
    for (const [docPath, wsPath] of cases) {
      expect(resolveDocRelativePath(docPath, workspacePathToDocRelative(docPath, wsPath))).toBe(wsPath)
    }
  })
})

function file(path: string): WorkbenchFileNode {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return {
    id: path,
    name,
    path,
    fullPath: `C:\\ws\\${path}`,
    isDirectory: false,
    extension: dot >= 0 ? name.slice(dot) : ''
  } as WorkbenchFileNode
}

describe('collectFootnoteStateFromBnDocument —— BN document JSON 遍历', () => {
  it('footnoteDef 块 + footnoteRef 原子计入占用，定义摘要取首条', () => {
    const doc = [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'text ', styles: {} }, { type: 'footnoteRef', props: { footnoteId: 'a' } }]
      },
      { type: 'footnoteDef', props: { footnoteId: 'a' }, content: [{ type: 'text', text: 'definition a', styles: {} }] },
      { type: 'footnoteDef', props: { footnoteId: 'a' }, content: [{ type: 'text', text: 'duplicate ignored', styles: {} }] }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.refIds.has('a')).toBe(true)
    expect(state.defIds.has('a')).toBe(true)
    expect(state.usedIds.has('a')).toBe(true)
    expect(state.definitions.get('a')).toBe('definition a')
  })

  it('footnoteDef 定义摘要递归读取链接、行内代码、上下标的嵌套内容', () => {
    const doc = [
      {
        type: 'footnoteDef',
        props: { footnoteId: 'nested' },
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: false },
            content: [{ type: 'text', text: 'example.com', styles: {} }]
          },
          { type: 'text', text: ' / ', styles: {} },
          { type: 'text', text: 'code', styles: { code: true } },
          { type: 'text', text: ' / ', styles: {} },
          { type: 'sup', content: [{ type: 'text', text: 'sup', styles: {} }] },
          { type: 'sub', content: [{ type: 'text', text: 'sub', styles: {} }] }
        ]
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.definitions.get('nested')).toBe(
      '[example.com](https://example.com) / `code` / <sup>sup</sup><sub>sub</sub>'
    )
  })

  it('代码块与 pendingInsert 容器内容不计入', () => {
    const doc = [
      { type: 'codeBlock', content: [{ type: 'text', text: '[^skip] in code', styles: {} }] },
      {
        type: 'pendingInsert',
        children: [
          { type: 'footnoteDef', props: { footnoteId: 'staged' }, content: [{ type: 'text', text: 'x', styles: {} }] }
        ]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'no refs', styles: {} }] }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.usedIds.size).toBe(0)
    expect(state.refIds.size).toBe(0)
    expect(state.defIds.size).toBe(0)
  })

  it('code 样式文本与 inlineCode 原子内的引用不计入', () => {
    const doc = [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '[^real]', styles: {} },
          { type: 'text', text: '[^coded]', styles: { code: true } },
          { type: 'text', text: '[^atom]', styles: { code: true } }
        ]
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.refIds.has('real')).toBe(true)
    expect(state.refIds.has('coded')).toBe(false)
    expect(state.refIds.has('atom')).toBe(false)
  })

  it('未转换段落定义行回退扫描（多行经 lineBreak 还原）', () => {
    const doc = [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '[^legacy]: legacy def', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'text', text: 'normal line', styles: {} }
        ]
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.defIds.has('legacy')).toBe(true)
    expect(state.definitions.get('legacy')).toBe('legacy def')
  })

  it('表格单元格内的引用计入', () => {
    const doc = [
      {
        type: 'table',
        content: {
          rows: [
            { cells: [[{ type: 'footnoteRef', props: { footnoteId: 'incell' } }]] }
          ]
        }
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.refIds.has('incell')).toBe(true)
  })

  // 回归（实机取证）：BN 0.57 document JSON 中原生表格单元格是 tableCell 对象
  // 形态（{type:'tableCell', props, content}），非裸 inline 数组——旧扫描按
  // inline 数组 for..of 直接抛 TypeError: content is not iterable，使点击引用
  // 打开菜单与工具栏插入脚注的两处 collectFootnoteState 调用点双双崩溃
  it('tableCell 对象形态单元格（BN 0.57 真实结构）不崩溃且计入引用', () => {
    const doc = [
      {
        type: 'table',
        content: {
          rows: [
            {
              cells: [
                {
                  type: 'tableCell',
                  props: { backgroundColor: 'default', textColor: 'default', textAlignment: 'left' },
                  content: [
                    { type: 'text', text: '见注', styles: {} },
                    { type: 'footnoteRef', props: { footnoteId: 'cellref' } }
                  ]
                }
              ]
            }
          ]
        }
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.refIds.has('cellref')).toBe(true)
  })

  it('footnoteDef 内容内的引用递归计入', () => {
    const doc = [
      {
        type: 'footnoteDef',
        props: { footnoteId: 'outer' },
        content: [
          { type: 'text', text: 'see also ', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: 'inner' } }
        ]
      }
    ]
    const state = collectFootnoteStateFromBnDocument(doc)
    expect(state.defIds.has('outer')).toBe(true)
    expect(state.refIds.has('inner')).toBe(true)
  })
})

describe('computeNextFootnoteId', () => {
  it('纯数字最大值 +1，跳过占用', () => {
    expect(computeNextFootnoteId(['1', '3'])).toBe('4')
    expect(computeNextFootnoteId(['1', '2', '3'])).toBe('4')
    expect(computeNextFootnoteId(['abc'])).toBe('1')
    expect(computeNextFootnoteId([])).toBe('1')
  })
})

describe('collectFootnoteStateFromMarkdown', () => {
  it('跳过 frontmatter 与围栏，剥离行内代码', () => {
    const md = [
      '---',
      'note: [^fm]',
      '---',
      'text [^a]',
      '```',
      '[^fenced]',
      '```',
      '`[^coded]` inline',
      '[^a]: definition'
    ].join('\n')
    const state = collectFootnoteStateFromMarkdown(md)
    expect(state.refIds.has('a')).toBe(true)
    expect(state.defIds.has('a')).toBe(true)
    expect(state.usedIds.has('fm')).toBe(false)
    expect(state.usedIds.has('fenced')).toBe(false)
    expect(state.usedIds.has('coded')).toBe(false)
    expect(state.definitions.get('a')).toBe('definition')
  })
})

describe('wikiLinkResolution', () => {
  const files = [file('docs/alpha.md'), file('beta.md'), file('docs/alpha-note.md'), file('img.png')]

  it('精确相对路径优先', () => {
    const res = resolveWikiLinkTarget('docs/alpha.md', files)
    expect(res.path).toBe('docs/alpha.md')
  })

  it('无扩展名回退 .md', () => {
    const res = resolveWikiLinkTarget('docs/alpha', files)
    expect(res.path).toBe('docs/alpha.md')
  })

  it('唯一文件名 stem 命中', () => {
    const res = resolveWikiLinkTarget('beta', files)
    expect(res.path).toBe('beta.md')
  })

  it('未命中返回 null（missing 态）', () => {
    const res = resolveWikiLinkTarget('nonexistent', files)
    expect(res.path).toBeNull()
  })

  it('# 锚点不参与解析', () => {
    const res = resolveWikiLinkTarget('beta#section', files)
    expect(res.path).toBe('beta.md')
  })

  it('wikiLinkDefaultDisplay：去扩展名；锚点为「文档 > 锚点」', () => {
    expect(wikiLinkDefaultDisplay('docs/alpha.md')).toBe('alpha')
    expect(wikiLinkDefaultDisplay('alpha.md#sec')).toBe('alpha > sec')
    expect(wikiLinkDefaultDisplay('img.png')).toBe('img.png')
  })

  it('composeWikiLinkMarkdown 最短形态规则', () => {
    expect(composeWikiLinkMarkdown('alpha.md', 'alpha')).toBe('[[alpha.md]]')
    expect(composeWikiLinkMarkdown('alpha.md', 'custom')).toBe('[[alpha.md|custom]]')
  })

  it('computeWikiLinkTarget：唯一 md stem 用文件名，冲突回退完整路径', () => {
    expect(computeWikiLinkTarget(file('beta.md'), files)).toBe('beta')
    // 目标 stem 与工作区已有文件冲突时回退完整相对路径
    expect(computeWikiLinkTarget(file('docs/beta.md'), files)).toBe('docs/beta.md')
    const conflicted = [file('a/alpha.md'), file('b/alpha.md')]
    expect(computeWikiLinkTarget(conflicted[0], conflicted)).toBe('a/alpha.md')
  })
})
