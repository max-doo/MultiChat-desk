import type { MindmapMaterial } from '../../../shared/types/notes'
import { mindmapFileKindOfPath } from '../../../shared/utils/mindmap'

/**
 * vault 文档材料解析（导图生成共用）：
 * PDF/Word/PPT/HTML 按原文件材料交给后台生成；其余读文本（截断 60000 字符）。
 * 文本分支必须携带 workspaceRoot/relativePath——主进程据此前缀判定导图落 vault 库归属。
 */
/** 可作为导图生成材料的文档扩展名（与 mindmapFileKindOfPath 覆盖范围并集 markdown/text）。 */
export const DOCUMENT_MATERIAL_EXTENSIONS = /\.(?:pdf|docx?|docm|pptx?|pptm|html?|md|markdown|txt)$/i

export async function resolveVaultDocumentMaterial(vaultRoot: string, relativePath: string): Promise<MindmapMaterial> {
  const fileName = relativePath.split('/').pop() || 'document'
  const kind = mindmapFileKindOfPath(relativePath)
  if (kind) {
    return {
      fileName,
      kind,
      workspaceRoot: vaultRoot,
      relativePath,
      scope: { scope: 'document', contentHash: '' }
    }
  }
  const result = await window.api.workbench.readFile(vaultRoot, relativePath)
  if (!result.success || !result.data) throw new Error(result.error || '读取文档失败')
  const text = result.data.content.length > 60000 ? result.data.content.slice(0, 60000) : result.data.content
  return { text, fileName, kind: 'document', workspaceRoot: vaultRoot, relativePath, scope: { scope: 'document', contentHash: '' } }
}
