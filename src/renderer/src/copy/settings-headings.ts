/**
 * Card headings that did not exist before #249. Kept outside `messages.ts` because that catalog is
 * frozen; the language comes from the same snapshot the rest of the renderer uses, like the
 * repeatable-tasks copy.
 */
export type SettingsHeadingsLanguage = 'zh-CN' | 'en'

export interface SettingsHeadingsCopy {
  appearance: string
  skills: string
}

export const settingsHeadings = (language: SettingsHeadingsLanguage): SettingsHeadingsCopy =>
  language === 'zh-CN'
    ? { appearance: '外观', skills: '技能' }
    : { appearance: 'Appearance', skills: 'Skills' }
