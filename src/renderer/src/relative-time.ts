/**
 * "How long ago", in words.
 *
 * Coarse on purpose: an exact timestamp invites the reader to believe it is precise, while what they
 * need to know is "recently" versus "months ago".
 *
 * Lives on its own because two surfaces now show ages, and a second copy of a rounding rule is a
 * second answer to "how old is this".
 */
export const describeAge = (updatedAt: number, now: number): string => {
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  return Math.floor(hours / 24) + ' 天前'
}
