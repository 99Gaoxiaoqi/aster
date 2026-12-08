/**
 * @kind contract
 *
 * The reason tip is one line, and it is ellipsised if it does not fit (`styles.css`, `.reason-tip`).
 * An ellipsis is not an error state with a way out: while it shows, the native `title` is deliberately
 * absent (a second copy of the same sentence is worse), so a truncated reason has no exit at all - the
 * person simply cannot read why the button is grey.
 *
 * So the rule lives where it can be enforced: in the copy. The narrowest window the app allows is 1060px
 * (`src/main/index.ts` `minWidth`), the topbar's non-address part leaves roughly 1000px for a tip, and
 * 12px Chinese text is ~12px per character - about 80 characters on one line. The limits below are 60
 * and 90 to leave room for a 1.25x `--font-scale`, which is the setting that actually moves this number.
 *
 * Red on the real tree when written: nothing - every current reason fits. That is the point of a gate
 * that has never fired yet.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { en, zhCN } from '../src/renderer/src/messages.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const SRC = path.join(REPO_ROOT, 'src/renderer/src')

/** Limits derived above: one line at the narrowest window, with room for a larger font scale. */
const MAX_ZH = 60
const MAX_EN = 90

/** Every message key a control hands to the tip, in any `t('...')` the attribute can contain. */
const reasonKeys = (): string[] => {
  const keys = new Set<string>()
  for (const file of readdirSync(SRC).filter((name) => name.endsWith('.tsx'))) {
    const source = readFileSync(path.join(SRC, file), 'utf8')
    for (const match of source.matchAll(/data-disabled-reason=\{([^}]*)\}/g)) {
      for (const key of (match[1] ?? '').matchAll(/t\('([^']+)'/g)) keys.add(key[1] ?? '')
    }
  }
  return [...keys]
}

test('the scan finds the reasons, so an empty list cannot pass this check', () => {
  const keys = reasonKeys()
  assert.ok(keys.length >= 8, `found only ${keys.length} reason keys; the scan is not reading the components`)
  for (const key of ['chrome.noBack', 'chrome.noReload', 'pins.noPage']) {
    assert.ok(keys.includes(key), `${key} is wired to a disabled control and the scan missed it`)
  }
})

test('every reason fits one line at the smallest window', () => {
  const tooLong: string[] = []
  for (const key of reasonKeys()) {
    const zh = zhCN[key as keyof typeof zhCN]
    const english = en[key as keyof typeof en]
    if (zh === undefined || english === undefined) {
      tooLong.push(`${key}: missing from a catalog (zh ${zh ?? 'absent'}, en ${english ?? 'absent'})`)
      continue
    }
    if (zh.length > MAX_ZH) tooLong.push(`${key}: zh ${zh.length} > ${MAX_ZH}`)
    if (english.length > MAX_EN) tooLong.push(`${key}: en ${english.length} > ${MAX_EN}`)
  }
  assert.deepEqual(
    tooLong,
    [],
    'a reason this long is ellipsised in the topbar, and the ellipsis has no way to be read in full:\n  ' +
      tooLong.join('\n  ')
  )
})
