/** The notifications' two titles, in the two languages the app speaks. */
import type { PageLanguage } from '../shared/page-copy'
import type { AttentionCopy } from './agent-notifications'

const COPY: Readonly<Record<PageLanguage, AttentionCopy>> = {
  'zh-CN': {
    needsYou: (site) => `Aster 在 ${site} 需要你`,
    finished: (task) => (task === '' ? 'Aster 已完成' : `Aster 已完成：${task}`)
  },
  en: {
    needsYou: (site) => `Aster needs you on ${site}`,
    finished: (task) => (task === '' ? 'Aster finished' : `Aster finished: ${task}`)
  }
}

export const attentionCopy = (lang: PageLanguage): AttentionCopy => COPY[lang]
