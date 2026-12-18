/**
 * The Electron login event and the renderer prompt that answers it.
 *
 * Chromium asks for proxy and site credentials through one `app` event; `isProxy` tells us whether it
 * is a 407 proxy challenge or a 401 site challenge. A load can be waiting while this runs, so the
 * prompt has a finite answer window and no answer means cancellation. Nothing here writes a
 * credential to disk.
 */
import { app, BrowserWindow, type Session } from 'electron'

import type { AuthPrompt } from '../shared/auth'
import { handleIpc } from './ipc-handle'
import { AuthBroker, type AuthAnswer, type AuthChallenge } from './auth-broker'

interface PendingPrompt {
  resolve: (answer: { username: string; password: string } | null) => void
  timer: ReturnType<typeof setTimeout>
}

const PROMPT_TIMEOUT_MS = 120_000
const pending = new Map<string, PendingPrompt>()
let nextId = 1
let installed = false
let extensionAuth: ((challenge: AuthChallenge, session?: Session) => Promise<AuthAnswer>) | null = null

export function setExtensionAuthProvider(
  provider: ((challenge: AuthChallenge, session?: Session) => Promise<AuthAnswer>) | null
): void {
  extensionAuth = provider
}

const broadcastPrompt = (prompt: AuthPrompt | null): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send('aster:event', { type: 'authPrompt', prompt })
  }
}

const settle = (id: string, answer: { username: string; password: string } | null): boolean => {
  const entry = pending.get(id)
  if (entry === undefined) return false
  clearTimeout(entry.timer)
  pending.delete(id)
  entry.resolve(answer)
  if (pending.size === 0) broadcastPrompt(null)
  return true
}

const askUser = (challenge: AuthChallenge): Promise<{ username: string; password: string } | null> =>
  new Promise((resolve) => {
    const id = `auth-${nextId++}`
    const prompt: AuthPrompt = {
      id,
      kind: challenge.isProxy ? 'proxy' : 'site',
      status: challenge.status,
      url: challenge.url,
      host: challenge.host,
      port: challenge.port,
      realm: challenge.realm,
      scheme: challenge.scheme,
      retry: !challenge.firstAuthAttempt
    }
    const timer = setTimeout(() => settle(id, null), PROMPT_TIMEOUT_MS)
    pending.set(id, { resolve, timer })
    broadcastPrompt(prompt)
  })

const broker = new AuthBroker(askUser, async (challenge, session) =>
  extensionAuth === null
    ? undefined
    : await extensionAuth(challenge, session as Session | undefined).catch(() => undefined)
)

export function installAuthRuntime(): void {
  if (installed) return
  installed = true
  handleIpc('aster:auth:answer', ['shell', 'little'], (_event, input: unknown) => {
    if (input === null || typeof input !== 'object') return false
    const answer = input as { id?: unknown; username?: unknown; password?: unknown; cancel?: unknown }
    if (typeof answer.id !== 'string') return false
    if (answer.cancel === true || typeof answer.username !== 'string' || typeof answer.password !== 'string') {
      return settle(answer.id, null)
    }
    return settle(answer.id, { username: answer.username, password: answer.password })
  })
  app.on('login', (event, webContents, details, authInfo, callback) => {
    event.preventDefault()
    void broker
      .resolve(details, authInfo, webContents?.session)
      .then((answer) => {
        if (answer === undefined || answer === 'cancel') callback()
        else callback(answer.username, answer.password)
      })
      .catch(() => callback())
  })
}
