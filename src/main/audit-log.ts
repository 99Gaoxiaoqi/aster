/**
 * The remote-access audit log: who connected, what they did, and what was refused.
 *
 * A separate file from the activity log on purpose. The activity log is the person's own record of
 * browsing, shown on a page; this is the record of a machine on the internet driving this browser,
 * and the two questions ("what did I visit" / "who reached my browser") have different lifetimes,
 * different readers and different retention. Mixing them would put every remote tool call into the
 * page the user browses.
 *
 * Two rules decide the shape:
 *
 *   No secrets and no arguments. A tool call logs its name, the session's client name and whether it
 *   succeeded; arguments can carry a password typed into a page, and the key must never be written
 *   down. Anything with a newline is flattened to one line so a field cannot forge a second entry.
 *
 *   Append-only. Entries are never rewritten, and a malformed line is dropped on read rather than
 *   repaired: an audit entry invented from a half-written line claims something happened that
 *   nobody can trace back to an event.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type RemoteAuditEvent =
  | 'enabled'
  | 'disabled'
  | 'key-rotated'
  | 'key-created'
  | 'key-revoked'
  | 'key-renamed'
  | 'new-ip'
  | 'profile-changed'
  | 'tunnel-started'
  | 'tunnel-stopped'
  | 'session-opened'
  | 'session-closed'
  | 'tool-call'
  | 'tool-refused'
  | 'auth-failed'
  | 'origin-refused'
  | 'idle-timeout'
  | 'error'

export interface RemoteAuditEntry {
  readonly at: number
  readonly kind: 'remote'
  readonly event: RemoteAuditEvent
  /** One line of context: a tool name, a profile id, a client name. Never a key or an argument. */
  readonly detail?: string
  readonly client?: string
  readonly ok: boolean
}

export interface RemoteAuditInput {
  readonly event: RemoteAuditEvent
  readonly detail?: string
  readonly client?: string
  readonly ok?: boolean
}

const MAX_DETAIL = 300
const MAX_CLIENT = 80

/** One line, bounded, with control characters removed - a log entry must not be able to forge another. */
const oneLine = (value: string, limit: number): string =>
  value
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit)

/** The file the remote access log is appended to, under the app's data directory. */
export const AUDIT_LOG_FILE = 'audit-log.jsonl'

export class AuditLog {
  constructor(
    private readonly file: string,
    private readonly clock: () => number = Date.now
  ) {}

  /** Records one event; returns the entry that was written. */
  append(input: RemoteAuditInput): RemoteAuditEntry {
    const detail = input.detail === undefined ? undefined : oneLine(input.detail, MAX_DETAIL)
    const client = input.client === undefined ? undefined : oneLine(input.client, MAX_CLIENT)
    const entry: RemoteAuditEntry = {
      at: this.clock(),
      kind: 'remote',
      event: input.event,
      ok: input.ok !== false,
      ...(detail === undefined || detail === '' ? {} : { detail }),
      ...(client === undefined || client === '' ? {} : { client })
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      // 0600: an audit trail is readable by the account that owns it and nobody else.
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      // A log that cannot be written must not take the feature down; say so where the reason can be read.
      console.error('[remote] could not write the audit log', error)
    }
    return entry
  }

  /** Newest first, as a reader scans it. */
  list(limit = 200): RemoteAuditEntry[] {
    if (!existsSync(this.file)) return []
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 5_000)
    const entries: RemoteAuditEntry[] = []
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (parsed === null || typeof parsed !== 'object') continue
        const entry = parsed as Partial<RemoteAuditEntry>
        if (entry.kind !== 'remote' || typeof entry.event !== 'string' || typeof entry.at !== 'number') continue
        entries.push({
          at: entry.at,
          kind: 'remote',
          event: entry.event as RemoteAuditEvent,
          ok: entry.ok !== false,
          ...(typeof entry.detail === 'string' ? { detail: entry.detail } : {}),
          ...(typeof entry.client === 'string' ? { client: entry.client } : {})
        })
      } catch {
        // A half-written line is not evidence of an event.
      }
    }
    return entries.slice(-bounded).reverse()
  }
}
