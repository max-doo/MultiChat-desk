import { defineStrings } from '@genoffice/i18n'
import { zh } from './app/zh'
import { en } from './app/en'

/** Strings for App.tsx / SettingsModal / non-Ribbon components (keys use the app prefix to mark the area) */
export const appStrings = defineStrings({
  zh,
  en,
})
