import type { Language } from '../i18n'

export interface ExtensionPermissionPromptCopy {
  title: string
  description: string
  allow: string
}

/** A permission id with no catalog row, named in the prompt's language. */
export function extensionPermissionName(language: Language, permission: string): string | null {
  if (permission !== 'sidePanel') return null
  return language === 'zh-CN' ? '侧边栏' : 'Side panel'
}

/** Extra copy for an optional-permission prompt; install prompts keep the existing catalog keys. */
export function extensionPermissionPromptCopy(language: Language, name: string): ExtensionPermissionPromptCopy {
  if (language === 'zh-CN') {
    return {
      title: `允许“${name}”使用这些权限？`,
      description: '这个扩展请求额外的权限。',
      allow: '允许'
    }
  }
  return {
    title: `Allow “${name}” these permissions?`,
    description: 'This extension is asking for additional permissions.',
    allow: 'Allow'
  }
}
