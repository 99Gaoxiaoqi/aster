/** The tasks the import worker accepts and the shapes it answers with. Data only: structured clone. */
import type { ArcSidebar } from './arc-sidebar'
import type { ImportedCookie } from './cookies'
import type { SourceExtension } from './extensions'
import type { ImportPreviewCounts, ImportSourceId, ImportSourceInfo } from '../../shared/import'
import type { SessionWindow } from './snss'

export type ImportTask =
  | { type: 'sources' }
  | { type: 'preview'; sourceRoot: string; profileDir: string }
  | { type: 'cookies'; sourceRoot: string; profileDir: string }
  | { type: 'tabs'; sourceRoot: string; profileDir: string }
  | { type: 'arc'; sourceRoot: string; profileDir: string }
  | { type: 'extensions'; sourceRoot: string; profileDir: string }

export interface CookieExtraction {
  cookies: ImportedCookie[]
  expired: number
  appBound: number
  undecryptable: number
  /** Set when the browser's key could not be unlocked at all; plaintext rows may still have come. */
  keyProblem?: string
}

export type ImportTaskValue =
  | ImportSourceInfo[]
  | { counts: ImportPreviewCounts; problems: string[] }
  | CookieExtraction
  | SessionWindow[]
  | ArcSidebar
  | SourceExtension[]

export interface ImportRequestMessage {
  id: number
  task: ImportTask
}

export interface ImportAnswerMessage {
  id: number
  ok: boolean
  value?: ImportTaskValue
  error?: string
}

export type { ImportSourceId }
