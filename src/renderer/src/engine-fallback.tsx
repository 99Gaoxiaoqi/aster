/**
 * The one line under the composer that says which runner you had, and which one is running instead.
 *
 * A component rather than four lines inside `agent-panel.tsx`: that file is at its line ceiling, and the
 * three pieces it needs (the stored runner's name, its model, the current line) are all lookups the
 * panel already has helpers for. Keeping the composition here means the sentence's inputs are named
 * where the sentence is, instead of being positional arguments threaded through a 1,500-line file.
 *
 * What it replaces: `t('agent.selectionProvisional', { engine, model })` - "CLI 未就绪，本次用 Claude
 * Code · 默认". That sentence named only the stand-in. Somebody who opened a Codex conversation and got
 * Claude Code was told nothing about Codex.
 */
import { modelInfoOf } from '../../shared/engines'
import type { EngineInfo, FallbackFrom } from '../../shared/engines'
import { engineLabel, modelLabel } from './engine-label'
import { fallbackSentence } from './copy/fallback-engine'
import { useLanguage, useTranslate } from './use-i18n'

export const FallbackNote = ({
  from,
  engines,
  running
}: {
  readonly from: FallbackFrom
  readonly engines: readonly EngineInfo[]
  /** What runs now, engine and model together - the panel already composed this for the pill. */
  readonly running: string
}): React.ReactElement => {
  const language = useLanguage()
  const t = useTranslate()
  const storedModel = modelInfoOf(engines, { engineId: from.engineId, model: from.model })
  // The destination is spelled with the settings page's own labels, not hard-coded here: a renamed
  // settings section must not leave this sentence pointing at a screen that no longer goes by that name.
  const where = `${t('settings.title')} › ${t('settings.agentSection')} › ${t('settings.enginesTitle')}`
  return (
    <p className="selection-provisional">
      {fallbackSentence(
        from,
        {
          previous: engineLabel(from.engineId, from.engineName, t),
          previousModel: from.model === '' ? '' : modelLabel(storedModel, from.model, t),
          running,
          where
        },
        language
      )}
    </p>
  )
}
