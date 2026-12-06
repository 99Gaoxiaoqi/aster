/**
 * The import itself: one source profile's categories, brought into one Aster profile.
 *
 * The reading that can be slow or block (Local State, SQLite snapshots, session files, decryption) runs in
 * the import worker. The writing runs here, on the main thread, where the sessions, bookmark store, history
 * file and extension manager live. The two are joined by plain data only.
 *
 * Every category is attempted on its own and answers with counts. A failure in one never decides another,
 * because the person came for as much as can come, and a sentence naming which part failed is actionable
 * where "import failed" is not.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Session } from 'electron'

import type {
  ImportCategory,
  ImportCategoryResult,
  ImportRequest,
  ImportRunResult,
  ImportSourceId
} from '../../shared/import'
import { parseBookmarks } from '../browser-import'
import {
  builtinSqliteDriver,
  describeHistoryResult,
  importHistoryToTemp,
  readHistoryRows,
  toImportedRecords
} from '../history-import'
import { appendImportedHistory } from '../imported-history-store'
import type { ArcSidebar } from './arc-sidebar'
import { writeCookies } from './cookie-writer'
import { importExtensionData, importExtensionFiles } from './extension-copy'
import { isNewerExtensionVersion, planExtension } from './extensions'
import { emptyOutcome, runImportPlan, type CategoryOutcome, type ImportPlanEntry } from './run'
import type { SessionWindow } from './snss'
import { runImportTask } from './worker-client'

/** The store operations a bookmark import needs; `BookmarkStore` satisfies this. */
export interface BookmarkTarget {
  list: () => ReadonlyArray<{ url: string; title: string }>
  add: (url: string, title: string) => unknown
}

/** One Aster profile the import writes into. */
export interface ImportProfileTarget {
  profileId: string
  profileName: string
  session: Session
  /** Where this profile's extension storage lives; null when it has no extension support. */
  storagePath: string | null
  /** The shared Extensions folder, when this profile loads extensions (Default today). */
  extensionsPath: string | null
  /** This profile's imported-history file, own file so the source visit times survive. */
  historyFile: string
  bookmarks: BookmarkTarget
  installedExtensionIds: () => Set<string>
  installedExtensionVersion: (id: string) => string | undefined
  loadExtension: (folder: string) => Promise<{ id: string }>
  unloadExtension: (id: string) => void
  isExtensionLoaded: (id: string) => boolean
  pinExtensions: (ids: readonly string[]) => void
  /** Open one source window's tabs; returns how many were opened. */
  openWindows: (windows: readonly SessionWindow[]) => number
  /** Arc's sidebar as this app's spaces; returns how many tabs were opened. */
  openArc: (sidebar: ArcSidebar) => number
}

export interface PreparedProfile {
  entry: ImportPlanEntry
  target: ImportProfileTarget | null
  /** Why no target could be made; every category is then reported skipped with this. */
  problem?: string
}

export interface ImportHost {
  sourceRoot: (sourceId: ImportSourceId) => string | null
  /** Make (or find) the profiles and spaces this request fills. */
  prepare: (request: ImportRequest) => Promise<PreparedProfile[]>
  /** Called after a history import added rows, for the address bar's learning pass. */
  historyImported?: () => void
}

const EXTENSION_MESSAGE = '扩展只在默认配置文件里运行；其他配置文件的扩展没有被复制。'

/**
 * Run a request. The caller holds the single-import lock; this function assumes it is the only one
 * writing, which is what lets extension copying and cookie writing be simple.
 */
export class ImportCoordinator {
  constructor(private readonly host: ImportHost) {}

  async run(request: ImportRequest): Promise<ImportRunResult> {
    const sourceRoot = this.host.sourceRoot(request.sourceId)
    if (sourceRoot === null) throw new Error('找不到这个浏览器的数据目录')
    const prepared = await this.host.prepare(request)
    const targets = new Map<PreparedProfile, ImportProfileTarget>()
    const entries: ImportPlanEntry[] = []
    for (const item of prepared) {
      if (item.target !== null) targets.set(item, item.target)
      entries.push(item.entry)
    }

    const results = await runImportPlan(entries, async (entry, category) => {
      const owner = prepared.find((item) => item.entry === entry)
      const target = owner === undefined ? undefined : targets.get(owner)
      if (target === undefined) {
        return emptyOutcome('skipped', owner?.problem ?? '无法为这个源配置文件建立目标配置文件。')
      }
      return this.runCategory(entry, category, target, request.sourceId, sourceRoot)
    })

    // A target that could not be made still answers: its categories are skipped with the reason, rather
    // than the run ending with only some profiles in it and no word about the rest.
    for (const item of prepared) {
      if (item.target !== null) continue
      const index = results.findIndex(
        (result) => result.sourceDir === item.entry.sourceDir && result.targetProfileId === item.entry.targetProfileId
      )
      const skipped = {
        sourceDir: item.entry.sourceDir,
        targetProfileId: item.entry.targetProfileId,
        targetProfileName: item.entry.targetProfileName,
        results: item.entry.categories.map((category): ImportCategoryResult => ({
          category,
          status: 'skipped',
          imported: 0,
          skipped: 0,
          failed: 0,
          message: item.problem ?? '无法为这个源配置文件建立目标配置文件。'
        }))
      }
      if (index === -1) results.push(skipped)
      else results[index] = skipped
    }
    return { profiles: results }
  }

