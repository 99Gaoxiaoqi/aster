/**
 * Every word the selection bar and its result card say, in both languages.
 *
 * Main owns these strings because the bar is drawn by a page script in main's world, and the card is
 * a generated document outside the renderer's catalogs. One object per language, walked by a parity
 * test, for the same reason `page-copy.ts` is shaped this way: a function with one branch cannot be
 * checked for a key the other branch has.
 */
export type SelectionLanguage = 'zh-CN' | 'en'

export interface SelectionCopy {
  readonly actions: {
    readonly copy: string
    readonly translate: string
    readonly translateTitle: string
    readonly explain: string
    readonly explainTitle: string
    readonly ask: string
    readonly askTitle: string
    readonly rewrite: string
    readonly rewriteTitle: string
    readonly hideSite: string
    readonly hideSiteTitle: string
  }
  readonly explainTitle: string
  readonly askTitle: string
  readonly rewriteTitle: string
  readonly loading: string
  readonly errorTitle: string
  readonly noProvider: string
  readonly close: string
  readonly copyResult: string
  readonly copied: string
  readonly original: string
  readonly replace: string
  readonly insert: string
  readonly after: string
  readonly notEditable: string
  readonly applied: string
  readonly alreadySame: string
  readonly failed: string
  readonly refusedPassword: string
  readonly refusedTarget: string
  readonly refusedExec: string
  readonly refusedMode: string
}

const zh: SelectionCopy = {
  actions: {
    copy: '复制',
    translate: '翻译',
    translateTitle: '翻译选中的文字',
    explain: '解释',
    explainTitle: '解释选中的文字',
    ask: '提问',
    askTitle: '把选中的文字当作问题来回答',
    rewrite: '改写',
    rewriteTitle: '让 agent 改写选中的文字',
    hideSite: '👁',
    hideSiteTitle: '在本站隐藏选择工具条'
  },
  explainTitle: '解释',
  askTitle: '回答',
  rewriteTitle: '改写结果',
  loading: '正在思考…',
  errorTitle: '没有得到回答',
  noProvider: '先在设置里配置一个模型。',
  close: '关闭',
  copyResult: '复制结果',
  copied: '已复制。',
  original: '原文',
  replace: '替换',
  insert: '插入',
  after: '插到后面',
  notEditable: '这段选择不在可编辑区域，只能复制结果。',
  applied: '已写回，可用 Ctrl+Z 撤销。',
  alreadySame: '模型没有改动这段文字。',
  failed: '写回失败，请重新选择后再试。',
  refusedPassword: '密码框拒绝写入。',
  refusedTarget: '找不到原来的编辑位置，可能已经离开了这一页。',
  refusedExec: '浏览器没有执行这次写入。',
  refusedMode: '不认识的写入方式。'
}

const en: SelectionCopy = {
  actions: {
    copy: 'Copy',
    translate: 'Translate',
    translateTitle: 'Translate the selection',
    explain: 'Explain',
    explainTitle: 'Explain the selection',
    ask: 'Ask',
    askTitle: 'Answer the selected text as a question',
    rewrite: 'Rewrite',
    rewriteTitle: 'Ask the agent to rewrite the selection',
    hideSite: '👁',
    hideSiteTitle: 'Hide the selection bar on this site'
  },
  explainTitle: 'Explanation',
  askTitle: 'Answer',
  rewriteTitle: 'Rewritten',
  loading: 'Thinking…',
  errorTitle: 'No answer',
  noProvider: 'Configure a model in Settings first.',
  close: 'Close',
  copyResult: 'Copy result',
  copied: 'Copied.',
  original: 'Original',
  replace: 'Replace',
  insert: 'Insert',
  after: 'Insert after',
  notEditable: 'This selection is not in an editable field, so the result can only be copied.',
  applied: 'Written back. Ctrl+Z undoes it.',
  alreadySame: 'The model left this text unchanged.',
  failed: 'The write failed; select the text again and retry.',
  refusedPassword: 'A password field never accepts agent text.',
  refusedTarget: 'The edit target is gone; the page may have navigated.',
  refusedExec: 'The browser refused to perform the write.',
  refusedMode: 'Unknown write mode.'
}

export const selectionCopy = (lang: SelectionLanguage): SelectionCopy => (lang === 'en' ? en : zh)
