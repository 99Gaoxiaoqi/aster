/**
 * Our own reasons for an engine that cannot start, in the reader's language.
 *
 * The settings list has one column for "why it cannot run" and its contract is that the words belong to
 * the engine: a CLI that failed says `claude --version exited with 1 after 111 ms`, quoted untouched,
 * milliseconds and all. The two runners that ship inside the app have no engine to quote - the sentence
 * was ours, in English, sitting in the same column in a Chinese window - so a reader could not tell
 * "this program on my disk is unhappy" from "this product wants me to configure something".
 *
 * So our rows carry a code (`EngineReasonCode`) and this file turns it into a sentence; a CLI row still
 * carries `reason` and is printed verbatim. `#59`'s criterion is exactly that split, including the
 * negative half: localising the whole column would be worse than the bug.
 *
 * In `copy/` rather than `messages.ts` for the reason that keeps coming back: that table is at its
 * ceiling, and copy for one domain belongs beside the test that holds the mapping.
 */
import type { EngineReasonCode } from '../../../shared/engines'

export type CopyLanguage = 'zh-CN' | 'en'

const zh: Record<EngineReasonCode, string> = {
  'needs-config': '需要先配置模型和密钥。',
  'runtime-missing': '这个运行环境里没有可用的 pi 运行时。'
}

const en: Record<EngineReasonCode, string> = {
  'needs-config': 'Connect a model and key first.',
  'runtime-missing': 'The pi runtime is not available in this environment.'
}

/** One sentence per code, exhaustive by construction: a new code is a compile error here. */
export const engineReasonSentence = (code: EngineReasonCode, language: CopyLanguage = 'zh-CN'): string =>
  (language === 'zh-CN' ? zh : en)[code]

/**
 * The word in front of an engine's own words, and the only thing that separates "the program on this
 * disk said this" from "this product is telling you something" - the sentence itself is printed
 * character for character underneath it, so the label says who spoke without editing what was said.
 */
const sourceLabel: Record<CopyLanguage, string> = { 'zh-CN': '引擎', en: 'Engine' }

export const engineReasonSourceLabel = (language: CopyLanguage = 'zh-CN'): string => sourceLabel[language]

/** Why an installed CLI could not answer its probe; mirrors the agent's own three facts. */
export type EngineFailureKind = 'timeout' | 'exit' | 'no-version'

export interface EngineFailureSummaryInput {
  readonly id: string
  readonly name: string
  readonly failure?: EngineFailureKind | undefined
  readonly reason?: string | undefined
}

/**
 * The failure kind, from the fact when it survived IPC and from the agent's sentence otherwise.
 * The sentence is only read to choose a human label; it is never shown in the default view.
 */
const failureKindOf = (input: EngineFailureSummaryInput): EngineFailureKind => {
  if (input.failure !== undefined) return input.failure
  const reason = input.reason ?? ''
  if (/timed out/i.test(reason)) return 'timeout'
  if (/printed no version/i.test(reason)) return 'no-version'
  return 'exit'
}

const failureZh: Record<EngineFailureKind, (name: string) => string> = {
  exit: (name) => `${name} 启动失败`,
  timeout: (name) => `${name} 启动超时`,
  'no-version': (name) => `${name} 没能报告版本号`
}

const failureEn: Record<EngineFailureKind, (name: string) => string> = {
  exit: (name) => `${name} failed to start`,
  timeout: (name) => `${name} timed out while starting`,
  'no-version': (name) => `${name} did not report a version`
}

/**
 * One plain sentence for a CLI that is installed but cannot start. The engine's own words stay in the
 * expandable details untouched; this sentence is what the row shows by default, in the reader's language.
 */
export const engineFailureSummary = (
  input: EngineFailureSummaryInput,
  language: CopyLanguage = 'zh-CN'
): string => {
  const name = input.name.trim() === '' ? input.id : input.name
  return (language === 'zh-CN' ? failureZh : failureEn)[failureKindOf(input)](name)
}

const detailLabel: Record<CopyLanguage, string> = { 'zh-CN': '查看详情', en: 'Details' }

export const engineDetailLabel = (language: CopyLanguage = 'zh-CN'): string => detailLabel[language]
