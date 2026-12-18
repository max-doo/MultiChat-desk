import type { AgentProvider, AgentProviderModel } from '../../../types/agent'

export function modelSupportsImageInput(model: Pick<AgentProviderModel, 'input'>): boolean {
  return model.input.includes('image')
}

export function getAgentModelCapabilitySearchText(
  model: Pick<AgentProviderModel, 'input'>
): string {
  const terms: string[] = []
  const supportsInput = modelSupportsImageInput(model)
  if (supportsInput) {
    terms.push('图像', '图像输入', '图片', '图片输入', '读图', 'vision', 'image')
  } else {
    terms.push('仅文本', '文本', 'text')
  }
  return terms.join(' ')
}

export function findProviderModel(
  providers: readonly AgentProvider[],
  providerId?: string | null,
  modelId?: string | null
): AgentProviderModel | undefined {
  if (!providerId || !modelId) return undefined
  return providers.find((provider) => provider.id === providerId)?.models.find((model) => model.id === modelId)
}
