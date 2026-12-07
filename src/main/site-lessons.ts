/**
 * What the agent has learned about sites, as the Skills page lists it.
 *
 * The learned notes are ordinary site skills (`sites` in the frontmatter) written by
 * `agent/site-learning.ts`, so the list is read from the same folder as every other skill. The count of
 * runs that taught each site lives beside the skills (`.site-learning.json`), not inside the file: a
 * note that carries "learned from 4 runs" would have to be rewritten every time it is read.
 *
 * Only skills with a taught host are listed. A skill about `github.com` that the person wrote by hand is
 * an ordinary skill; it belongs in My skills, not under what the agent found out on its own.
 */
import { coversHost, normaliseSite } from '../shared/skill-file'
import type { SiteLessonRow } from '../shared/ipc'

export interface SiteLessonSkill {
  name: string
  file: string
  updatedAt: number
  description: string
  sites: readonly string[]
}

/**
 * The rows, one per learned skill, ordered by the most recently updated first.
 *
 * A skill may name a site and its subdomains; each taught host is counted, and the row shows the site
 * the skill itself names. That keeps "learned from 3 runs" honest when the runs were spread over
 * `github.com` and `gist.github.com`.
 */
export const siteLessons = (
  skills: readonly SiteLessonSkill[],
  runs: Readonly<Record<string, number>>
): SiteLessonRow[] => {
  const taught = Object.entries(runs)
    .map(([host, count]) => [normaliseSite(host), count] as const)
    .filter(([host, count]) => host !== '' && Number.isFinite(count) && count > 0)
  if (taught.length === 0) return []
  const rows: SiteLessonRow[] = []
  for (const skill of skills) {
    const sites = skill.sites.map(normaliseSite).filter((site) => site !== '')
    if (sites.length === 0) continue
    let total = 0
    let firstHost = ''
    for (const [host, count] of taught) {
      if (sites.some((site) => coversHost(site, host))) {
        total += count
        if (firstHost === '') firstHost = host
      }
    }
    if (total === 0) continue
    rows.push({
      name: skill.name,
      file: skill.file,
      host: firstHost,
      runs: total,
      updatedAt: skill.updatedAt,
      description: skill.description
    })
  }
  return rows.sort((left, right) => right.updatedAt - left.updatedAt)
}
