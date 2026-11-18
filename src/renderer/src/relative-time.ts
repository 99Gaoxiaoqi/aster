/**
 * "How long ago", in words.
 *
 * Coarse on purpose: an exact timestamp invites the reader to believe it is precise, while what they
 * need to know is "recently" versus "months ago".
 *
 * The words come from the caller. Keeping them here would mean this function is the one place that
 * cannot be translated, and it is used by two surfaces - so it would pin both of them to one language.
 */

export type Translate = (key: string, params?: Record<string, string | number>) => string

export const describeAge = (updatedAt: number, now: number, t: Translate): string => {
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60000)
  if (minutes < 1) return t('age.justNow')
  if (minutes < 60) return t('age.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('age.hours', { count: hours })
  return t('age.days', { count: Math.floor(hours / 24) })
}
