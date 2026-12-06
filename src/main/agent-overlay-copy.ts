/** The dock's words, in the two languages the app speaks. Values only; the page owns no copy. */
import type { PageLanguage } from '../shared/page-copy'
import type { AgentOverlayLabels } from './agent-overlay-view'

const COPY: Readonly<Record<PageLanguage, AgentOverlayLabels>> = {
  'zh-CN': {
    working: '正在处理',
    waiting: '等待你的回答',
    driving: '你在操作这一页',
    stop: '停止',
    takeOver: '接管',
    handBack: '交还'
  },
  en: {
    working: 'Working',
    waiting: 'Waiting for you',
    driving: 'You have this page',
    stop: 'Stop',
    takeOver: 'Take over',
    handBack: 'Hand back'
  }
}

export const agentOverlayLabels = (lang: PageLanguage): AgentOverlayLabels => COPY[lang]
