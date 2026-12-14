#!/usr/bin/env node
/**
 * One lane self-check: the nine cells that every cut otherwise runs by hand.
 *
 * What it runs, in order: frozen values, four architecture gates, tsc (node/web/test), build, the
 * suite, and `git status --porcelain` before and after. The summary is shaped like a reading head;
 * every number points at the raw file and line under `--out`, because a summary that replaces the
 * original output is the same failure mode as a green gate nobody executed.
 *
 * When not to use it: while another suite or verification is running. The suite cell owns the
 * machine's suite slot (the same rule as running `node scripts/run-tests.mjs` by hand), so this is
 * one check at a time, not a parallel runner. It never edits tracked files and never merges.
 *
 * Reads are taken from this tree: `ASTER_REPO_ROOT` when set, otherwise the directory above this
 * script. The build is written under `--out/build` rather than the repository's `out/`, so the
 * porcelain cell can stay honest; the build hashes therefore belong to that temporary output.
 *
 * Usage: node scripts/lane-check.mjs [--out <dir>] [--concurrency N] [--no-suite]
 *   --out         where logs and the build go (default: OS temp / lane-check-<pid>)
 *   --concurrency suite concurrency; default is 3 when free memory is at least 5 GB, else 2
 *   --no-suite    for a check while the suite slot is busy; prints SKIPPED and exits 2, never green
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.env.ASTER_REPO_ROOT ?? path.join(SCRIPT_DIR, '..'))
const MAX_BUFFER = 64 * 1024 * 1024

function usage() {
  console.log(`lane-check: one read-only lane self-check

Usage: node scripts/lane-check.mjs [--out <dir>] [--concurrency N] [--no-suite]

  --out <dir>       logs and the temporary build; default: OS temp / lane-check-<pid>
  --concurrency N   suite concurrency, 1 or more; default 3 when free memory >= 5 GB, else 2
  --no-suite        skip the suite while its slot is busy (summary says SKIPPED, exit 2)
  -h, --help        this text

Cells: frozen values, in-flight merge, four gates, tsc node/web/test, build, segments --check,
main-map --check, cuts --check, suite, porcelain before/after. An in-flight merge makes the summary INCOMPLETE and exits non-zero: readings on a
half-merged tree are not readings. Tracked files are never written. The build goes to
<out>/build, not the repository's out/.`)
}

function parseArgs(argv) {
  const options = { out: null, concurrency: null, suite: true }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      usage()
      process.exit(0)
    }
    if (arg === '--out') {
      const value = argv[i + 1]
      if (value === undefined) throw new Error('--out needs a directory')
      options.out = value
      i += 1
      continue
    }
    if (arg === '--concurrency') {
      const value = Number(argv[i + 1])
      if (!Number.isInteger(value) || value < 1) throw new Error('--concurrency needs a whole number of 1 or more')
      options.concurrency = value
      i += 1
      continue
    }
    if (arg === '--no-suite') {
      options.suite = false
      continue
    }
    throw new Error(`unknown option: ${arg}`)
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
const OUT = path.resolve(options.out ?? path.join(os.tmpdir(), `lane-check-${process.pid}`))
const ROOT_PREFIX = `${ROOT}${path.sep}`
if (OUT === ROOT || OUT.startsWith(ROOT_PREFIX)) {
  console.error(`lane-check: --out must be outside the repository (got ${OUT})`)
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

const cells = []
const addCell = (name, ok, summary, ref = null, details = []) => cells.push({ name, ok, summary, ref, details })
const BENCH_LOCK_PATH = process.env.ASTER_BENCH_LOCK || 'D:/tmp/bench-owner.txt'
const BENCH_OWNER = process.env.ASTER_BENCH_OWNER || process.env.SLOCK_CURRENT_AGENT_ID || process.env.SLOCK_AGENT_ID || process.env.USERNAME || `pid-${process.pid}`
const BENCH_STALE_MS = 2 * 60 * 60 * 1000

function benchLockText(purpose) {
  const command = `node ${path.normalize(process.argv[1])} ${process.argv.slice(2).join(' ')}`.trim()
  return `${BENCH_OWNER}\n${new Date().toISOString()}\ncommand: ${command}; purpose: ${purpose}\n`
}

function readBenchLock(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length !== 3 || lines.some((line) => line.trim() === '')) return null
  return { lines, holder: lines[0], at: Date.parse(lines[1]) }
}

function ownBenchLock(text) {
  let released = false
  return {
    text,
    release: () => {
      if (released) return
      released = true
      try {
        if (fs.readFileSync(BENCH_LOCK_PATH, 'utf8') === text) fs.unlinkSync(BENCH_LOCK_PATH)
      } catch {
        // Another writer already removed or replaced it.
      }
    }
  }
}

function tryBenchLock(purpose) {
  const text = benchLockText(purpose)
  fs.mkdirSync(path.dirname(BENCH_LOCK_PATH), { recursive: true })
  try {
    fs.writeFileSync(BENCH_LOCK_PATH, text, { encoding: 'utf8', flag: 'wx' })
    return { ok: true, ...ownBenchLock(text) }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const raw = fs.readFileSync(BENCH_LOCK_PATH, 'utf8')
  const parsed = readBenchLock(raw)
  if (!parsed) return { ok: false, raw: raw.trimEnd(), reason: 'lock file is not three readable lines' }
  if (parsed.holder === BENCH_OWNER) {
    fs.writeFileSync(BENCH_LOCK_PATH, text)
    return { ok: true, ...ownBenchLock(text) }
  }
  if (!Number.isFinite(parsed.at)) return { ok: false, raw: raw.trimEnd(), reason: 'lock time is not an ISO timestamp' }
  if (Date.now() - parsed.at > BENCH_STALE_MS) {
    console.error(`bench lock: stale lock (${parsed.lines[1]}) taken over by ${BENCH_OWNER}`)
    fs.writeFileSync(BENCH_LOCK_PATH, text)
    return { ok: true, ...ownBenchLock(text) }
  }
  return { ok: false, raw: raw.trimEnd(), reason: 'another bench is running' }
}


function writeLog(name, text) {
  const file = path.join(OUT, `${name}.log`)
  writeFileSync(file, text)
  return file
}

function lineOf(text, predicate) {
  const lines = text.split(/\r?\n/)
  const index = lines.findIndex(predicate)
  return index < 0 ? 1 : index + 1
}

function lastLine(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  return lines.length === 0 ? 1 : lines.length
}

// The anchors belong to the segments test; reading them here keeps lane-check from growing a second,
// silently-stale copy of the list.
function readSegmentsAnchors() {
  const file = path.join(ROOT, 'tests', 'browser-manager-segments.test.ts')
  const text = readFileSync(file, 'utf8')
  const match = /const ANCHORS\s*=\s*'([^']+)'/.exec(text)
  if (!match) throw new Error(`ANCHORS string not found in ${path.relative(ROOT, file)}`)
  return match[1]
}

function run(name, command, args, { timeout = 5 * 60 * 1000, env = process.env } = {}) {
  const started = Date.now()
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    env,
    maxBuffer: MAX_BUFFER,
    shell: process.platform === 'win32' && command === 'npm'
  })
  const rawText = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `
${result.error.stack ?? result.error.message}` : ''}`
  const code = result.status ?? (result.error ? 1 : 0)
  const text = rawText.trim() === '' ? `exit ${code}
` : rawText
  const file = writeLog(name, text)
  return {
    code,
    signal: result.signal,
    text,
    rawText,
    file,
    milliseconds: Date.now() - started
  }
}

function gitOutput(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' })
  return { code: result.status ?? 1, text: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

function porcelain(name) {
  const result = run(name, 'git', ['status', '--porcelain'], { timeout: 60 * 1000 })
  return { ...result, clean: result.code === 0 && result.rawText.trim() === '' }
}

function md5(file) {
  if (!existsSync(file)) return 'missing'
  return createHash('md5').update(readFileSync(file)).digest('hex')
}

function extractLogicLines(gateText) {
  const start = gateText.indexOf('function logicLines(text)')
  if (start < 0) throw new Error('logicLines not found in scripts/arch-gates.mjs')
  let depth = 0
  let end = -1
  for (let i = gateText.indexOf('{', start); i < gateText.length; i += 1) {
    if (gateText[i] === '{') depth += 1
    else if (gateText[i] === '}') {
      depth -= 1
      if (depth === 0) {
        end = i + 1
        break
      }
    }
  }
  if (end < 0) throw new Error('logicLines did not balance')
  return new Function(`return (${gateText.slice(start, end).replace('function logicLines', 'function')})`)()
}

// ---- porcelain before: a dirty lane is not a reading, so stop before spending the suite slot.
const before = porcelain('porcelain-before')
const head = gitOutput(['rev-parse', '--short', 'HEAD']).text.trim()
const tree = gitOutput(['rev-parse', 'HEAD^{tree}']).text.trim().slice(0, 8)
writeLog('head', `${head}
${tree}
`)
addCell(
  'porcelain-before',
  before.clean,
  before.clean ? '0' : 'RED dirty before the check',
  'porcelain-before.log:1',
  before.clean ? [] : before.text.trim().split(String.fromCharCode(10)).slice(0, 5).map((line) => `${line} (porcelain-before.log:1)`)
)

// ---- in-flight merge: a half-merged tree must not read as a lane.
const mergeHeadResult = gitOutput(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
const mergeHead = mergeHeadResult.code === 0 ? mergeHeadResult.text.trim() : 'none'
const mergeInFlight = mergeHead !== 'none'
writeLog('merge-head', `${mergeHead}\n`)
addCell(
  'merge',
  !mergeInFlight,
  mergeInFlight ? `IN-FLIGHT ${mergeHead.slice(0, 8)}` : 'none',
  'merge-head.log:1',
  mergeInFlight ? [`MERGE_HEAD ${mergeHead}; readings on this tree are not trustworthy (merge-head.log:1)`] : []
)

let benchLock = null
let benchConflict = null
if (!mergeInFlight) {
  const candidate = tryBenchLock('lane-check')
  if (candidate.ok) {
    benchLock = candidate
    writeLog('bench-lock', candidate.text)
    addCell('bench-lock', true, `owned by ${BENCH_OWNER}`, 'bench-lock.log:1', [])
    process.on('exit', candidate.release)
  } else {
    benchConflict = candidate
    const marker = `BENCH_LOCK_CONFLICT: ${candidate.reason}; two simultaneous runs make the numbers invalid`
    writeLog('bench-lock', `${candidate.raw}\n${marker}\n`)
    console.error(candidate.raw)
    console.error(marker)
    addCell('bench-lock', true, 'HELD BY OTHER', 'bench-lock.log:1', [])
  }
}

// ---- frozen values: the same logicLines the gate uses, read from its source rather than copied.
let frozenRows = []
let frozenOk = true
let frozenDetails = []
let frozenRef = 'frozen.log:1'
try {
  const gatePath = path.join(ROOT, 'scripts', 'arch-gates.mjs')
  const gateText = readFileSync(gatePath, 'utf8')
  const logicLines = extractLogicLines(gateText)
  const mapMatch = /const GRANDFATHERED = new Map\(\[([\s\S]*?)\n\]\)/.exec(gateText)
  if (!mapMatch) throw new Error('GRANDFATHERED map not found')
  const rows = [...mapMatch[1].matchAll(/\['([^']+)',\s*(\d+)\]/g)].map((match) => ({ key: match[1], frozen: Number(match[2]) }))
  const rootCeiling = Number(/const ROOT_CEILING = (\d+)/.exec(gateText)?.[1])
  if (!Number.isFinite(rootCeiling)) throw new Error('ROOT_CEILING not found')
  const rootText = readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8')
  rows.push({ key: 'ROOT_CEILING (src/main/index.ts)', frozen: rootCeiling, root: true })
  for (const row of rows) {
    const file = row.root ? path.join(ROOT, 'src', 'main', 'index.ts') : path.join(ROOT, 'src', row.key)
    const text = readFileSync(file, 'utf8')
    const actual = logicLines(text)
    const total = text.split(String.fromCharCode(10)).length
    const diff = actual - row.frozen
    const ok = diff === 0
    if (!ok) frozenOk = false
    frozenRows.push({ ...row, actual, total, diff, ok })
  }
  const lines = frozenRows.map(
    (row) => `${row.key} table=${row.frozen} actual=${row.actual} diff=${row.diff > 0 ? '+' : ''}${row.diff} total=${row.total}`
  )
  writeLog('frozen', `${lines.join('\n')}\n`)
  const firstMismatch = frozenRows.findIndex((row) => !row.ok)
  frozenRef = `frozen.log:${firstMismatch < 0 ? 1 : firstMismatch + 1}`
  if (!frozenOk) {
    frozenDetails = frozenRows
      .map((row, index) => ({ row, line: index + 1 }))
      .filter(({ row }) => !row.ok)
      .map(({ row, line }) => `${row.key} table=${row.frozen} actual=${row.actual} diff=${row.diff > 0 ? '+' : ''}${row.diff} (frozen.log:${line})`)
  }
} catch (error) {
  frozenOk = false
  frozenDetails = [error instanceof Error ? error.message : String(error)]
  writeLog('frozen', `${frozenDetails[0]}\n`)
}
addCell('frozen', frozenOk, frozenOk ? `${frozenRows.length}/${frozenRows.length} equal` : 'RED table != current', frozenRef, frozenDetails)

// ---- four architecture gates.
const gates = run('gates', process.execPath, ['scripts/arch-gates.mjs'], { timeout: 2 * 60 * 1000 })
const gateLines = gates.text.split(/\r?\n/)
const gateRows = gateLines
  .map((line, index) => ({ line, index: index + 1 }))
  .filter(({ line }) => /^(ok|FAIL)\s+/.test(line))
const gatePass = gateRows.filter(({ line }) => line.startsWith('ok ')).length
const gateFails = gateRows.filter(({ line }) => line.startsWith('FAIL'))
const gatesOk = gates.code === 0 && gateFails.length === 0 && gateRows.length >= 4
const gatesRef = gateFails.length > 0 ? `gates.log:${gateFails[0].index}` : `gates.log:1-${Math.max(gateRows.length, 1)}`
addCell(
  'gates',
  gatesOk,
  gatesOk ? `${gatePass}/${gateRows.length} pass` : `RED ${gatePass}/${gateRows.length} pass`,
  gatesRef,
  gatesOk ? [] : (gateFails.length > 0 ? gateFails : [{ line: gateLines[lastLine(gates.text) - 1] ?? 'gate process failed', index: lastLine(gates.text) }]).map(
    ({ line, index }) => `${line.trim()} (gates.log:${index})`
  )
)

// ---- tsc x3, with the local compiler (never npx).
const tscProjects = [
  ['tsc-node', 'tsconfig.node.json'],
  ['tsc-web', 'tsconfig.web.json'],
  ['tsc-test', 'tsconfig.test.json']
]
const tscResults = tscProjects.map(([name, project]) => {
  const result = run(name, process.execPath, [path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', project, '--noEmit'], {
    timeout: 5 * 60 * 1000
  })
  const errorLine = lineOf(result.text, (line) => /error TS\d+/.test(line))
  return { name, project, ...result, errorLine }
})
const tscCodes = tscResults.map((result) => result.code)
const tscOk = tscCodes.every((code) => code === 0)
const tscRef = tscResults.map((result) => `${result.name}.log:${result.code === 0 ? 1 : result.errorLine}`).join(',')
addCell(
  'tsc',
  tscOk,
  `node/web/test ${tscCodes.join('/')}`,
  tscRef,
  tscOk
    ? []
    : tscResults
        .filter((result) => result.code !== 0)
        .map((result) => `${result.project}: ${result.text.split(/\r?\n/)[result.errorLine - 1]?.trim() ?? `exit ${result.code}`} (${result.name}.log:${result.errorLine})`)
)

// ---- build, redirected under --out so the repository stays untouched.
const buildOut = path.join(OUT, 'build')
const build = run(
  'build',
  process.execPath,
  [path.join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--outDir', buildOut],
  { timeout: 10 * 60 * 1000 }
)
const buildHashes = {
  main: md5(path.join(buildOut, 'main', 'index.js')),
  agent: md5(path.join(buildOut, 'main', 'agent.js')),
  preload: md5(path.join(buildOut, 'preload', 'index.js')),
  renderer: md5(path.join(buildOut, 'renderer', 'index.html'))
}
writeLog('build-md5', `${JSON.stringify(buildHashes, null, 2)}
`)
const buildRef = `build-md5.log:2,build.log:${lastLine(build.text)}`
addCell(
  'build',
  build.code === 0,
  build.code === 0 ? `0 (main=${buildHashes.main})` : `RED exit ${build.code}`,
  buildRef,
  build.code === 0 ? [] : [build.text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(-5).join(' | ')]
)

// ---- generated-document checks: cheap, read-only, and red on the author's machine before a merge.
let segmentsCheckArgs = []
try {
  segmentsCheckArgs = [
    'scripts/segments.mjs',
    'src/main/browser-manager.ts',
    '--anchors',
    readSegmentsAnchors(),
    '--doc',
    'docs/browser-manager-segments.md',
    '--check'
  ]
  const segmentsCheck = run('segments-check', process.execPath, segmentsCheckArgs, { timeout: 2 * 60 * 1000 })
  const segmentsLine = lineOf(
    segmentsCheck.text,
    (line) => line.includes('up to date') || line.includes('out of date') || line.startsWith('segments:') || /error/i.test(line)
  )
  const segmentsOk = segmentsCheck.code === 0
  addCell(
    'segments-check',
    segmentsOk,
    segmentsOk ? 'up to date' : `RED exit ${segmentsCheck.code}`,
    `segments-check.log:${segmentsLine}`,
    segmentsOk
      ? []
      : [
          `command: node ${segmentsCheckArgs.join(' ')}`,
          segmentsCheck.text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(-3).join(' | ')
        ]
  )
} catch (error) {
  addCell('segments-check', false, 'RED anchors not read', 'segments-check.log:1', [
    error instanceof Error ? error.message : String(error)
  ])
}

const mainMapArgs = ['scripts/gen-main-map.mjs', '--check']
const mainMapCheck = run('main-map-check', process.execPath, mainMapArgs, { timeout: 2 * 60 * 1000 })
const mainMapLine = lineOf(
  mainMapCheck.text,
  (line) => line.startsWith('gen-main-map:') || /error/i.test(line)
)
const mainMapOk = mainMapCheck.code === 0
addCell(
  'main-map-check',
  mainMapOk,
  mainMapOk ? 'up to date' : `RED exit ${mainMapCheck.code}`,
  `main-map-check.log:${mainMapLine}`,
  mainMapOk
    ? []
    : [
        `command: node ${mainMapArgs.join(' ')}`,
        mainMapCheck.text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(-3).join(' | ')
      ]
)

const cutsArgs = ['scripts/cuts-check.mjs']
const cutsCheck = run('cuts-check', process.execPath, cutsArgs, { timeout: 2 * 60 * 1000 })
const cutsLine = lineOf(cutsCheck.text, (line) => line.startsWith('cuts-check:') || line.startsWith('docs/'))
const cutsOk = cutsCheck.code === 0
addCell(
  'cuts-check',
  cutsOk,
  cutsOk ? 'pass' : `RED exit ${cutsCheck.code}`,
  `cuts-check.log:${cutsLine}`,
  cutsOk
    ? []
    : [
        `command: node ${cutsArgs.join(' ')}`,
        cutsCheck.text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(-3).join(' | ')
      ]
)

// ---- suite: one slot, auto concurrency from free memory.
let suiteSkipped = false
if (mergeInFlight) {
  suiteSkipped = true
  addCell('suite', true, 'SKIPPED (MERGE_HEAD present)', 'merge-head.log:1', [])
} else if (benchConflict) {
  suiteSkipped = true
  addCell('suite', true, 'SKIPPED (bench lock held by another)', 'bench-lock.log:1', [])
} else if (!options.suite) {
  suiteSkipped = true
  addCell('suite', true, 'SKIPPED (--no-suite)', null, [])
} else {
  const freeGiB = os.freemem() / 1024 ** 3
  const concurrency = options.concurrency ?? (freeGiB >= 5 ? 3 : 2)
  writeLog('suite-env', `concurrency=${concurrency}
free=${freeGiB.toFixed(2)}GB
`)
  const suite = run('suite', process.execPath, ['scripts/run-tests.mjs', '--concurrency', String(concurrency)], {
    timeout: 20 * 60 * 1000,
    env: { ...process.env, ASTER_BENCH_LOCK_NESTED: '1' }
  })
  const combinedMatch = /# combined: total from (\d+) file\(s\): tests (\d+) \/ pass (\d+) \/ fail (\d+) \/ skipped (\d+)/.exec(suite.text)
  const combinedLine = lineOf(suite.text, (line) => line.startsWith('# combined:'))
  const suiteOk = suite.code === 0 && combinedMatch !== null && Number(combinedMatch[4]) === 0
  const summary = combinedMatch
    ? `${combinedMatch[1]}f ${combinedMatch[2]}/${combinedMatch[3]}/${combinedMatch[4]}/${combinedMatch[5]} @c${concurrency} free=${freeGiB.toFixed(1)}GB`
    : `RED no combined line @c${concurrency} free=${freeGiB.toFixed(1)}GB`
  const firstFailure = lineOf(suite.text, (line) => line.startsWith('not ok'))
  addCell(
    'suite',
    suiteOk,
    summary,
    suiteOk ? `suite-env.log:1-2,suite.log:${combinedLine}` : `suite-env.log:1-2,suite.log:${firstFailure}`,
    suiteOk ? [] : [suite.text.split(/\r?\n/)[firstFailure - 1]?.trim() ?? `exit ${suite.code}`, `combined: ${combinedMatch ? 'present' : 'missing'} (suite.log:${combinedLine})`]
  )
}

// ---- porcelain after: the build went to --out, so any change here is a real leak.
const after = porcelain('porcelain-after')
addCell(
  'porcelain-after',
  after.clean,
  after.clean ? '0' : 'RED changed during the check',
  `porcelain-after.log:1`,
  after.clean ? [] : after.text.trim().split(/\r?\n/).slice(0, 5)
)

// ---- summary: one reading-head line, then the rows that do not fit on one line.
const failed = cells.filter((cell) => !cell.ok)
const otherFailed = failed.filter((cell) => cell.name !== 'merge')
const cellText = cells
  .map((cell) => `${cell.name} ${cell.summary}${cell.ref ? `[${cell.ref}]` : ''}`)
  .join(' · ')
const verdict = benchConflict || mergeInFlight ? 'INCOMPLETE' : failed.length > 0 ? 'FAIL' : suiteSkipped ? 'INCOMPLETE' : 'PASS'
console.log(`lane-check ${head}[head.log:1] tree=${tree}[head.log:2] · ${verdict} · ${cellText} · raw ${OUT}`)

if (frozenRows.length > 0) {
  console.log('frozen:')
  for (let i = 0; i < frozenRows.length; i += 1) {
    const row = frozenRows[i]
    const flag = row.ok ? '' : '  <== MISMATCH'
    console.log(
      `  ${row.key.padEnd(34)} table=${String(row.frozen).padStart(5)} actual=${String(row.actual).padStart(5)} diff=${row.diff > 0 ? '+' : ''}${row.diff} total=${row.total} (frozen.log:${i + 1})${flag}`
    )
  }
}

for (const cell of failed) {
  for (const detail of cell.details) console.log(`RED ${cell.name}: ${detail}`)
}
if (suiteSkipped) console.log(`RED suite: SKIPPED by ${mergeInFlight ? 'MERGE_HEAD' : '--no-suite'}; this run is not green`)
console.log(`raw: ${OUT}`)
process.exit(benchConflict ? 2 : otherFailed.length > 0 ? 1 : mergeInFlight || suiteSkipped ? 2 : 0)
