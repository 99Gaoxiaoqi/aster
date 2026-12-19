/**
 * Copy for the per-device remote keys in Settings › Remote access. Kept outside `messages.ts`
 * because that catalog is frozen; every string is selected by the same language snapshot the rest
 * of the renderer uses.
 */
export type RemoteKeysLanguage = 'zh-CN' | 'en'

export interface RemoteKeysCopy {
  title: string
  hint: string
  empty: string
  nameLabel: string
  namePlaceholder: string
  add: string
  added: string
  keyNew: string
  addFailed: string
  neverUsed: string
  lastUsed: string
  from: string
  newIp: string
  newIpConfirm: string
  show: string
  hide: string
  copy: string
  copied: string
  revoke: string
  revokeConfirm: string
  revokeFailed: string
  rotateAll: string
  rotateHint: string
  copyFailed: string
  /** Shown above the tunnel group while remote access is off: settings save locally and apply when on. */
  tunnelHintOff: string
  /** Shown above the locked tunnel group while remote access is on. */
  tunnelHintOn: string
}

const zh: RemoteKeysCopy = {
  title: '设备密钥',
  hint: '每台设备用一把自己的密钥；吊销其中一把只断开那台设备，其他设备照常工作。',
  empty: '还没有密钥。添加一把，再把密钥和链接填到那台电脑的 agent 里。',
  nameLabel: '密钥名称',
  namePlaceholder: '例如：家里的 MacBook',
  add: '添加密钥',
  added: '已添加',
  keyNew: '新密钥（只显示这一次，请现在复制）',
  addFailed: '添加密钥失败：{detail}',
  neverUsed: '从未使用',
  lastUsed: '最近使用：{time}',
  from: '来自 {ip}',
  newIp: '从未见过的新地址：{ip}',
  newIpConfirm: '是我，知道了',
  show: '显示',
  hide: '隐藏',
  copy: '复制',
  copied: '已复制',
  revoke: '吊销',
  revokeConfirm: '吊销「{name}」？用它的设备会立刻断开。',
  revokeFailed: '吊销失败：{detail}',
  rotateAll: '重置所有密钥',
  rotateHint: '让所有设备上的旧密钥立即失效，并生成一把新密钥。',
  copyFailed: '复制失败',
  tunnelHintOff: '远程访问未开启。这里的设置会保存在本机，打开开关后生效。',
  tunnelHintOn: '远程访问已开启。更改隧道设置需先关闭远程访问。'
}

const en: RemoteKeysCopy = {
  title: 'Device keys',
  hint: 'Each device uses its own key; revoking one ends only that device and leaves the others working.',
  empty: 'No keys yet. Add one, then put the key and link into the agent on that computer.',
  nameLabel: 'Key name',
  namePlaceholder: 'e.g. MacBook at home',
  add: 'Add key',
  added: 'Added',
  keyNew: 'New key (shown only this once, copy it now)',
  addFailed: 'Could not add the key: {detail}',
  neverUsed: 'Never used',
  lastUsed: 'Last used: {time}',
  from: 'from {ip}',
  newIp: 'New address never seen before: {ip}',
  newIpConfirm: 'It’s me',
  show: 'Show',
  hide: 'Hide',
  copy: 'Copy',
  copied: 'Copied',
  revoke: 'Revoke',
  revokeConfirm: 'Revoke “{name}”? The device using it is disconnected at once.',
  revokeFailed: 'Could not revoke the key: {detail}',
  rotateAll: 'Reset all keys',
  rotateHint: 'Invalidates every old key on every device and makes one new key.',
  copyFailed: 'Copy failed',
  tunnelHintOff: 'Remote access is off. These settings are saved on this computer and take effect when you turn it on.',
  tunnelHintOn: 'Remote access is on. Turn it off first to change the tunnel settings.'
}

export const remoteKeysCopy = (language: RemoteKeysLanguage = 'zh-CN'): RemoteKeysCopy => (language === 'en' ? en : zh)

/** Fill `{name}`-style placeholders; the copy is plain text and never HTML. */
export const fillRemoteCopy = (text: string, params: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => (key in params ? String(params[key]) : whole))