  private async runCategory(
    entry: ImportPlanEntry,
    category: ImportCategory,
    target: ImportProfileTarget,
    sourceId: ImportSourceId,
    sourceRoot: string
  ): Promise<CategoryOutcome> {
    if (category === 'cookies') return this.importCookies(entry, target, sourceRoot)
    if (category === 'bookmarks') return this.importBookmarks(entry, target, sourceRoot)
    if (category === 'history') return this.importHistory(entry, target, sourceRoot)
    if (category === 'tabs') return this.importTabs(entry, target, sourceId, sourceRoot)
    return this.importExtensions(entry, target, sourceRoot)
  }

  private async importCookies(
    entry: ImportPlanEntry,
    target: ImportProfileTarget,
    sourceRoot: string
  ): Promise<CategoryOutcome> {
    const extraction = await runImportTask({
      type: 'cookies',
      sourceRoot,
      profileDir: entry.sourceDir
    })
    const written = extraction.cookies.length === 0
      ? { imported: 0, alreadyPresent: 0, rejected: 0, reasons: [] as string[] }
      : await writeCookies(target.session, extraction.cookies)
    const skipped = written.alreadyPresent + extraction.expired + extraction.appBound
    const failed = extraction.undecryptable + written.rejected
    const parts: string[] = []
    if (extraction.appBound > 0) {
      parts.push(`${extraction.appBound} 个 Cookie 受浏览器自身保护（v20），无法导出；这些站点需要重新登录`)
    }
    if (extraction.expired > 0) parts.push(`${extraction.expired} 个已经过期`)
    if (written.alreadyPresent > 0) parts.push(`${written.alreadyPresent} 个本机已经有了`)
    if (extraction.keyProblem !== undefined) parts.push(extraction.keyProblem)
    const status = failed > 0 && written.imported === 0 ? 'failed' : failed > 0 ? 'partial' : 'done'
    return {
      status,
      imported: written.imported,
      skipped,
      failed,
      ...(parts.length === 0 ? {} : { message: parts.join('；') }),
      ...(written.reasons.length === 0 ? {} : { problems: written.reasons })
    }
  }

  private importBookmarks(
    entry: ImportPlanEntry,
    target: ImportProfileTarget,
    sourceRoot: string
  ): CategoryOutcome {
    const file = join(sourceRoot, entry.sourceDir, 'Bookmarks')
    if (!existsSync(file)) return emptyOutcome('skipped', '没有找到书签文件')
    const text = readFileSync(file, 'utf8')
    const parsed = parseBookmarks(text)
    if (!parsed.readable) return emptyOutcome('skipped', '书签文件的格式和预期不同')
    const existing = new Set(target.bookmarks.list().map((bookmark) => bookmark.url))
    let added = 0
    for (const bookmark of parsed.bookmarks) {
      if (existing.has(bookmark.url)) continue
      if (target.bookmarks.add(bookmark.url, bookmark.title) !== null) {
        added += 1
        existing.add(bookmark.url)
      }
    }
    return {
      status: 'done',
      imported: added,
      skipped: parsed.bookmarks.length - added,
      failed: 0,
      ...(parsed.problems.length === 0 ? {} : { problems: parsed.problems })
    }
  }

  private importHistory(
    entry: ImportPlanEntry,
    target: ImportProfileTarget,
    sourceRoot: string
  ): CategoryOutcome {
    const source = join(sourceRoot, entry.sourceDir, 'History')
    if (!existsSync(source)) return emptyOutcome('skipped', '没有找到历史记录')
    const driver = builtinSqliteDriver()
    if (driver === undefined) return emptyOutcome('failed', '这个运行环境里没有可用的 SQLite 读取器')
    const result = importHistoryToTemp(source, {
      makeTempDir: () => mkdtempSync(join(tmpdir(), 'aster-history-')),
      copyPath: (directory) => join(directory, 'History'),
      copy: (from, to) => copyFileSync(from, to),
      readRows: (path) => readHistoryRows(driver.open(path)),
      removeDir: (directory) => rmSync(directory, { recursive: true, force: true })
    })
    if (result.status !== 'ok') return emptyOutcome('failed', describeHistoryResult(result))
    const appended = appendImportedHistory(target.historyFile, toImportedRecords(result.rows))
    this.host.historyImported?.()
    return {
      status: 'done',
      imported: appended.added,
      skipped: appended.skipped,
      failed: 0,
      ...(appended.problems.length === 0 ? {} : { problems: [...appended.problems] })
    }
  }

