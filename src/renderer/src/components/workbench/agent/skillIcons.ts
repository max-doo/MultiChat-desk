import type { AppIconName } from '../../icons/AppIcon'
import type { AgentSkill } from '../../../types/agent'

const BUNDLED_SKILL_ICONS: Record<string, AppIconName> = {
  docx: 'word',
  xlsx: 'table',
  pptx: 'slideshow',
  pdf: 'picture_as_pdf',
  'html-report': 'newspaper',
  'multi-ai-review': 'forum',
  'skill-creator': 'auto_fix_high',
  'workbench-assets': 'inventory_2'
}

export function resolveSkillIcon(skill: Pick<AgentSkill, 'name' | 'source'>): AppIconName {
  if (skill.source !== 'bundled') return 'bolt'
  return BUNDLED_SKILL_ICONS[skill.name] ?? 'bolt'
}
