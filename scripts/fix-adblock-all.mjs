// Replace every remaining setNotice('保存失败') - String.replace only took the first one.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/renderer/src/adblock-settings.tsx'
const original = readFileSync(file, 'utf8')
const from = "setNotice('保存失败')"
const to = "setNotice(t('adblock.saveFailed'))"

const count = original.split(from).length - 1
if (count === 0) {
  console.log('nothing left to replace')
  process.exit(0)
}
const next = original.split(from).join(to)
if (next === original) {
  console.error('replace changed nothing')
  process.exit(1)
}
writeFileSync(file, next)
console.log('replaced ' + count + ' remaining occurrence(s)')