  private async importTabs(
    entry: ImportPlanEntry,
    target: ImportProfileTarget,
    sourceId: ImportSourceId,
    sourceRoot: string
  ): Promise<CategoryOutcome> {
    if (sourceId === 'arc') {
      const sidebar = await runImportTask({ type: 'arc', sourceRoot, profileDir: entry.sourceDir })
      const tabs = sidebar.spaces.reduce((total, space) => total + space.pinned.length + space.today.length, 0)
      if (tabs > 0) {
        const opened = target.openArc(sidebar)
        return { status: 'done', imported: opened, skipped: Math.max(0, tabs - opened), failed: 0 }
      }
    }
    const windows = await runImportTask({ type: 'tabs', sourceRoot, profileDir: entry.sourceDir })
    const tabs = windows.reduce((total, window) => total + window.tabs.length, 0)
    if (tabs === 0) return emptyOutcome('skipped', '没有找到保存的会话，或会话里没有可打开的标签页')
    const opened = target.openWindows(windows)
    return {
      status: 'done',
      imported: opened,
      skipped: Math.max(0, tabs - opened),
      failed: 0,
      ...(opened < tabs ? { problems: [`${tabs - opened} 个标签页无法打开（地址不是网页）`] } : {})
    }
  }

  private async importExtensions(
    entry: ImportPlanEntry,
    target: ImportProfileTarget,
    sourceRoot: string
  ): Promise<CategoryOutcome> {
    if (target.extensionsPath === null || target.storagePath === null) {
      return emptyOutcome('skipped', EXTENSION_MESSAGE)
    }
    const profile = join(sourceRoot, entry.sourceDir)
    const sourceExtensions = await runImportTask({ type: 'extensions', sourceRoot, profileDir: entry.sourceDir })
    if (sourceExtensions.length === 0) return emptyOutcome('skipped', '来源浏览器里没有可导入的扩展')
    const installed = target.installedExtensionIds()
    let imported = 0
    let skipped = 0
    let failed = 0
    const problems: string[] = []
    const pinned: string[] = []

    for (const extension of sourceExtensions) {
      let plan = planExtension(extension, installed)
      // An installed extension whose source copy is newer is an update, not "already here". Same
      // version stays "already": the local copy may be the one the person repaired or updated.
      const installedVersion = target.installedExtensionVersion(extension.id)
      if (
        plan === 'already' &&
        extension.version !== undefined &&
        installedVersion !== undefined &&
        isNewerExtensionVersion(extension.version, installedVersion)
      ) {
        plan = 'install'
      }
      if (plan === 'already') {
        skipped += 1
        continue
      }
      if (plan === 'mv2') {
        skipped += 1
        problems.push(`${extension.name} 是 Manifest V2，当前浏览器不再运行它`)
        continue
      }
      if (extension.version === undefined || extension.sourceFolder === undefined) {
        failed += 1
        problems.push(`${extension.name} 没有可复制的版本目录`)
        continue
      }
      const copied = await importExtensionFiles(extension.sourceFolder, target.extensionsPath, {
        id: extension.id,
        version: extension.version
      })
      if (copied === 'missing') {
        failed += 1
        problems.push(`${extension.name} 的扩展文件不完整`)
        continue
      }
      if (copied === 'failed') {
        failed += 1
        problems.push(`${extension.name} 复制失败`)
        continue
      }
      // Settings and data first, so a first run starts with them and shows no welcome page.
      const data = await importExtensionData(profile, target.storagePath, extension.id)
      if (data === 'failed') problems.push(`${extension.name} 的设置数据没有完整复制`)
      const folder = join(target.extensionsPath, extension.id, `${extension.version}_0`)
      try {
        if (target.isExtensionLoaded(extension.id)) target.unloadExtension(extension.id)
        await target.loadExtension(folder)
        imported += 1
        pinned.push(extension.id)
      } catch {
        failed += 1
        problems.push(`${extension.name} 无法在这个浏览器里加载`)
        // The data stays: an extension that failed to load once may be fixed later, and dropping the
        // folders could remove settings the person already had before this import.
      }
    }
    if (pinned.length > 0) target.pinExtensions(pinned)
    return {
      status: failed > 0 && imported === 0 ? 'failed' : failed > 0 ? 'partial' : 'done',
      imported,
      skipped,
      failed,
      ...(problems.length === 0 ? {} : { problems })
    }
  }
}
