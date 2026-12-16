/**
 * The words the Settings › Agent pane uses for its engine and model pickers.
 *
 * In `copy/` rather than `messages.ts` for the reason that keeps coming back: that table is frozen at
 * its ceiling, and copy for one domain belongs beside the test that holds the mapping.
 *
 * Two rules this file exists to keep:
 *
 *   - The card groups its rows into "ours" and "on this computer", because that is the difference a
 *     person acts on: one needs the block above filled in, the other needs a command installed. A
 *     single flat list made the two Aster rows look like two products.
 *   - Every ready row says what it is in one plain sentence, and the two Aster rows say why there are
 *     two of them. That question was asked about this exact list; a name plus a state word never
 *     answered it.
 *
 * A row this build does not know gets no sentence rather than a generic one: the text would have to
 * claim something about a runner nobody has described yet.
 */
import type { EngineSettingsGroupKind } from '../../../shared/engine-settings'
import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE } from '../../../shared/engines'
import type { CopyLanguage } from './engine-status'

const groupZh: Record<EngineSettingsGroupKind, string> = {
  builtin: 'Aster 内置',
  cli: '这台电脑上的命令行引擎'
}

const groupEn: Record<EngineSettingsGroupKind, string> = {
  builtin: 'Built into Aster',
  cli: 'Command-line engines on this computer'
}

export const engineGroupLabel = (kind: EngineSettingsGroupKind, language: CopyLanguage = 'zh-CN'): string =>
  (language === 'zh-CN' ? groupZh : groupEn)[kind]

/** The engines this build can describe; anything else gets no sentence. */
type DescribedEngine = typeof PI_ENGINE | typeof DIRECT_ENGINE | typeof CLAUDE_ENGINE | typeof CODEX_ENGINE

const aboutZh: Record<DescribedEngine, string> = {
  [PI_ENGINE]: 'Aster 自带的默认实现：会按模型协商思考强度，日常用它就行。',
  [DIRECT_ENGINE]:
    'Aster 自带的直连实现：按 OpenAI / Anthropic 的原始协议直接发请求，不发思考强度参数。某个模型在默认实现下表现不对时，换它试试。',
  [CLAUDE_ENGINE]: '用这台电脑上装好的 claude 命令跑，花的是你自己的 Claude 订阅额度；它收不到输入框里的图片。',
  [CODEX_ENGINE]: '用这台电脑上装好的 codex 命令跑，花的是你自己的 Codex 额度；它收不到输入框里的图片。'
}

const aboutEn: Record<DescribedEngine, string> = {
  [PI_ENGINE]: "Aster's built-in default: negotiates a thinking level with the model, and is the one to use day to day.",
  [DIRECT_ENGINE]:
    "Aster's built-in direct runner: speaks the plain OpenAI / Anthropic protocol and sends no thinking level. Try it when a model misbehaves on the default runner.",
  [CLAUDE_ENGINE]:
    'Runs the claude command installed on this computer on your own Claude subscription; it cannot receive images from the composer.',
  [CODEX_ENGINE]:
    'Runs the codex command installed on this computer on your own Codex quota; it cannot receive images from the composer.'
}

const described = (id: string): id is DescribedEngine => Object.prototype.hasOwnProperty.call(aboutZh, id)

/** One plain sentence about an engine, or null for a runner this build cannot describe. */
export const engineAboutSentence = (id: string, language: CopyLanguage = 'zh-CN'): string | null => {
  if (!described(id)) return null
  return (language === 'zh-CN' ? aboutZh : aboutEn)[id]
}

/** The label in front of a row's model picker; the row's engine name carries the rest of the name. */
const modelPick: Record<CopyLanguage, string> = { 'zh-CN': '模型', en: 'Model' }

export const engineModelPickLabel = (language: CopyLanguage = 'zh-CN'): string => modelPick[language]

/**
 * Where a row that needs setup sends a person.
 *
 * Both cases in this state are the same job: the built-in runners wait on the provider block above,
 * and a CLI Aster found without models is waiting on the same block (a CLI's models come from its own
 * answer). Saying "go to the card above" is the step the old row was missing.
 */
const needsConfigNext: Record<CopyLanguage, string> = {
  'zh-CN': '到上面「Agent」那张卡里填好地址、密钥和模型，这一行就能用了。',
  en: 'Fill in the address, key and model in the Agent card above, and this engine can run.'
}

export const engineNeedsConfigNext = (language: CopyLanguage = 'zh-CN'): string => needsConfigNext[language]

/** The dropdown row that swaps the list for a text field: probing is a convenience, never the only door. */
const modelCustom: Record<CopyLanguage, string> = { 'zh-CN': '自定义…', en: 'Custom…' }

export const providerModelCustomLabel = (language: CopyLanguage = 'zh-CN'): string => modelCustom[language]

/** The text field's own name, so the card has one "模型" control and one "模型 id" field, not two "模型". */
const modelCustomField: Record<CopyLanguage, string> = { 'zh-CN': '模型 id', en: 'Model id' }

export const providerModelCustomFieldLabel = (language: CopyLanguage = 'zh-CN'): string =>
  modelCustomField[language]

const modelHint: Record<CopyLanguage, string> = {
  'zh-CN': '列表来自上面地址探测到的模型；没有你要的，就选「自定义…」直接填模型 id。',
  en: 'The list holds the models the address above reported. If yours is missing, choose Custom… and type its id.'
}

export const providerModelHint = (language: CopyLanguage = 'zh-CN'): string => modelHint[language]
