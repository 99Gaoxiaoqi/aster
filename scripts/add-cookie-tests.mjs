import { readFileSync, writeFileSync } from 'node:fs'

const file = 'tests/session-partition.test.ts'
const addition = `
test('an expiry in milliseconds is recognised, so a live cookie is not reported as long expired', () => {
  const nowSeconds = 1_700_000_000
  // Date.now() shape: must be divided, not compared against seconds.
  assert.equal(expiryInSeconds(1_800_000_000_000), 1_800_000_000)
  assert.equal(expiryInSeconds(1_800_000_000), 1_800_000_000, 'seconds pass through untouched')
  assert.equal(expiryInSeconds(undefined), null, 'a session cookie has no expiry')
  assert.equal(expiryInSeconds('soon'), null)
  assert.ok(expiryInSeconds(1_800_000_000_000)! > nowSeconds, 'the millisecond form must survive as the future')
})

test('an expired cookie is skipped with a reason instead of counted as a migration failure', () => {
  const plan = planCookieCopy([
    { name: 'live', domain: '.example.com', expirationDate: 1_800_000_000 },
    { name: 'dead', domain: '.example.com', expirationDate: 1_600_000_000 }
  ], 1_700_000_000)
  assert.deepEqual(plan.copy.map((cookie) => cookie.name), ['live'])
  assert.deepEqual(plan.skipped, [{ name: 'dead', reason: 'already expired' }])
})

test('a session cookie is copied, because losing it logs the user out on the next request', () => {
  const plan = planCookieCopy([{ name: 'session', domain: '.example.com' }], 1_700_000_000)
  assert.equal(plan.copy.length, 1)
  assert.equal(plan.copy[0]?.expirationDate, undefined)
})

test('a cookie without a leading dot stays host-only, so a copy does not widen its scope', () => {
  const plan = planCookieCopy([
    { name: 'narrow', domain: 'example.com' },
    { name: 'wide', domain: '.example.com' }
  ], 1_700_000_000)
  const narrow = plan.copy.find((cookie) => cookie.name === 'narrow')
  const wide = plan.copy.find((cookie) => cookie.name === 'wide')
  assert.equal(narrow?.hostOnly, true, 'setting this as a domain cookie would send it to subdomains')
  assert.equal(wide?.hostOnly, false)
})

test('an unnamed or non-object entry is skipped by name rather than throwing', () => {
  const plan = planCookieCopy([{ name: '   ' }, null, 'cookie', { domain: '.example.com' }], 1_700_000_000)
  assert.deepEqual(plan.copy, [])
  assert.equal(plan.skipped.length, 2)
  assert.match(plan.skipped[0]?.reason ?? '', /no name/)
})

test('an empty cookie list plans an empty copy rather than an error', () => {
  assert.deepEqual(planCookieCopy([], 1_700_000_000), { copy: [], skipped: [] })
})
`

const source = readFileSync(file, 'utf8')
if (source.includes('expiryInSeconds')) {
  console.error('already present, nothing appended')
  process.exit(1)
}
// Import the two new symbols by rewriting the import block's closing brace.
const importAnchor = '  planPartitions\n} from'
if (!source.includes(importAnchor)) {
  console.error('import anchor not found')
  process.exit(1)
}
const withImports = source.replace(importAnchor, '  expiryInSeconds,\n  planCookieCopy,\n  planPartitions\n} from')
writeFileSync(file, withImports + addition)
console.log('tests appended, bytes now ' + (withImports.length + addition.length))
