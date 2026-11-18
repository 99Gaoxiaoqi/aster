/**
 * The two catalogs.
 *
 * Keys are dotted and grouped by surface, because the audit reports them back by name and `toolbar.add`
 * says more at 2am than `string14`. Chinese is the source: this app's copy was written in it, so a key
 * appearing only in the English table is a mistake rather than a translation in progress.
 *
 * What belongs here: any string a person reads. What does not: error text produced by the OS or a server
 * (it arrives in whatever language it arrives in, and pretending otherwise would mean translating logs).
 */
import type { Catalog } from './i18n'

export const zhCN: Catalog = {
  'toolbar.label': '侧栏工具栏',
  'toolbar.pinHint': '{label}（右键取消固定，拖动可重排）',
  'toolbar.full': '工具栏已满（{limit} 个）',
  'toolbar.add': '固定一个动作',
  'toolbar.empty': '没有可固定的动作了',
  'age.justNow': '刚刚',
  'age.minutes': '{count} 分钟前',
  'age.hours': '{count} 小时前',
  'age.days': '{count} 天前',
  'permission.section': '站点权限',
  'permission.reading': '正在读取…',
  'permission.empty': '还没有记住任何站点权限。勾选「记住这个选择」后，授权才会出现在这里。',
  'permission.readFailed': '读取失败：后台没有响应',
  'permission.revokeFailed': '撤销失败，列表未改变',
  'permission.revoke': '撤销',
  'permission.action.send': '发送',
  'permission.action.post': '发布',
  'permission.action.submit': '提交表单',
  'permission.action.pay': '支付',
  'permission.action.delete': '删除',
  'permission.action.upload': '上传',
  'skills.section': '技能',
  'skills.filter': '按名字或路径筛选',
  'skills.reading': '正在读取…',
  'skills.empty': '还没有技能。',
  'skills.noMatch': '没有匹配的技能。',
  'skills.readFailed': '读取失败：后台没有响应',
  'skills.openFailed': '读取这个技能失败',
  'skills.saved': '已保存',
  'skills.saveFailed': '保存失败，未写入',
  'skills.save': '保存',
  'skills.unchanged': '没有改动',
  'skills.emptyDraft': '内容为空，未保存',
  'adblock.section': '广告拦截',
  'adblock.enable': '启用广告拦截',
  'adblock.notRead': '尚未读到当前设置（后台没有响应）',
  'adblock.sitePlaceholder': '允许显示广告的站点，例如 example.com',
  'adblock.addException': '加入例外',
  'adblock.remove': '移除',
  'adblock.noExceptions': '还没有站点例外',
  'adblock.saveFailed': '保存失败',
  'adblock.badSite': '这不像一个站点：需要域名，例如 example.com',
  'adblock.listFull': '例外列表已满（{limit} 个）',
  'adblock.alreadyListed': '这个站点已经在列表里'
}

export const en: Catalog = {
  'toolbar.label': 'Sidebar toolbar',
  'toolbar.pinHint': '{label} (right-click to unpin, drag to reorder)',
  'toolbar.full': 'Toolbar is full ({limit} items)',
  'toolbar.add': 'Pin an action',
  'toolbar.empty': 'Nothing left to pin',
  'age.justNow': 'just now',
  'age.minutes': '{count} min ago',
  'age.hours': '{count} h ago',
  'age.days': '{count} d ago',
  'permission.section': 'Site permissions',
  'permission.reading': 'Reading…',
  'permission.empty': 'No site permissions remembered yet. A choice appears here once you tick "remember this".',
  'permission.readFailed': 'Could not read permissions: the background did not answer',
  'permission.revokeFailed': 'Could not revoke; the list is unchanged',
  'permission.revoke': 'Revoke',
  'permission.action.send': 'Send',
  'permission.action.post': 'Post',
  'permission.action.submit': 'Submit form',
  'permission.action.pay': 'Pay',
  'permission.action.delete': 'Delete',
  'permission.action.upload': 'Upload',
  'skills.section': 'Skills',
  'skills.filter': 'Filter by name or path',
  'skills.reading': 'Reading…',
  'skills.empty': 'No skills yet.',
  'skills.noMatch': 'No matching skills.',
  'skills.readFailed': 'Could not read: the background did not answer',
  'skills.openFailed': 'Could not open this skill',
  'skills.saved': 'Saved',
  'skills.saveFailed': 'Save failed; nothing was written',
  'skills.save': 'Save',
  'skills.unchanged': 'No changes',
  'skills.emptyDraft': 'Empty content, not saved',
  'adblock.section': 'Ad blocking',
  'adblock.enable': 'Enable ad blocking',
  'adblock.notRead': 'Current settings not read yet (the background did not answer)',
  'adblock.sitePlaceholder': 'Sites allowed to show ads, e.g. example.com',
  'adblock.addException': 'Add exception',
  'adblock.remove': 'Remove',
  'adblock.noExceptions': 'No site exceptions yet',
  'adblock.saveFailed': 'Could not save',
  'adblock.badSite': 'That is not a site: a domain is needed, e.g. example.com',
  'adblock.listFull': 'The exception list is full ({limit})',
  'adblock.alreadyListed': 'That site is already in the list'
}

export const catalogs = { 'zh-CN': zhCN, en } as const
