#!/usr/bin/env node
/**
 * A checker for one shape of edit: "this line changed only by inserting a prefix before a name".
 *
 * Why it exists: `#106` wants the session state out of `agent/index.ts`, and that is ~683 references
 * across 30 names. Reviewing that by eye is not review, and a suite cannot see it either - the code
 * still compiles if one occurrence is missed, and it compiles just as well when the prefix lands on a
 * local variable that happens to share the name. So the edit gets an instrument instead of a promise:
 * every changed line must be explainable as "delete a line, insert the prefix before a name, nothing
 * else", and no changed line may sit in a scope that binds that name locally.
 *
 * The second half is the part that matters. `const { transcript } = card` two lines above makes a
 * later `transcript.push(1)` a use of the local, not of module state; a per-line check cannot see
 * that, and prefixing it would silently read the module variable instead. So the check is
 * scope-aware: find the enclosing top-level declaration, then look for a binding of the name that the
 * changed line actually uses.
 *
 * Usage:
 *   node scripts/prefix-diff.mjs <before.ts> <after.ts> --fields a,b,c [--prefix session.] [--no-shadow]
 *
 * Exit codes: 0 clean, 1 a changed line is not a pure prefix insertion or is shadowed, 2 bad usage.
 */
import { readFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const VALUE_FLAGS = new Set(['--fields', '--prefix'])
// Positional arguments skip the value of --fields/--prefix: it does not start with `--`, so a naive
// filter reads it as a third path and every run ends in the usage message.
const paths = []
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (VALUE_FLAGS.has(arg)) {
    i += 1
    continue
  }
  if (arg.startsWith('--')) continue
  paths.push(arg)
}
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at === -1 || at === argv.length - 1 ? fallback : argv[at + 1]
}
const prefix = option('--prefix', 'session.')
const fields = option('--fields', '')
  .split(',')
  .map((f) => f.trim())
  .filter(Boolean)
const checkShadow = !argv.includes('--no-shadow')

if (paths.length !== 2 || fields.length === 0) {
  console.error('usage: node scripts/prefix-diff.mjs <before> <after> --fields a,b,c [--prefix session.] [--no-shadow]')
  process.exit(2)
}

const before = readFileSync(paths[0], 'utf8').replace(/\r\n/g, '\n').split('\n')
const after = readFileSync(paths[1], 'utf8').replace(/\r\n/g, '\n').split('\n')

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Longest first, so `generationToken` is never read as `generation`. */
const byLength = [...fields].sort((a, b) => b.length - a.length)
const namePattern = byLength.map(escape).join('|')
const prefixEscaped = escape(prefix)

/** Remove the prefix wherever it sits directly before one of the names. */
const unprefix = (line) =>
  line.replace(new RegExp(`(?<![A-Za-z0-9_$.])${prefixEscaped}(?=(?:${namePattern})(?![A-Za-z0-9_$]))`, 'g'), '')

const indentOf = (line) => (/^[ \t]*/.exec(line) ?? [''])[0].length
const isDeclaration = (line) =>
  /^(export )?(async )?function |^(export )?const [A-Za-z0-9_$]+ = (async )?\(/.test(line)

/** The line where the scope containing `index` starts: its enclosing top-level declaration. */
const scopeStart = (index) => {
  for (let i = index; i > 0; i -= 1) {
    if (isDeclaration(before[i - 1]) && indentOf(before[i - 1]) === 0) return i - 1
  }
  return 0
}

/** The end of the same scope: the last line before the next top-level declaration. */
const scopeEnd = (index) => {
  for (let i = index + 1; i < before.length; i += 1) {
    if (isDeclaration(before[i]) && indentOf(before[i]) === 0) return i - 1
  }
  return before.length - 1
}

/**
 * Which of the names this line uses is bound locally in its scope?
 *
 * Only names that appear on the changed line are considered. The first version reported the first
 * binding found anywhere in the block, so a `transcript.push(1)` line was told "a local status is
 * declared in this scope" - true, and useless. An instrument with a misleading message sends the
 * reader to fix the wrong place.
 */
const shadowFor = (line, from, to) => {
  const block = before.slice(from, to + 1).join('\n')
  for (const field of byLength) {
    const name = escape(field)
    if (!new RegExp(`(?<![A-Za-z0-9_$.])${name}(?![A-Za-z0-9_$])`).test(line)) continue
    if (new RegExp(`\\b(?:const|let|var)\\s+${name}(?![A-Za-z0-9_$])`).test(block)) {
      return `a local ${field} is declared in this scope`
    }
    if (new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(block)) {
      return `${field} is destructured in this scope`
    }
    if (new RegExp(`[(,]\\s*${name}\\s*[:)]`).test(block)) {
      return `${field} arrives as a parameter of this scope`
    }
    if (new RegExp(`\\bfor\\s*\\(\\s*(?:const|let)\\s+${name}\\b`).test(block)) {
      return `${field} is a loop binding in this scope`
    }
  }
  return null
}

const violations = []
const shadowed = []
let changed = 0
const limit = Math.max(before.length, after.length)
for (let i = 0; i < limit; i += 1) {
  const was = before[i]
  const now = after[i]
  if (was === now) continue
  changed += 1
  const where = `line ${i + 1}`
  if (was === undefined || now === undefined) {
    violations.push(`${where}: line added or removed - a pure prefix insertion cannot change the line count`)
    continue
  }
  if (unprefix(now) !== was) {
    violations.push(`${where}: not a pure prefix insertion\n    before: ${was.trim()}\n    after:  ${now.trim()}`)
    continue
  }
  if (checkShadow) {
    const reason = shadowFor(was, scopeStart(i), scopeEnd(i))
    if (reason !== null) shadowed.push(`${where}: ${reason}\n    ${was.trim()}`)
  }
}

for (const line of violations) console.log(`FAIL ${line}`)
for (const line of shadowed) console.log(`SHADOW ${line}`)
console.log(`${changed} changed line(s); ${violations.length} not a prefix insertion; ${shadowed.length} shadowed`)
process.exit(violations.length === 0 && shadowed.length === 0 ? 0 : 1)
