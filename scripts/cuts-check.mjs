#!/usr/bin/env node
/**
 * Check the hand-written cuts table against the measurements it claims to use.
 *
 * The table in docs/browser-manager-cuts.md is hand-written because it carries verdicts, not just numbers.
 * Four kinds of number in it are machine-checkable:
 *   - the title's wc -l total;
 *   - section 0(1)'s frozen/actual logic and raw values;
 *   - section 3's interval and logic row for each listed segment;
 *   - the total line's segment sum, union, file, difference and outside parts.
 *
 * The current measurements come from scripts/segments.mjs --json and the original logicLines function in
 * scripts/arch-gates.mjs. This script does not count logic lines a second way.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.env.ASTER_REPO_ROOT ?? path.join(SCRIPT_DIR, '..'))
const FILE = 'src/main/browser-manager.ts'
const DOC = 'docs/browser-manager-cuts.md'
const TEST = 'tests/browser-manager-segments.test.ts'
const MAX_BUFFER = 64 * 1024 * 1024

function readAnchors() {
  const testPath = path.join(ROOT, TEST)
  const text = readFileSync(testPath, 'utf8')
  const match = /const ANCHORS\s*=\s*'([^']+)'/.exec(text)
  if (!match) throw new Error(`ANCHORS string not found in ${TEST}`)
  return match[1]
}

function extractLogicLines() {
  const gatePath = path.join(ROOT, 'scripts', 'arch-gates.mjs')
  const gateText = readFileSync(gatePath, 'utf8')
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

function readSegments(anchors) {
  const result = spawnSync(process.execPath, ['scripts/segments.mjs', FILE, '--anchors', anchors, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER
  })
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    throw new Error(`segments.mjs failed (${result.status}): ${detail || 'no output'}`)
  }
  return JSON.parse(result.stdout)
}

function number(text, pattern, label) {
  const match = pattern.exec(text)
  if (!match) throw new Error(`missing ${label}`)
  return Number(match[1].replace(/,/g, ''))
}

function parseInterval(label) {
  const match = /^(\d+)-(\d+)$/.exec(label)
  if (!match) throw new Error(`unexpected segment label: ${label}`)
  return { start: Number(match[1]), end: Number(match[2]) }
}

function main() {
  const source = readFileSync(path.join(ROOT, FILE), 'utf8')
  const sourceLines = source.split(String.fromCharCode(10))
  const wcLines = (source.match(/\n/g) ?? []).length
  const logicLines = extractLogicLines()
  const segmentsReport = readSegments(readAnchors())
  const doc = readFileSync(path.join(ROOT, DOC), 'utf8')
  const docLines = doc.split(/\r?\n/)

  const measure = (start, end) => {
    const prefix = sourceLines.slice(0, start - 1).join(String.fromCharCode(10)) + (start > 1 ? String.fromCharCode(10) : '')
    const body = sourceLines.slice(start - 1, end).join(String.fromCharCode(10))
    return logicLines(prefix + body) - logicLines(prefix)
  }

  const actual = segmentsReport.segments.map((segment) => {
    const range = parseInterval(segment.label)
    return { ...range, label: segment.label, logic: measure(range.start, range.end) }
  })
  const fileLogic = logicLines(source)
  const sumSegmentLogic = actual.reduce((sum, segment) => sum + segment.logic, 0)

  // Measure the union of the listed intervals by merging overlapping/adjacent ranges. The sum is larger
  // than the union exactly where two hand-written rows overlap.
  const ranges = [...actual].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ start: range.start, end: range.end })
  }
  const unionLogic = merged.reduce((sum, range) => sum + measure(range.start, range.end), 0)
  const overlapLogic = sumSegmentLogic - unionLogic
  const outsideLogic = fileLogic - unionLogic
  const difference = fileLogic - sumSegmentLogic
  const prologueLogic = measure(1, 419)
  const tailLogic = measure(3437, wcLines)
  const gap1Logic = measure(1031, 1052)
  const gap2Logic = measure(1778, 1816)

  const mismatches = []
  const compare = (line, label, written, actualValue) => {
    if (written !== actualValue) mismatches.push({ line, label, written, actual: actualValue })
  }
  const missing = (line, label, actualValue) => {
    mismatches.push({ line, label, written: 'missing', actual: actualValue })
  }

  const titleLine = docLines.findIndex((line) => line.startsWith('# `src/main/browser-manager.ts`'))
  if (titleLine < 0) missing(1, 'title line', wcLines)
  else {
    try {
      compare(titleLine + 1, 'title total lines', number(docLines[titleLine], /\uFF08([\d,]+) \u884c\uFF09/, 'title lines'), wcLines)
    } catch {
      missing(titleLine + 1, 'title total lines', wcLines)
    }
  }

  const section0Line = docLines.findIndex((line) => line.includes('冻结在 **') && line.includes('同一把尺子现量'))
  if (section0Line < 0) {
    missing(1, 'section 0(1)', `${fileLogic} logic / ${wcLines} raw`)
  } else {
    const line = docLines[section0Line]
    for (const [label, pattern, actualValue] of [
      ['section 0(1) frozen logic', /冻结在 \*\*([\d,]+)\*\* 逻辑行/, fileLogic],
      ['section 0(1) actual logic', /同一把尺子现量也是 \*\*([\d,]+)\*\*/, fileLogic],
      ['section 0(1) raw lines', /\uFF08raw ([\d,]+)\uFF09/, wcLines]
    ]) {
      try {
        compare(section0Line + 1, label, number(line, pattern, label), actualValue)
      } catch {
        missing(section0Line + 1, label, actualValue)
      }
    }
  }

  let inSection3 = false
  let section3Rows = 0
  for (let i = 0; i < docLines.length; i += 1) {
    const line = docLines[i]
    if (line.startsWith('## 3.')) {
      inSection3 = true
      continue
    }
    if (inSection3 && line.startsWith('## ')) break
    if (!inSection3) continue
    const row = /^\s*(\d+)[\u2013-](\d+)\b(.*)$/.exec(line)
    if (!row) continue
    section3Rows += 1
    const start = Number(row[1])
    const end = Number(row[2])
    const tail = row[3].split(/\u2190|\uFF08/)[0].trim()
    const values = tail.match(/\d+/g)
    if (!values || values.length === 0) {
      missing(i + 1, `section 3 row ${start}-${end} logic`, measure(start, end))
      continue
    }
    const writtenLogic = Number(values[values.length - 1])
    const segment = actual.find((item) => item.start === start && item.end === end)
    if (!segment) {
      missing(i + 1, `section 3 row ${start}-${end} interval`, actual.map((item) => item.label).join(','))
      continue
    }
    compare(i + 1, `section 3 row ${start}-${end} logic`, writtenLogic, segment.logic)
  }
  if (section3Rows === 0) missing(1, 'section 3 rows', actual.length)

  const totalLine = docLines.findIndex((line) => line.startsWith('合计：'))
  if (totalLine < 0) {
    missing(1, 'total line', `${sumSegmentLogic}/${unionLogic}/${fileLogic}`)
  } else {
    const line = docLines[totalLine]
    for (const [label, pattern, actualValue] of [
      ['total segments', /(\d+) 段 \*\*[\d,]+\*\* 逻辑行/, actual.length],
      ['total segment sum', /(\d+) 段 \*\*([\d,]+)\*\* 逻辑行/, sumSegmentLogic, 2],
      ['total union', /按并集是 ([\d,]+)/, unionLogic],
      ['total file logic', /；文件 \*\*([\d,]+)\*\*/, fileLogic],
      ['total difference', /两者之差 \*\*([\d,]+)\*\*/, difference],
      ['total outside', /段外部分 \*\*([\d,]+)\*\*/, outsideLogic],
      ['total overlap', /\u2212 重叠 \*\*([\d,]+)\*\*/, overlapLogic],
      ['prologue logic', /prologue 1\u2013419 \*\*([\d,]+)\*\*/, prologueLogic],
      ['tail logic', /尾段 3437\u20133512 \*\*([\d,]+)\*\*/, tailLogic],
      ['gap 1031-1052 logic', /段间空隙 1031\u20131052 \*\*([\d,]+)\*\*/, gap1Logic],
      ['gap 1778-1816 logic', /与 1778\u20131816 \*\*([\d,]+)\*\*/, gap2Logic]
    ]) {
      try {
        const written = label === 'total segment sum'
          ? Number(pattern.exec(line)[2].replace(/,/g, ''))
          : number(line, pattern, label)
        compare(totalLine + 1, label, written, actualValue)
      } catch {
        missing(totalLine + 1, label, actualValue)
      }
    }
    compare(totalLine + 1, 'outside parts sum', prologueLogic + tailLogic + gap1Logic + gap2Logic, outsideLogic)
  }

  if (mismatches.length > 0) {
    for (const item of mismatches) {
      console.error(`${DOC}:${item.line}: ${item.label}: wrote ${item.written}, actual ${item.actual}`)
    }
    console.error(`cuts-check: ${mismatches.length} mismatch(es)`)
    process.exit(1)
  }

  console.log(
    `cuts-check: PASS ${FILE}: ${wcLines} raw, ${fileLogic} logic; ` +
      `${actual.length} segments, sum/union/file ${sumSegmentLogic}/${unionLogic}/${fileLogic}; ` +
      `outside ${outsideLogic} = ${prologueLogic} prologue + ${tailLogic} tail + ${gap1Logic}+${gap2Logic} gaps; ` +
      `${section3Rows} section-3 rows`
  )
}

try {
  main()
} catch (error) {
  console.error(`cuts-check: ${DOC}:1: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
