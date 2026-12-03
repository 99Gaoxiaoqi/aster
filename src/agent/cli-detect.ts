/**
 * Which coding-agent commands exist on this computer.
 *
 * Two commands are looked for: `claude` (Claude Code) and `codex` (Codex CLI). An engine appears in
 * Aster's menu only when its command exists and answers `--version`; anything else is left out
 * entirely, because there is no useful half-state: a menu row that fails on its first message is
 * worse than no row.
 *
 * The look is injectable end to end (`exists`, `run`, `env`, `platform`) for one reason: the test
 * that matters is "a mock binary on PATH becomes an engine", and a test that depended on what is
 * installed on the machine running it would pass and fail for reasons nobody can see.
 *
 * The result is kept for five minutes per process. A look runs two processes; doing it on every
 * settings read would pay that cost on every window focus.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { CLAUDE_ENGINE, CODEX_ENGINE, type CliEngineFact, type EngineModelInfo } from '../shared/engines'

const PROBE_TTL_MS = 5 * 60_000
const PROBE_TIMEOUT_MS = 5_000

/**
 * The models each command accepts. Claude Code takes aliases as well as full ids, so the aliases are
 * what its menu shows; Codex takes model ids. Both menus are short deliberately - the command's own
 * default is first, and a model a future release adds is typed in the CLI's config, not guessed here.
 */
export const CLAUDE_MODELS: readonly EngineModelInfo[] = [
  { id: 'default', name: 'Default', effortLevels: [] },
  { id: 'sonnet', name: 'Sonnet', effortLevels: [] },
  { id: 'opus', name: 'Opus', effortLevels: [] },
  { id: 'haiku', name: 'Haiku', effortLevels: [] }
]

export const CODEX_MODELS: readonly EngineModelInfo[] = [
  { id: 'default', name: 'Default', effortLevels: [] },
  { id: 'gpt-5-codex', name: 'GPT-5 Codex', effortLevels: [] },
  { id: 'gpt-5', name: 'GPT-5', effortLevels: [] },
  { id: 'o3', name: 'o3', effortLevels: [] }
]

export interface CliSpec {
  id: string
  name: string
  binary: string
  models: readonly EngineModelInfo[]
}

export const CLI_SPECS: readonly CliSpec[] = [
  { id: CLAUDE_ENGINE, name: 'Claude Code', binary: 'claude', models: CLAUDE_MODELS },
  { id: CODEX_ENGINE, name: 'Codex', binary: 'codex', models: CODEX_MODELS }
]

export interface CliLaunch {
  fact: CliEngineFact
  /** The resolved executable, when found. `.cmd` shims are launched through a shell. */
  command?: string
}

export interface ProcessAnswer {
  ok: boolean
  stdout: string
  stderr: string
}

export interface DetectOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  exists?: (path: string) => boolean
  run?: (command: string, args: readonly string[], timeoutMs: number) => Promise<ProcessAnswer>
  timeoutMs?: number
  fresh?: boolean
}

const isWindows = (platform: NodeJS.Platform): boolean => platform === 'win32'

/** Windows runs a command through PATHEXT; a mock binary can therefore be a `.cmd` script. */
const extensionsFor = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): readonly string[] =>
  isWindows(platform)
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry !== '')
    : ['']

const separator = (platform: NodeJS.Platform): string => (isWindows(platform) ? ';' : ':')

/**
 * The first path whose name matches the command. On Windows the extension order is PATHEXT's, so
 * `claude.exe` is preferred to `claude.cmd` when both exist.
 */
export const findOnPath = (
  binary: string,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; exists?: (path: string) => boolean } = {}
): string | null => {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? existsSync
  const names = isWindows(platform)
    ? extensionsFor(env, platform).map((extension) => `${binary}${extension}`)
    : [binary]
  for (const directory of (env.PATH ?? env.Path ?? '').split(separator(platform))) {
    const folder = directory.trim()
    if (folder === '') continue
    for (const name of names) {
      const candidate = isWindows(platform)
        ? `${folder.replace(/[\\/]+$/, '')}\\${name}`
        : `${folder.replace(/\/+$/, '')}/${name}`
      if (exists(candidate)) return candidate
    }
  }
  return null
}

/** `2.1.325 (Claude Code)` → `2.1.325`; a command that printed no version answers null. */
export const parseVersion = (output: string): string | null => {
  const match = /(?:^|[^\d])(\d+\.\d+\.\d+)(?:[^\d]|$)/.exec(output)
  return match?.[1] ?? null
}

const runProcess = (command: string, args: readonly string[], timeoutMs: number): Promise<ProcessAnswer> => {
  const { promise, resolve } = Promise.withResolvers<ProcessAnswer>()
  const shell = /\.(?:cmd|bat)$/i.test(command)
  const child = spawn(command, [...args], { windowsHide: true, shell })
  let stdout = ''
  let stderr = ''
  let settled = false
  const finish = (ok: boolean): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve({ ok, stdout, stderr })
  }
  const timer = setTimeout(() => {
    child.kill()
    finish(false)
  }, timeoutMs)
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  child.on('error', (error) => {
    stderr += error.message
    finish(false)
  })
  child.on('close', (code) => finish(code === 0))
  return promise
}

/**
 * One look at both commands. Unavailable ones are returned too, so a caller can log why, but the
 * catalog filters them out: a fact with `available: false` never becomes a menu row.
 */
export const detectCliEngines = async (options: DetectOptions = {}): Promise<CliLaunch[]> => {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? existsSync
  const run = options.run ?? runProcess
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS
  const launches: CliLaunch[] = []
  for (const spec of CLI_SPECS) {
    const command = findOnPath(spec.binary, { env, platform, exists })
    if (command === null) {
      launches.push({
        fact: { id: spec.id, name: spec.name, available: false, reason: 'not installed', models: spec.models }
      })
      continue
    }
    const answer = await run(command, ['--version'], timeoutMs)
    const version = answer.ok ? parseVersion(`${answer.stdout}\n${answer.stderr}`) : null
    if (!answer.ok || version === null) {
      launches.push({
        fact: {
          id: spec.id,
          name: spec.name,
          available: false,
          reason: answer.ok ? 'version not reported' : `${spec.binary} --version failed`,
          models: spec.models
        },
        command
      })
      continue
    }
    launches.push({
      fact: { id: spec.id, name: spec.name, available: true, version, models: spec.models },
      command
    })
  }
  return launches
}

let cached: { at: number; value: CliLaunch[] } | null = null
let looking: Promise<CliLaunch[]> | null = null

/** The look, shared by every caller until it is five minutes old (or `fresh`). */
export const probeCliEngines = async (options: DetectOptions = {}): Promise<CliLaunch[]> => {
  if (!options.fresh && cached !== null && Date.now() - cached.at < PROBE_TTL_MS) return cached.value
  looking ??= detectCliEngines(options).finally(() => {
    looking = null
  })
  const value = await looking
  cached = { at: Date.now(), value }
  return value
}

export const forgetCliEngines = (): void => {
  cached = null
}
