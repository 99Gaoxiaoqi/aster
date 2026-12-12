/**
 * What the composer says when the reply is not running on the pair the conversation stored.
 *
 * The product rule is one sentence naming **both** runners: which one you had, which one is running
 * now. The old line said only "CLI 未就绪，本次用 Claude Code · 默认" - it named the stand-in and never
 * the thing it stood in for, so a person who opened a Codex conversation, which quietly ran on Claude
 * Code, was told nothing about Codex. The owner read that silence as "the product's default engine is
 * Claude Code".
 *
 * Three causes, three sentences, because each one sends the reader somewhere else: detect/install the
 * runner, fix its configuration, or pick another model. One sentence covering all three would have to
 * be vague enough to be true of all of them, which is what "已切换" is.
 *
 * Lives here rather than in `messages.ts` for the reason that table keeps proving: it is at its ceiling,
 * and copy for one domain belongs in one file beside the test that keeps the causes from collapsing.
 */
import type { FallbackFrom } from '../../../shared/engines'

export type CopyLanguage = 'zh-CN' | 'en'

/** The names a sentence must carry, already composed by the caller in the reader's language. */
export interface FallbackNames {
  /** The runner the conversation stored, e.g. `Codex`. */
  previous: string
  /** The model it stored there, e.g. `默认`. Empty when the record carried none. */
  previousModel: string
  /** What runs now, engine and model together, e.g. `Claude Code · 默认`. */
  running: string
}

type Sentence = (names: FallbackNames) => string

const zh: Record<FallbackFrom['why'], Sentence> = {
  'engine-missing': (n) => `你上次用的是 ${n.previous}，这台机器上没找到它，本次先用 ${n.running}。`,
  'engine-unavailable': (n) => `你上次用的是 ${n.previous}，它现在跑不了，本次先用 ${n.running}。`,
  'model-gone': (n) => `你上次用的是 ${n.previous} · ${n.previousModel}，这个模型它已经不提供了，本次先用 ${n.running}。`
}

const en: Record<FallbackFrom['why'], Sentence> = {
  'engine-missing': (n) =>
    `You last used ${n.previous}, which is not on this machine; this reply runs on ${n.running}.`,
  'engine-unavailable': (n) =>
    `You last used ${n.previous}, which cannot run right now; this reply runs on ${n.running}.`,
  'model-gone': (n) =>
    `You last used ${n.previous} · ${n.previousModel}, a model it no longer offers; this reply runs on ${n.running}.`
}

/**
 * The sentence for one fallback, in the reader's language.
 *
 * Exhaustive by construction: the tables are keyed by `why`, so a fourth cause is a compile error here
 * instead of a silent reuse of whichever sentence happened to be last.
 */
export const fallbackSentence = (
  from: FallbackFrom,
  names: FallbackNames,
  lang: CopyLanguage = 'zh-CN'
): string => (lang === 'zh-CN' ? zh : en)[from.why](names)
