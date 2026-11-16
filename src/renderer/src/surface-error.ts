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
export const readableError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error)
  const unwrapped = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?([\s\S]*)$/.exec(raw)
  return (unwrapped?.[1] ?? raw).trim()
}
