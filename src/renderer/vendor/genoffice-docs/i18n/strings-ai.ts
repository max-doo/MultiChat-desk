import { defineStrings } from '@genoffice/i18n'
import { zh } from './ai/zh'
import { en } from './ai/en'

/** User-visible strings for the ai/ panel and tool feedback (LLM prompts are not here) */
export const aiStrings = defineStrings({
  zh,
  en,
})
