/**
 * Detecting and reading another browser, off the main thread.
 *
 * On Welcome's first step the main thread used to read another browser's Local State, Profile
 * Preferences and a session file; on a machine with a large profile that is the moment every window
 * stops painting. A Node worker does it instead, and the UI keeps drawing its own spinner.
 *
 * Tasks are one-shot values (structured clone), not shared state. `sources` and `preview` never decrypt
 * a cookie; only the `cookies` task does, and its plaintext values go straight back to the main process
 * to be written into a session. Nothing is logged or written by this process.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'

import type { ImportAnswerMessage, ImportRequestMessage, ImportTaskValue } from './worker-protocol'
import { readArcSidebar } from './arc-sidebar'
import {
  cookieDecryptor,
  cookiesDb,
  readCookieTable,
  toCookieParam,
  type ChromiumCookieRow,
  type ImportedCookie
} from './cookies'
import { dpapiUnprotect } from './dpapi'
import { parseEncryptedKey } from './chromium-crypto'
import { listSourceExtensions } from './extensions'
import { previewProfile } from './preview'
import { latestSessionFile, loadSqlite, openSnapshot } from './snapshot'
import { parseSnss } from './snss'
import { detectSources, type SourceIo } from './sources'
import { processRunning } from './process-running'

const io: SourceIo = {
  exists: (path) => {
    try {
      statSync(path)
      return true
    } catch {
      return false
    }
  },
  readText: (path) => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },
  readdir: (dir) => {
    try {
      return readdirSync(dir)
    } catch {
      return []
    }
  },
  mtime: (path) => {
    try {
      return statSync(path).mtimeMs
    } catch {
      return 0
    }
  }
}

const makeStaging = (): string => mkdtempSync(join(tmpdir(), 'aster-import-'))
const removeStaging = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true })
}

const extractCookies = async (sourceRoot: string, profileDir: string) => {
  const profile = join(sourceRoot, profileDir)
  const source = cookiesDb(profile, io)
  if (source === null) {
    return { cookies: [], expired: 0, appBound: 0, undecryptable: 0 }
  }
  const sqlite = loadSqlite()
  if (sqlite === null) throw new Error('这个运行环境里没有可用的 SQLite 读取器')
  const staging = makeStaging()
  let rows: ChromiumCookieRow[]
  let schema = 0
  try {
    const db = await openSnapshot(source, staging, 'Cookies', sqlite)
    try {
      const table = readCookieTable(db)
      rows = table.rows
      schema = table.schema
    } finally {
      db.close()
    }
  } finally {
    removeStaging(staging)
  }

  let decrypt: (row: ChromiumCookieRow) => string | null = () => null
  let keyProblem: string | undefined
  try {
    const localState = io.readText(join(sourceRoot, 'Local State'))
    if (localState === null) throw new Error('读不到 Local State')
    const blob = parseEncryptedKey(localState)
    const key = await dpapiUnprotect(blob)
    decrypt = cookieDecryptor(key, { hostDigest: schema >= 24 })
  } catch {
    // A browser with app-bound encryption keeps no DPAPI key to unwrap. Its plaintext rows still come
    // over; every encrypted row is counted as undecryptable (v20 rows as app-bound before this call).
    keyProblem = '这个浏览器的 Cookie 密钥无法解锁，只有明文 Cookie 能导入'
  }

  const cookies: ImportedCookie[] = []
  let expired = 0
  let appBound = 0
  let undecryptable = 0
  for (const row of rows) {
    const converted = toCookieParam(row, decrypt)
    if (converted === 'expired') expired += 1
    else if (converted === 'app-bound') appBound += 1
    else if (converted === 'undecryptable') undecryptable += 1
    else cookies.push(converted)
  }
  return { cookies, expired, appBound, undecryptable, ...(keyProblem === undefined ? {} : { keyProblem }) }
}

const handle = async (task: ImportRequestMessage['task']): Promise<ImportTaskValue> => {
  if (task.type === 'sources') {
    return detectSources(process.env, io, process.platform, processRunning)
  }
  if (task.type === 'preview') {
    return previewProfile(task.sourceRoot, task.profileDir, io, makeStaging, removeStaging)
  }
  if (task.type === 'cookies') return extractCookies(task.sourceRoot, task.profileDir)
  if (task.type === 'arc') {
    return readArcSidebar(task.sourceRoot, task.profileDir, io) ?? { spaces: [], favorites: [] }
  }
  if (task.type === 'extensions') {
    return listSourceExtensions(join(task.sourceRoot, task.profileDir), io)
  }
  const profile = join(task.sourceRoot, task.profileDir)
  const file = latestSessionFile(profile, io.readdir, io.mtime)
  return file === null ? [] : parseSnss(readFileSync(file))
}

parentPort?.on('message', (message: ImportRequestMessage) => {
  const reply = (answer: ImportAnswerMessage): void => parentPort?.postMessage(answer)
  void handle(message.task).then(
    (value) => reply({ id: message.id, ok: true, value }),
    (error: unknown) =>
      reply({ id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) })
  )
})
