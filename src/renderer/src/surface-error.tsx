/**
 * Turn a thrown value into the sentence a person should read.
 *
 * A throw in the main process crosses IPC as
 *
 *   "Error invoking remote method 'aster:tabs:takeOver': Error: The requested tab has closed."
 *
 * The envelope names our own channel and repeats the word "Error"; neither helps someone who
 * just clicked something and wants to know why nothing happened. The main process's own
 * sentence is the part worth showing, so strip the envelope and keep that.
 *
 * This lives in its own module because the leak was fixed in one place and immediately turned
 * up in five more: every `window.aster.*` call that surfaces its rejection to the user has the
 * same envelope in it. A helper that only one catch can reach is a helper that will be missed.
 */
import { useLanguage } from './use-i18n'
import { engineFailureQuote, engineFailureSentence } from './copy/engine-failure'
import type { EngineFailure } from '../../shared/engine-failure'

export const readableError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error)
  const unwrapped = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?([\s\S]*)$/.exec(raw)
  return (unwrapped?.[1] ?? raw).trim()
}

/**
 * The engine-failure surface: our sentence, then the engine's own words in a quieter line.
 *
 * It lives here rather than beside its copy because this is the module every error surface already
 * imports, and the panel is at its line ceiling: one import, one line of markup, no third spelling of
 * "show an error".
 */
export const EngineFailureNote = ({ failure }: { readonly failure: EngineFailure }): React.ReactElement => {
  const language = useLanguage()
  const quote = engineFailureQuote(failure)
  return (
    <div className="agent-error">
      {engineFailureSentence(failure, language)}
      {quote === '' ? null : <span className="agent-error-quote">{quote}</span>}
    </div>
  )
}
