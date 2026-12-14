#!/usr/bin/env node
/**
 * Check the hand-written cuts table against the measurements it claims to use.
 *
 * The table in docs/browser-manager-cuts.md is hand-written because it carries verdicts, not just numbers.
 * The machine-checkable parts are:
 *   - the title's wc -l total;
 *   - section 0(1)'s frozen/actual logic and raw values;
 *   - section 1's 15 rows (including 4a-4d): interval, raw length and logic;
 *   - section 3's selected rows: interval and logic;
 *   - the total line: row/segment counts, sum, union, file, difference and outside parts.
 *
 * Current measurements come only from scripts/segments.mjs --json and the original logicLines function in
 * scripts/arch-gates.mjs. A field this parser cannot recognize is a parse failure (exit 2), never a value
 * mismatch (exit 1): a missing reading must not be reported as a stale table.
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

class ParseError extends Error {
  constructor(message, line = 1) {
    super(message)
    this.line = line
  }
}

function readAnchors() {
  const testPath = path.join(ROOT, TEST)
  const text = readFileSync(testPath, 'utf8')
  const match = /const ANCHORS\s*=\s*'([^']+)'/.exec(text)
  if (!match) throw new ParseError(`ANCHORS string not found in ${TEST}`)
  return match[1]
}

function extractLogicLines() {
  const gatePath = path.join(ROOT, 'scripts', 'arch-gates.mjs')
  const gateText = readFileSync(gatePath, 'utf8')
  const start = gateText.indexOf('function logicLines(text)')
  if (start < 0) throw new ParseError('logicLines not found in scripts/arch-gates.mjs')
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
  if (end < 0) throw new ParseError('logicLines did not balance')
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
    throw new ParseError(`segments.mjs failed (${result.status}): ${detail || 'no output'}`)
  }
  return JSON.parse(result.stdout)
}

function numberFrom(text, pattern, section, line = 1) {
  const match = pattern.exec(text)
  if (!match) throw new ParseError(`${section}: cannot read the number`, line)
  return Number(match[1].replace(/,/g, ''))
}

function parseInterval(label) {
  const match = /^(\d+)[\u2013-](\d+)$/.exec(label)
  if (!match) throw new ParseError(`unexpected segment label: ${label}`)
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
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > wcLines) {
      throw new ParseError(`invalid range ${start}-${end}`)
    }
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

  // The sum and union differ exactly where two segment intervals overlap. Merge the ranges first, then
  // measure each disjoint merged range with the same logicLines function.
  const ranges = [...actual].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ start: range.start, end: range.end })
  }
  const unionLogic = merged.reduce((sum, range) => sum + measure(range.start, range.end), 0)
  const overlapLogic = sumSegmentLogic - unionLogic

  const mismatches = []
  const compare = (line, label, written, actualValue) => {
    if (written !== actualValue) mismatches.push({ line, label, written, actual: actualValue })
  }

  const titleLine = docLines.findIndex((line) => line.startsWith('# `src/main/browser-manager.ts`'))
  if (titleLine < 0) throw new ParseError('unrecognized title line: file title not found', 1)
  const titleText = docLines[titleLine]
  const titleRaw = numberFrom(titleText, /\uFF08([\d,]+) \u884c\uFF09/, 'unrecognized title line', titleLine + 1)
  compare(titleLine + 1, 'title total lines', titleRaw, wcLines)

  const section0Line = docLines.findIndex((line) => line.includes('冻结在 **') && line.includes('同一把尺子现量'))
  if (section0Line < 0) throw new ParseError('unrecognized section 0(1): frozen/actual line not found', 1)
  const section0Text = docLines[section0Line]
  const frozen = numberFrom(section0Text, /冻结在 \*\*([\d,]+)\*\* 逻辑行/, 'unrecognized section 0(1)', section0Line + 1)
  const section0Actual = numberFrom(section0Text, /同一把尺子现量也是 \*\*([\d,]+)\*\*/, 'unrecognized section 0(1)', section0Line + 1)
  const section0Raw = numberFrom(section0Text, /\uFF08raw ([\d,]+)\uFF09/, 'unrecognized section 0(1)', section0Line + 1)
  compare(section0Line + 1, 'section 0(1) frozen logic', frozen, fileLogic)
  compare(section0Line + 1, 'section 0(1) actual logic', section0Actual, fileLogic)
  compare(section0Line + 1, 'section 0(1) raw lines', section0Raw, wcLines)

  // Section 1 is the 15-row table (12 segments with 4a-4d split out). Its cells carry interval/raw/logic.
  let inSection1 = false
  let section1Rows = 0
  let section1LogicSum = 0
  for (let i = 0; i < docLines.length; i += 1) {
    const line = docLines[i]
    if (line.startsWith('## 1.')) {
      inSection1 = true
      continue
    }
    if (inSection1 && line.startsWith('## ')) break
    if (!inSection1 || !line.startsWith('|')) continue
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells.length < 5 || !/^\d+[a-z]?$/.test(cells[1])) continue
    const range = /^(\d+)[\u2013-](\d+)/.exec(cells[3])
    const raw = /\*\*([\d,]+)\*\*/.exec(cells[3])
    const logic = /\*\*([\d,]+)\*\*/.exec(cells[4])
    if (!range || !raw || !logic) throw new ParseError(`unrecognized section 1 row ${cells[1]}`, i + 1)
    section1Rows += 1
    const start = Number(range[1])
    const end = Number(range[2])
    const writtenRaw = Number(raw[1].replace(/,/g, ''))
    const writtenLogic = Number(logic[1].replace(/,/g, ''))
    const actualLogic = measure(start, end)
    section1LogicSum += writtenLogic
    compare(i + 1, `section 1 row ${cells[1]} raw`, writtenRaw, end - start + 1)
    compare(i + 1, `section 1 row ${cells[1]} logic`, writtenLogic, actualLogic)
  }
  if (section1Rows === 0) throw new ParseError('unrecognized section 1: no table rows', 1)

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
    if (!values || values.length === 0) throw new ParseError(`unrecognized section 3 row ${start}-${end}`, i + 1)
    const writtenLogic = Number(values[values.length - 1])
    const containing = actual.find((item) => item.start <= start && item.end >= end)
    if (!containing) {
      compare(i + 1, `section 3 row ${start}-${end} interval`, `${start}-${end}`, actual.map((item) => item.label).join(','))
      continue
    }
    compare(i + 1, `section 3 row ${start}-${end} logic`, writtenLogic, measure(start, end))
  }
  if (section3Rows === 0) throw new ParseError('unrecognized section 3: no table rows', 1)

  const totalLine = docLines.findIndex((line) => line.startsWith('合计：'))
  if (totalLine < 0) throw new ParseError('unrecognized total line: not found', 1)
  let totalEnd = totalLine + 1
  while (totalEnd < docLines.length && docLines[totalEnd].trim() !== '' && !docLines[totalEnd].startsWith('## ')) totalEnd += 1
  const totalText = docLines.slice(totalLine, totalEnd).join(' ')

  let rowCount
  let segmentCount
  let totalSum
  let totalUnion
  let totalFile
  let totalDifference
  let totalOutside
  try {
    rowCount = numberFrom(totalText, /^合计：(\d+) 行/, 'unrecognized total line', totalLine + 1)
    segmentCount = numberFrom(totalText, /（(\d+) 段/, 'unrecognized total line', totalLine + 1)
    totalSum = numberFrom(totalText, /合计：[\s\S]*?\*\*([\d,]+)\*\*\s*逻辑行/, 'unrecognized total line', totalLine + 1)
    totalUnion = numberFrom(totalText, /按并集是 ([\d,]+)/, 'unrecognized total line', totalLine + 1)
    totalFile = numberFrom(totalText, /文件 \*\*([\d,]+)\*\*/, 'unrecognized total line', totalLine + 1)
    totalDifference = numberFrom(totalText, /两者之差 \*\*([\d,]+)\*\*/, 'unrecognized total line', totalLine + 1)
    totalOutside = numberFrom(totalText, /段外部分\s*\*\*([\d,]+)\*\*/, 'unrecognized total line', totalLine + 1)
  } catch (error) {
    if (error instanceof ParseError) throw new ParseError(`unrecognized total line: ${totalText}`, totalLine + 1)
    throw error
  }
  const prologueMatch = /prologue (\d+)[\u2013-](\d+)\s*\*\*([\d,]+)\*\*/.exec(totalText)
  const tailMatch = /尾段 (\d+)[\u2013-](\d+)\s*\*\*([\d,]+)\*\*/.exec(totalText)
  const gap1Match = /段间空隙 (\d+)[\u2013-](\d+)\s*\*\*([\d,]+)\*\*/.exec(totalText)
  const gap2Match = /与 (\d+)[\u2013-](\d+)\s*\*\*([\d,]+)\*\*/.exec(totalText)
  if (!prologueMatch || !tailMatch || !gap1Match || !gap2Match) {
    throw new ParseError(`unrecognized total line: ${totalText}`, totalLine + 1)
  }
  const prologueLogic = measure(Number(prologueMatch[1]), Number(prologueMatch[2]))
  const tailLogic = measure(Number(tailMatch[1]), Number(tailMatch[2]))
  const gap1Logic = measure(Number(gap1Match[1]), Number(gap1Match[2]))
  const gap2Logic = measure(Number(gap2Match[1]), Number(gap2Match[2]))
  const outsideLogic = fileLogic - unionLogic
  const difference = fileLogic - unionLogic
  const writtenPrologue = Number(prologueMatch[3].replace(/,/g, ''))
  const writtenTail = Number(tailMatch[3].replace(/,/g, ''))
  const writtenGap1 = Number(gap1Match[3].replace(/,/g, ''))
  const writtenGap2 = Number(gap2Match[3].replace(/,/g, ''))

  compare(totalLine + 1, 'total row count', rowCount, section1Rows)
  compare(totalLine + 1, 'total segment count', segmentCount, actual.length)
  compare(totalLine + 1, 'total segment sum', totalSum, sumSegmentLogic)
  compare(totalLine + 1, 'total union', totalUnion, unionLogic)
  compare(totalLine + 1, 'total file logic', totalFile, fileLogic)
  compare(totalLine + 1, 'total difference', totalDifference, difference)
  compare(totalLine + 1, 'total outside', totalOutside, outsideLogic)
  compare(totalLine + 1, 'prologue logic', writtenPrologue, prologueLogic)
  compare(totalLine + 1, 'tail logic', writtenTail, tailLogic)
  compare(totalLine + 1, 'gap 945-966 logic', writtenGap1, gap1Logic)
  compare(totalLine + 1, 'gap 1692-1730 logic', writtenGap2, gap2Logic)
  compare(totalLine + 1, 'outside parts sum', writtenPrologue + writtenTail + writtenGap1 + writtenGap2, totalOutside)
  const overlapMatch = /第 \d+ 段 ([\d,]+) 行与第 \d+ 段重叠/.exec(totalText)
  if (overlapMatch) compare(totalLine + 1, 'total overlap', Number(overlapMatch[1].replace(/,/g, '')), overlapLogic)
  compare(totalLine + 1, 'section 1 logic sum', section1LogicSum, sumSegmentLogic)

  if (mismatches.length > 0) {
    for (const item of mismatches) {
      console.error(`${DOC}:${item.line}: ${item.label}: wrote ${item.written}, actual ${item.actual}`)
    }
    console.error(`cuts-check: ${mismatches.length} mismatch(es)`)
    process.exit(1)
  }

  console.log(
    `cuts-check: PASS ${FILE}: ${wcLines} raw, ${fileLogic} logic; ` +
      `${section1Rows} rows/${actual.length} segments, sum/union/file ${sumSegmentLogic}/${unionLogic}/${fileLogic}; ` +
      `outside ${outsideLogic} = ${prologueLogic} prologue + ${tailLogic} tail + ${gap1Logic}+${gap2Logic} gaps; ` +
      `${section3Rows} section-3 rows`
  )
}

try {
  main()
} catch (error) {
  const line = error instanceof ParseError ? error.line : 1
  console.error(`cuts-check: ${DOC}:${line}: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}
