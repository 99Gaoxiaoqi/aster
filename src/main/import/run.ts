/**
 * The order an import runs in, and the two rules that make it safe.
 *
 * Each category is independent. A cookies failure (an app-bound profile, a locked database) must not
 * stop bookmarks; the person came for as much as can come, and one failed category with its own sentence
 * is recoverable, while "the whole import failed" hides what did work.
 *
 * One import at a time. Two would copy extension data over each other and install the same extension
 * side by side, and the second would be refused by Chromium halfway through. The second caller gets a
 * real answer - "already running" - rather than a queue it cannot see.
 */
import type {
  ImportCategory,
  ImportCategoryResult,
  ImportProfileChoice,
  ImportProfileResult,
  ImportRequest,
  ImportSourceId,
  ImportStatus
} from '../../shared/import'
import { isProfileId } from '../../shared/profiles'

/** One source profile and the Aster profile its data lands in. */
export interface ImportPlanEntry {
  sourceDir: string
  targetProfileId: string
  targetProfileName: string
  categories: readonly ImportCategory[]
}

export type CategoryOutcome = {
  status: ImportStatus
  imported: number
  skipped: number
  failed: number
  message?: string
  problems?: string[]
}

export const emptyOutcome = (status: ImportStatus, message?: string): CategoryOutcome => ({
  status,
  imported: 0,
  skipped: 0,
  failed: 0,
  ...(message === undefined ? {} : { message })
})

/** Keep a list of failure reasons useful on screen: the first few, then a count. */
const bounded = (problems: readonly string[], limit = 5): string[] =>
  problems.length <= limit
    ? [...problems]
    : [...problems.slice(0, limit), `还有 ${problems.length - limit} 条问题`]

/**
 * Run every planned profile, category by category. `runCategory` receives the entry, so a caller can key
 * a per-target session, store or writer without this module knowing about Electron.
 */
export const runImportPlan = async (
  entries: readonly ImportPlanEntry[],
  runCategory: (entry: ImportPlanEntry, category: ImportCategory) => Promise<CategoryOutcome>,
  onProgress?: (profileIndex: number, result: ImportCategoryResult) => void
): Promise<ImportProfileResult[]> => {
  const results: ImportProfileResult[] = []
  for (const [profileIndex, entry] of entries.entries()) {
    const categories: ImportCategoryResult[] = []
    for (const category of entry.categories) {
      let outcome: CategoryOutcome
      try {
        outcome = await runCategory(entry, category)
      } catch (error) {
        outcome = emptyOutcome('failed', error instanceof Error ? error.message : String(error))
      }
      const result: ImportCategoryResult = {
        category,
        status: outcome.status,
        imported: outcome.imported,
        skipped: outcome.skipped,
        failed: outcome.failed,
        ...(outcome.message === undefined ? {} : { message: outcome.message }),
        ...(outcome.problems === undefined || outcome.problems.length === 0
          ? {}
          : { problems: bounded(outcome.problems) })
      }
      categories.push(result)
      onProgress?.(profileIndex, result)
    }
    results.push({
      sourceDir: entry.sourceDir,
      targetProfileId: entry.targetProfileId,
      targetProfileName: entry.targetProfileName,
      results: categories
    })
  }
  return results
}

/**
 * How many profiles a request will fill: the first source profile goes to `defaultProfileId`, every later
 * one gets a new Aster profile named after the source. Kept pure so the mapping can be tested without a
 * profile store; the caller makes the profiles it names.
 */
export const planTargetProfiles = (
  choices: readonly ImportProfileChoice[],
  defaultProfileId: string
): Array<{ sourceDir: string; profileName: string; kind: 'default' | 'create'; targetProfileId?: string }> =>
  choices.map((choice, index) =>
    index === 0
      ? { sourceDir: choice.profileDir, profileName: '', kind: 'default', targetProfileId: defaultProfileId }
      : {
          sourceDir: choice.profileDir,
          profileName: choice.profileName?.trim() || `导入 ${choice.profileDir}`,
          kind: 'create'
        }
  )

/** The one import in flight, by key. `null` means one is already running. */
const runningImports = new Set<string>()

/** Take the import lock, or null when it is held. The returned function is safe to call twice. */
export const acquireImport = (key = 'import'): (() => void) | null => {
  if (runningImports.has(key)) return null
  runningImports.add(key)
  let released = false
  return () => {
    if (released) return
    released = true
    runningImports.delete(key)
  }
}

/** For tests and for the surface's "is it running" question. */
export const importRunning = (key = 'import'): boolean => runningImports.has(key)

const SOURCE_IDS: Record<ImportSourceId, true> = {
  chrome: true,
  edge: true,
  brave: true,
  vivaldi: true,
  arc: true,
  dia: true
}
const CATEGORIES: Record<ImportCategory, true> = {
  cookies: true,
  bookmarks: true,
  history: true,
  tabs: true,
  extensions: true
}

export const isImportSourceId = (value: unknown): value is ImportSourceId =>
  typeof value === 'string' && SOURCE_IDS[value as ImportSourceId] === true

const isImportCategory = (value: unknown): value is ImportCategory =>
  typeof value === 'string' && CATEGORIES[value as ImportCategory] === true

/**
 * A request from the renderer, narrowed to what this module will act on.
 *
 * `profileDir` becomes a path under the source browser's root, so it must be one directory name: `..`,
 * a slash, a colon or an empty string would reach outside the profile and could read another profile -
 * or another user's files. Categories are checked against the known five so an unknown one cannot turn
 * into a silent no-op.
 */
export const importRequestOf = (raw: unknown, defaultProfileId: string): ImportRequest | null => {
  if (typeof raw !== 'object' || raw === null) return null
  if (!('sourceId' in raw) || !isImportSourceId(raw.sourceId)) return null
  const sourceId = raw.sourceId
  if (!('profiles' in raw) || !Array.isArray(raw.profiles) || raw.profiles.length === 0) return null
  const seen = new Set<string>()
  const profiles: ImportProfileChoice[] = []
  for (const entry of raw.profiles) {
    if (typeof entry !== 'object' || entry === null) return null
    if (!('profileDir' in entry) || typeof entry.profileDir !== 'string') return null
    const dir = entry.profileDir
    if (dir === '' || dir === '.' || dir === '..' || /[\\/:]/.test(dir) || seen.has(dir)) return null
    if (!('categories' in entry) || !Array.isArray(entry.categories)) return null
    const categories = entry.categories.filter(isImportCategory)
    if (categories.length === 0) return null
    const profileName =
      'profileName' in entry && typeof entry.profileName === 'string' ? entry.profileName.slice(0, 40) : undefined
    const targetProfileId =
      'targetProfileId' in entry &&
      typeof entry.targetProfileId === 'string' &&
      isProfileId(entry.targetProfileId) &&
      entry.targetProfileId !== defaultProfileId
        ? entry.targetProfileId
        : undefined
    seen.add(dir)
    profiles.push({
      profileDir: dir,
      categories,
      ...(profileName === undefined ? {} : { profileName }),
      ...(targetProfileId === undefined ? {} : { targetProfileId })
    })
  }
  return { sourceId, profiles }
}
