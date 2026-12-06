/**
 * The main process's side of the import worker.
 *
 * One worker, created on first use and kept: a second import does not pay for spawning it again. Every
 * task has a deadline (30 s by default). A worker that stops answering is terminated and its task fails,
 * so the category that used it reports a failure and the others still run - instead of an import that
 * never finishes and a button that can never be pressed again.
 *
 * The worker is built next to main's bundle (`import-worker.js`) by the bundler config, so `__dirname`
 * is the only path this needs.
 */
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

import type { ArcSidebar } from './arc-sidebar'
import type { SourceExtension } from './extensions'
import type { CookieExtraction, ImportAnswerMessage, ImportRequestMessage, ImportTask } from './worker-protocol'
import type { ImportPreviewCounts, ImportSourceInfo } from '../../shared/import'
import type { SessionWindow } from './snss'

let worker: Worker | null = null
let sequence = 0

interface Pending {
  resolve: (value: ImportAnswerMessage) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const pending = new Map<number, Pending>()

const failAll = (error: Error): void => {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(error)
    pending.delete(id)
  }
}

const ensureWorker = (): Worker => {
  if (worker !== null) return worker
  const created = new Worker(join(__dirname, 'import-worker.js'))
  created.on('message', (message: ImportAnswerMessage) => {
    const entry = pending.get(message.id)
    if (entry === undefined) return
    clearTimeout(entry.timer)
    pending.delete(message.id)
    entry.resolve(message)
  })
  // A worker that dies takes every task with it; the next call starts a fresh one.
  created.on('error', (error) => {
    failAll(error instanceof Error ? error : new Error(String(error)))
    worker = null
  })
  created.on('exit', (code) => {
    if (code !== 0) failAll(new Error(`导入读取线程退出（${code}）`))
    worker = null
  })
  worker = created
  return created
}

const send = (task: ImportTask, timeoutMs: number): Promise<ImportAnswerMessage> => {
  const { promise, resolve, reject } = Promise.withResolvers<ImportAnswerMessage>()
  const target = ensureWorker()
  sequence += 1
  const id = sequence
  const timer = setTimeout(() => {
    pending.delete(id)
    // A hung worker is unusable; terminate it so the next task starts cleanly.
    target.terminate().catch(() => undefined)
    worker = null
    reject(new Error('导入读取超时，已放弃。'))
  }, timeoutMs)
  pending.set(id, { resolve, reject, timer })
  const message: ImportRequestMessage = { id, task }
  target.postMessage(message)
  return promise
}

export function runImportTask(task: { type: 'sources' }, timeoutMs?: number): Promise<ImportSourceInfo[]>
export function runImportTask(
  task: { type: 'preview'; sourceRoot: string; profileDir: string },
  timeoutMs?: number
): Promise<{ counts: ImportPreviewCounts; problems: string[] }>
export function runImportTask(
  task: { type: 'cookies'; sourceRoot: string; profileDir: string },
  timeoutMs?: number
): Promise<CookieExtraction>
export function runImportTask(
  task: { type: 'tabs'; sourceRoot: string; profileDir: string },
  timeoutMs?: number
): Promise<SessionWindow[]>
export function runImportTask(
  task: { type: 'arc'; sourceRoot: string; profileDir: string },
  timeoutMs?: number
): Promise<ArcSidebar>
export function runImportTask(
  task: { type: 'extensions'; sourceRoot: string; profileDir: string },
  timeoutMs?: number
): Promise<SourceExtension[]>
export async function runImportTask(task: ImportTask, timeoutMs = 30_000): Promise<unknown> {
  const answer = await send(task, timeoutMs)
  if (!answer.ok) throw new Error(answer.error ?? '导入读取失败')
  return answer.value
}

/** Quit the worker at application shutdown; an idle thread should not outlive the window. */
export const stopImportWorker = (): void => {
  failAll(new Error('导入读取线程已停止'))
  const current = worker
  worker = null
  void current?.terminate()
}
