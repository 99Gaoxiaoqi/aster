import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProviderConfig, Settings } from '../shared/types'

const DEFAULTS: Settings = {
  provider: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4.1-mini',
    protocol: 'openai-chat'
  },
  restoreSession: true,
  agentTabLimit: 12
}

/** Tiny atomic-enough JSON store for local settings. */
export class SettingsStore {
  private data: Settings
  private readonly file: string

  constructor(file = join(app.getPath('userData'), 'settings.json')) {
    this.file = file
    this.data = this.load()
  }

  private load(): Settings {
    try {
      if (!existsSync(this.file)) return structuredClone(DEFAULTS)
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>
      return {
        ...structuredClone(DEFAULTS),
        ...parsed,
        provider: { ...DEFAULTS.provider, ...(parsed.provider ?? {}), protocol: parsed.provider?.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat' }
      }
    } catch {
      return structuredClone(DEFAULTS)
    }
  }

  get(): Settings {
    return structuredClone(this.data)
  }

  setProvider(provider: ProviderConfig): void {
    const apiKey = provider.apiKey.trim() || this.data.provider.apiKey
    const protocol = provider.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat'
    this.data = { ...this.data, provider: { ...provider, apiKey, protocol } }
    this.write()
  }

  patch(patch: Partial<Omit<Settings, 'provider'>>): void {
    this.data = { ...this.data, ...patch }
    this.write()
  }

  isConfigured(): boolean {
    return Boolean(this.data.provider.baseUrl && this.data.provider.model && this.data.provider.apiKey)
  }

  publicPath() {
    const { apiKey, ...rest } = this.data.provider
    return {
      ...this.data,
      provider: { ...rest, hasKey: Boolean(apiKey) }
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 })
    try {
      // Windows allows overwrite through renameSync's implementation; this keeps a torn
      // settings file from replacing a good one.
      renameSync(temp, this.file)
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
  }
}
