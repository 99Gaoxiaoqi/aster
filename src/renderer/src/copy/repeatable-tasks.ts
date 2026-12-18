/**
 * Copy for the Repeatable tasks card in Settings › Scheduled tasks. Kept outside `messages.ts`
 * because that catalog is frozen; the language comes from the same snapshot the rest of the renderer
 * uses. Schedule sentences reuse the `schedule.*` catalog keys through `describeSpec`/`describeNext`.
 */
export type RepeatableTasksLanguage = 'zh-CN' | 'en'

export interface RepeatableTasksCopy {
  title: string
  hint: string
  namePlaceholder: string
  promptPlaceholder: string
  schedulePlaceholder: string
  scheduleHint: string
  save: string
  empty: string
  reading: string
  readFailed: string
  saveFailed: string
  removeFailed: string
  toggleFailed: string
  run: string
  runFailed: string
  runAccepted: string
  manualOnly: string
  invalidInput: string
  remove: string
  toggleNamed: string
}

const zh: RepeatableTasksCopy = {
  title: '重复任务',
  hint: '保存一条任务，按排期自动重跑，也可以随时手动运行。',
  namePlaceholder: '任务名称，例如：每天早报',
  promptPlaceholder: '写清楚每次要做什么',
  schedulePlaceholder: '每天 9:00',
  scheduleHint: '排期留空则只能手动运行。',
  save: '保存任务',
  empty: '还没有重复任务',
  reading: '正在读取…',
  readFailed: '列表没读出来，稍后再试',
  saveFailed: '没保存上，列表保持原样',
  removeFailed: '没删掉，列表保持原样',
  toggleFailed: '没切换成，列表保持原样',
  run: '立即运行',
  runFailed: '没能启动这次运行',
  runAccepted: '已开始运行「{name}」',
  manualOnly: '仅手动',
  invalidInput: '请先填写任务名称和任务内容',
  remove: '删除',
  toggleNamed: '开关「{name}」'
}

const en: RepeatableTasksCopy = {
  title: 'Repeatable tasks',
  hint: 'Save a task to rerun on a schedule, or run it by hand at any time.',
  namePlaceholder: 'Task name, e.g. Morning briefing',
  promptPlaceholder: 'Describe what to do each time',
  schedulePlaceholder: 'every day at 9:00',
  scheduleHint: 'Leave the schedule empty to run only by hand.',
  save: 'Save task',
  empty: 'No repeatable tasks yet',
  reading: 'Reading…',
  readFailed: 'The list did not load. Try again in a moment.',
  saveFailed: 'Not saved; the list is unchanged.',
  removeFailed: 'Not deleted; the list is unchanged.',
  toggleFailed: 'Not changed; the list is unchanged.',
  run: 'Run now',
  runFailed: 'Could not start the run.',
  runAccepted: 'Started “{name}”',
  manualOnly: 'Manual only',
  invalidInput: 'Fill in a task name and prompt first',
  remove: 'Delete',
  toggleNamed: 'Toggle “{name}”'
}

export const repeatableTasksCopy = (language: RepeatableTasksLanguage = 'zh-CN'): RepeatableTasksCopy =>
  language === 'en' ? en : zh

/** Fill `{name}`-style placeholders; the copy is plain text and never HTML. */
export const fillRepeatableCopy = (text: string, params: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => (key in params ? String(params[key]) : whole))
