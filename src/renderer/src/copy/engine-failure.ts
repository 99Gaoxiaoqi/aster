/**
 * What the panel says when an engine turn fails.
 *
 * One sentence per cause, in the reader's language, with the four facts that decide who has to act:
 * which engine, which model, which status, which host. The engine's own words come after it, quoted
 * unchanged - the sentence says what we made of them, the quote says what they were.
 *
 * Lives here rather than in `messages.ts` on purpose: that table is at its ceiling and has become the
 * place every new sentence must negotiate for room. Copy for one domain belongs in one file, next to
 * the test that keeps two causes from collapsing into the same wording.
 */
import type { EngineFailure } from '../../../shared/engine-failure'

export type CopyLanguage = 'zh-CN' | 'en'

type Sentence = (failure: EngineFailure) => string

const zh: Record<EngineFailure['code'], Sentence> = {
  'model-unrecognized': (f) =>
    `端点 ${f.endpointHost} 不认识模型 ${f.model || '（未指定）'}（${f.status ?? '无状态码'}）：在设置里换一个这个端点提供的模型，或把引擎的默认模型改成可用的那个。`,
  'no-credit': (f) =>
    `端点 ${f.endpointHost} 拒绝了这个请求：账号额度不足或未开通（${f.status ?? '无状态码'}）。换一个有余额的 key，或改用别的端点。`,
  gateway: (f) =>
    `连不上端点 ${f.endpointHost}（${f.status ?? '无状态码'}）：网络或网关的问题，不是你配错了。等一会儿或换端点再试。`,
  unknown: (f) =>
    `引擎 ${f.model ? '在模型 ' + f.model + ' 上' : ''}返回了 ${f.status ?? '一个错误'}，端点 ${f.endpointHost} 的回复里没有可识别的原因。`
}

const en: Record<EngineFailure['code'], Sentence> = {
  'model-unrecognized': (f) =>
    `The endpoint ${f.endpointHost} does not know the model ${f.model || '(none named)'} (${f.status ?? 'no status'}): pick a model this endpoint serves, or point the engine's default at one it does.`,
  'no-credit': (f) =>
    `The endpoint ${f.endpointHost} refused the request: the account has no credit or is not enabled (${f.status ?? 'no status'}). Use a key with balance, or another endpoint.`,
  gateway: (f) =>
    `Could not reach ${f.endpointHost} (${f.status ?? 'no status'}): a network or gateway problem, not a misconfiguration. Wait, or try another endpoint.`,
  unknown: (f) =>
    `The engine${f.model ? ' on model ' + f.model : ''} returned ${f.status ?? 'an error'} and ${f.endpointHost} said nothing we recognise.`
}

/** The sentence for one failure, in one language. Exhaustive by construction: the tables are keyed by code. */
export const engineFailureSentence = (failure: EngineFailure, lang: CopyLanguage = 'zh-CN'): string =>
  (lang === 'zh-CN' ? zh : en)[failure.code](failure)

/** The engine's own words, quoted, or empty when there is nothing to quote. */
export const engineFailureQuote = (failure: EngineFailure): string =>
  failure.engineSay === '' ? '' : `「${failure.engineSay}」`
