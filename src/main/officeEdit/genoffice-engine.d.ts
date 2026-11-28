/**
 * @genoffice/docx-engine 的类型存根。
 *
 * vendor 原样原则：引擎源码不进 tsc 程序（上游代码与本项目 tsconfig 的 target/lib 不兼容，
 * 且 vendored 测试已知漂移，见 src/main/vendor/genoffice/UPSTREAM.md）。
 * tsconfig.node.json 的 paths 将 @genoffice/docx-engine 指向本文件；
 * 运行时（vite/esbuild）走自己的 alias 直编 vendor 源码，与本存根无关。
 *
 * 只声明 officeEdit 用到的最小表面；跨边界数据本来就是纯 JSON，
 * 精确类型以 src/shared/types/officeEdit.ts 的线契约为准。
 */

export interface ParseOptions {
  expandAltChunks?: boolean
  shadowResolve?: boolean
}

export interface EngineBlockShape {
  type: string
  hidden?: boolean
  docxIndex: number | null
  originalXml?: string | null
  runs?: Array<Record<string, unknown>>
  list?: { kind: 'bullet' | 'ordered'; numId: string; ilvl: number }
  paraMarkDel?: unknown
  [key: string]: unknown
}

export interface ParsedDocLike {
  blocks: EngineBlockShape[]
  protection: { edit?: string; enforced?: boolean } | null
  writeProtection: unknown | null
  numbering: Map<string, unknown>
  internal: {
    originalBytes: Uint8Array
    documentXml: string
    bodyInnerStart: number
    bodyInnerEnd: number
    bodyContentStart: number
    bodyContentEnd: number
  }
  [key: string]: unknown
}

export interface ParsedDocFull extends ParsedDocLike {
  extras: {
    elements?: unknown[]
    opaqueRegions?: Array<{ start: number; end: number }>
    altChunksNeedConverter?: number
    [key: string]: unknown
  }
}

export declare function parseDocx(bytes: Uint8Array, options?: ParseOptions): Promise<ParsedDocFull>

export declare function saveDocx(
  parsed: ParsedDocFull,
  finalBlocks: Array<Record<string, unknown>>,
  options?: Record<string, unknown>
): Promise<Uint8Array>

export declare function mergePPrFormat(
  rawPPr: string,
  format: Record<string, unknown> | undefined,
  original?: Record<string, unknown>
): string

export declare function computeListMarkers(
  items: Array<{ numId: string | null; ilvl: number; deleted?: boolean }>,
  defs: Map<string, unknown>
): Array<string | null>

/** ParaFormat / Run / Block / TableModel 等引擎类型：边界两侧都按纯 JSON 处理 */
export type ParaFormat = Record<string, unknown>
export type Run = Record<string, unknown>
export type Block = Record<string, unknown>
export type TableModel = Record<string, unknown>