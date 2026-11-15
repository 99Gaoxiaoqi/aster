import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { REMEMBERABLE_ACTIONS, type ConfirmAction } from '../shared/types'

export interface PermissionDecision {
  origin: string
  action: ConfirmAction
  allowed: true
  updatedAt: number
}

interface PermissionFile {
  version: 1
  decisions: PermissionDecision[]
}

/** Local per-origin grants. Only low-risk actions are eligible to remember. */
export class PermissionStore {
  constructor(private readonly file: string) {}

  isRemembered(origin: string, action: ConfirmAction): boolean {
    if (!this.rememberable(action)) return false
    return this.load().decisions.some((decision) => decision.origin === origin && decision.action === action)
  }

  remember(origin: string, action: ConfirmAction): void {
    if (!this.rememberable(action)) return
    const decisions = this.load().decisions.filter((decision) => !(decision.origin === origin && decision.action === action))
    decisions.push({ origin, action, allowed: true, updatedAt: Date.now() })
    this.write({ version: 1, decisions })
  }

  forget(origin: string, action: ConfirmAction): void {
    const decisions = this.load().decisions.filter((decision) => !(decision.origin === origin && decision.action === action))
    this.write({ version: 1, decisions })
  }

  list(): PermissionDecision[] {
    return this.load().decisions.sort((left, right) =>
      left.origin.localeCompare(right.origin) || left.action.localeCompare(right.action)
    )
  }

  private rememberable(action: ConfirmAction): boolean {
    return REMEMBERABLE_ACTIONS.includes(action)
  }

  private load(): PermissionFile {
    try {
      if (!existsSync(this.file)) return { version: 1, decisions: [] }
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<PermissionFile>
      const decisions = Array.isArray(parsed.decisions) ? parsed.decisions : []
      return {
        version: 1,
        decisions: decisions.filter((decision) =>
          typeof decision.origin === 'string' &&
          REMEMBERABLE_ACTIONS.includes(decision.action) &&
          decision.allowed === true
        )
      }
    } catch {
      return { version: 1, decisions: [] }
    }
  }

  private write(file: PermissionFile): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
    try {
      renameSync(temporary, this.file)
    } catch (error) {
      unlinkSync(temporary)
      throw error
    }
  }
}
