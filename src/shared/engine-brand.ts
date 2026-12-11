/**
 * Which brand a model belongs to, for the composer menu's section headers.
 *
 * There is no brand field on disk, and there cannot be one: Aster has a single gateway, so every
 * model in the catalog hangs off the same provider. The only thing that separates them is the model
 * id's prefix, which is why this file is a prefix table rather than a lookup into the provider block.
 *
 * Two rules the table exists to keep:
 *
 *   - A prefix this build does not know is **not** guessed at. `brandOf` answers `null`, the caller
 *     flattens those rows above the first header, and no 「其他」 heading is ever invented - a section
 *     called "other" would be a claim about the model's brand that nobody made.
 *   - Matching is case-insensitive, because the same gateway answers `DeepSeek-...` and `deepseek-...`
 *     depending on which model was configured. Two spellings of one brand must not become two sections.
 *
 * The id is normalised the way `modelFamily` in `engines.ts` normalises it - trim, lowercase, drop a
 * leading `vendor/` segment - so one id has one family in both files. The real list needs that: the
 * gateway answers `910c/glm-5.3` next to `glm-5.3`, and splitting those into two sections would put the
 * same model on two rows of the same menu.
 *
 * A brand token ends at the first character that is not a letter, not at a dash. Ids the gateway
 * returns are not uniform about it (`qwen3.8-max` has no dash, and `withConfiguredModel` passes a
 * configured id through unchanged), so a dash boundary would file real Qwen models as unknown.
 */
import type { EngineModelInfo } from './engines'

/** The brands this build can name, in the order a menu would list them if nothing else decided. */
export const ENGINE_BRANDS = ['DeepSeek', 'GLM', 'Qwen', 'MiMo', 'Kimi', 'MiniMax'] as const

export type EngineBrand = (typeof ENGINE_BRANDS)[number]

/**
 * Brand token -> the name the section header shows. Ordered; first match wins.
 *
 * The token is a word, not a prefix with a delimiter: it matches only where the next character is not
 * a letter, so `qwen3.8-max` is Qwen while `xdeepseek-v4` is still unknown.
 */
const BRAND_TOKENS: readonly { token: string; brand: EngineBrand }[] = [
  { token: 'deepseek', brand: 'DeepSeek' },
  { token: 'glm', brand: 'GLM' },
  { token: 'qwen', brand: 'Qwen' },
  { token: 'mimo', brand: 'MiMo' },
  { token: 'kimi', brand: 'Kimi' },
  { token: 'minimax', brand: 'MiniMax' }
]

/**
 * The brand a model id names, or `null` when this build does not recognise the prefix.
 *
 * `null` is a real answer, not a failure: the caller renders those rows without a header instead of
 * filing them under a name nobody chose.
 */
export const brandOf = (modelId: string): EngineBrand | null => {
  const id = modelId
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, '')
  if (id === '') return null
  return (
    BRAND_TOKENS.find(({ token }) => id.startsWith(token) && !/^[a-z]/.test(id.slice(token.length)))
      ?.brand ?? null
  )
}

/** One section of the model list: a brand header, or the headerless run at the top. */
export interface BrandSection {
  /** `null` is the headerless run of models whose prefix this build does not know. */
  brand: EngineBrand | null
  models: EngineModelInfo[]
}

/**
 * The model list split into sections, unknown-prefix rows first and headerless.
 *
 * Order inside a section is the catalog's, and sections keep first-appearance order: the menu is a
 * view of what the gateway answered, so re-sorting it here would make the list disagree with itself
 * between two openings. The headerless run is first because it has nothing to sort against - putting
 * it anywhere else would imply it belonged to the section above it.
 */
export const groupModelsByBrand = (models: readonly EngineModelInfo[]): BrandSection[] => {
  const unknown: EngineModelInfo[] = []
  const known = new Map<EngineBrand, EngineModelInfo[]>()
  for (const model of models) {
    const brand = brandOf(model.id)
    if (brand === null) {
      unknown.push(model)
      continue
    }
    const section = known.get(brand)
    if (section === undefined) known.set(brand, [model])
    else section.push(model)
  }
  const sections: BrandSection[] = [...known].map(([brand, list]) => ({ brand, models: list }))
  return unknown.length > 0 ? [{ brand: null, models: unknown }, ...sections] : sections
}
