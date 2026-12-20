/**
 * @kind regression
 *
 * Cut 15 (#261): the structured schedule picker that replaces the typed sentence on Scheduled tasks
 * and Repeatable tasks. The pure draft->spec mapping is checked against the main scheduler's own
 * `nextOccurrenceAfter` (weekday numbering 0 = Sunday is the thing that breaks quietly), the renderer
 * mirror of that function is compared with the main one spec by spec, and the rendered picker is
 * checked for the three visible promises: controls follow the chosen frequency, the live sentence
 * names the spec and its next run, and an impossible once time marks the control, announces the
 * reason and disables the action.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { schedulePickerCopy } from '../src/renderer/src/copy/schedule-picker.js'
import { repeatableTasksCopy } from '../src/renderer/src/copy/repeatable-tasks.js'
import { catalogs } from '../src/renderer/src/messages.js'
import { translatorFor } from '../src/renderer/src/i18n.js'
import {
  ScheduleAddRow,
  SchedulePicker,
  WEEKDAY_ORDER,
  defaultScheduleDraft,
  draftToSpec,
  type ScheduleDraft
} from '../src/renderer/src/schedule-picker.js'
import { nextOccurrenceAfter } from '../src/renderer/src/schedule-text.js'
import type { ScheduleSpec } from '../src/renderer/src/schedule-text.js'
import { nextOccurrenceAfter as mainNextOccurrenceAfter } from '../src/main/scheduler.js'
import { RepeatableTasksForm } from '../src/renderer/src/repeatable-tasks-view.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

/** A fixed "now": 2026-12-20 10:00 local. Daily 09:00's next run is tomorrow 09:00. */
const NOW = new Date(2026, 11, 20, 10, 0, 0, 0).getTime()

type Language = 'zh-CN' | 'en'
const tFor = (language: Language): ((key: string, params?: Record<string, string | number>) => string) =>
  translatorFor(catalogs[language])

const tagOf = (html: string, pattern: RegExp): string => {
  const match = pattern.exec(html)
  assert.ok(match, `missing markup ${pattern} in:\n${html}`)
  return match[0]
}

const renderPicker = (
  value: ScheduleDraft,
  options: { now?: number; language?: Language; allowNone?: boolean; children?: ReactNode } = {}
): string => {
  const language = options.language ?? 'zh-CN'
  return renderToStaticMarkup(
    createElement(SchedulePicker, {
      value,
      onChange: () => undefined,
      idPrefix: 'schedule',
      now: options.now ?? NOW,
      language,
      t: tFor(language),
      allowNone: options.allowNone ?? false,
      children: options.children
    })
  )
}

const renderAddRow = (draft: ScheduleDraft, language: Language = 'zh-CN'): string =>
  renderToStaticMarkup(
    createElement(ScheduleAddRow, {
      draft,
      onChange: () => undefined,
      now: NOW,
      language,
      t: tFor(language),
      addLabel: tFor(language)('schedule.add'),
      onAdd: () => undefined
    })
  )

const renderRepeatableForm = (draft: ScheduleDraft, language: Language = 'zh-CN'): string =>
  renderToStaticMarkup(
    createElement(RepeatableTasksForm, {
      name: '',
      prompt: '',
      draft,
      now: NOW,
      language,
      t: tFor(language),
      k: repeatableTasksCopy(language),
      onNameChange: () => undefined,
      onPromptChange: () => undefined,
      onDraftChange: () => undefined,
      onSave: () => undefined
    })
  )

test('draftToSpec maps daily, weekly, once and none to the scheduler spec', () => {
  assert.deepEqual(draftToSpec(defaultScheduleDraft('daily'), NOW), {
    ok: true,
    spec: { kind: 'daily', at: { hour: 9, minute: 0 } }
  })

  for (let weekday = 0; weekday <= 6; weekday += 1) {
    const draft: ScheduleDraft = { ...defaultScheduleDraft('weekly'), weekday, time: '18:30' }
    const result = draftToSpec(draft, NOW)
    assert.deepEqual(result, { ok: true, spec: { kind: 'weekly', weekday, at: { hour: 18, minute: 30 } } })

    // main's own next-occurrence function is the authority on what the weekday number means.
    assert.equal(result.ok, true)
    if (!result.ok || result.spec === null) continue
    const mainNext = mainNextOccurrenceAfter(result.spec, NOW)
    assert.equal(mainNext, nextOccurrenceAfter(result.spec, NOW))
    // 2026-12-20 10:00 is a Sunday; the next Monday 18:30 is 2026-12-21 18:30.
    const day = new Date(mainNext as number).getDay()
    assert.equal(day, weekday, `weekday ${weekday} landed on getDay() ${day}`)
    assert.equal(new Date(mainNext as number).getHours(), 18)
    assert.equal(new Date(mainNext as number).getMinutes(), 30)
  }

  assert.deepEqual([...WEEKDAY_ORDER], [1, 2, 3, 4, 5, 6, 0], 'Monday-first display order, Sunday value 0 last')
  assert.deepEqual([...WEEKDAY_ORDER].sort(), [0, 1, 2, 3, 4, 5, 6], 'every weekday value appears once')

  const once = draftToSpec({ ...defaultScheduleDraft('once'), date: '2026-12-25', time: '09:30' }, NOW)
  assert.deepEqual(once, { ok: true, spec: { kind: 'once', at: new Date(2026, 11, 25, 9, 30, 0, 0).getTime() } })
  if (once.ok && once.spec !== null && once.spec.kind === 'once') {
    const local = new Date(once.spec.at)
    assert.equal(local.getHours(), 9, 'a UTC constant would fire at a different local hour')
    assert.equal(local.getMinutes(), 30)
  }

  assert.deepEqual(draftToSpec(defaultScheduleDraft('none'), NOW), { ok: true, spec: null })
})

test('once refuses empty or past values; daily and weekly never expire', () => {
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('once'), date: '' }, NOW), {
    ok: false,
    reason: 'date',
    field: 'date'
  })
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('once'), date: '2026-02-30' }, NOW), {
    ok: false,
    reason: 'date',
    field: 'date'
  })
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('daily'), time: '' }, NOW), {
    ok: false,
    reason: 'time',
    field: 'time'
  })
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('weekly'), time: '25:00' }, NOW), {
    ok: false,
    reason: 'time',
    field: 'time'
  })
  // NOW is 10:00: exactly now (<=) and one minute earlier are both refused.
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('once'), date: '2026-12-20', time: '10:00' }, NOW), {
    ok: false,
    reason: 'past',
    field: 'date'
  })
  assert.deepEqual(draftToSpec({ ...defaultScheduleDraft('once'), date: '2026-12-20', time: '09:59' }, NOW), {
    ok: false,
    reason: 'past',
    field: 'date'
  })
  assert.equal(draftToSpec({ ...defaultScheduleDraft('once'), date: '2026-12-20', time: '10:01' }, NOW).ok, true)

  assert.equal(draftToSpec(defaultScheduleDraft('daily'), NOW).ok, true)
  assert.equal(draftToSpec(defaultScheduleDraft('weekly'), NOW).ok, true)
})

test('the renderer nextOccurrenceAfter mirror agrees with main scheduler.ts for every picker spec', () => {
  const starts = [
    new Date(2026, 2, 5, 8, 0, 0, 0).getTime(),
    new Date(2026, 2, 8, 9, 0, 0, 0).getTime(),
    new Date(2026, 2, 31, 23, 30, 0, 0).getTime(),
    NOW
  ]
  const specs: ScheduleSpec[] = []
  for (const hour of [0, 9, 23]) {
    specs.push({ kind: 'daily', at: { hour, minute: 0 } })
    for (let weekday = 0; weekday <= 6; weekday += 1) {
      specs.push({ kind: 'weekly', weekday, at: { hour, minute: 15 } })
    }
  }
  specs.push({ kind: 'once', at: starts[0] - 1000 })
  specs.push({ kind: 'once', at: starts[0] + 60_000 })
  for (const spec of specs) {
    for (const after of starts) {
      assert.equal(
        nextOccurrenceAfter(spec, after),
        mainNextOccurrenceAfter(spec, after),
        `mirror disagreed for ${JSON.stringify(spec)} after ${after}`
      )
    }
  }
})

test('the controls follow the frequency and the live sentence follows the selection', () => {
  const daily = renderPicker(defaultScheduleDraft('daily'))
  assert.match(daily, /role="group"/)
  assert.match(tagOf(daily, /<select[^>]*schedule-picker-frequency[^>]*>/), /aria-label="频率"/)
  assert.match(daily, /type="time"[^>]*value="09:00"/)
  assert.ok(!daily.includes('schedule-picker-weekday'), 'daily must not show the weekday select')
  assert.ok(!daily.includes('type="date"'), 'daily must not show the date input')
  assert.match(
    tagOf(daily, /<p[^>]*schedule-picker-preview[^>]*>[^<]*<\/p>/),
    /aria-live="polite"/
  )
  assert.ok(daily.includes('每天 9:00 · 下次 明天 9:00'), `daily preview was: ${daily}`)

  const weekly = renderPicker({ ...defaultScheduleDraft('weekly'), weekday: 1 })
  const weekdaySelect = tagOf(weekly, /<select[^>]*schedule-picker-weekday[^>]*>[\s\S]*?<\/select>/)
  assert.match(weekdaySelect, /<option value="1" selected="">周一<\/option>/)
  assert.ok(weekdaySelect.indexOf('周一') < weekdaySelect.indexOf('周日'), 'Monday is listed before Sunday')
  assert.ok(weekdaySelect.includes('<option value="0">周日</option>'), 'Sunday keeps the value 0')
  assert.ok(weekly.includes('每周一 9:00 · 下次 明天 9:00'), `weekly preview was: ${weekly}`)
  assert.ok(!weekly.includes('type="date"'))

  const once = renderPicker({ ...defaultScheduleDraft('once'), date: '2026-12-25', time: '09:30' })
  assert.match(tagOf(once, /<input[^>]*type="date"[^>]*>/), /value="2026-12-25"/)
  assert.ok(!once.includes('schedule-picker-weekday'))
  const day = tFor('zh-CN')(`schedule.day${new Date(2026, 11, 25, 12, 0).getDay()}`)
  assert.ok(once.includes('仅 2026-12-25 9:30'), `once preview was: ${once}`)
  assert.ok(once.includes(`· 下次 ${day} 9:30`), `once next preview was: ${once}`)

  const none = renderPicker(defaultScheduleDraft('none'), { allowNone: true })
  assert.match(none, /<option value="none" selected="">不排期（只手动运行）<\/option>/)
  assert.ok(!none.includes('type="time"'), 'no schedule hides the time input')
  assert.ok(!none.includes('schedule-picker-preview'), 'no schedule has no live sentence')
  assert.ok(!none.includes('schedule-picker-error'), 'no schedule is valid, not an error')

  const english = renderPicker(defaultScheduleDraft('daily'), { language: 'en' })
  assert.ok(english.includes('every day at 9:00 · next tomorrow at 9:00'), `en preview was: ${english}`)
  assert.ok(english.includes('>Daily</option>'))
})

test('an invalid once time marks the control, announces the reason, and disables Add', () => {
  const emptyDate = renderAddRow({ ...defaultScheduleDraft('once'), date: '' })
  const dateTag = tagOf(emptyDate, /<input[^>]*type="date"[^>]*>/)
  assert.match(dateTag, /aria-invalid="true"/)
  assert.match(dateTag, /aria-describedby="scheduled-error"/)
  assert.match(emptyDate, /<p[^>]*id="scheduled-error"[^>]*role="alert"[^>]*>请选择日期<\/p>/)
  assert.ok(!emptyDate.includes('schedule-picker-preview'), 'an invalid draft has no live sentence')
  assert.match(tagOf(emptyDate, /<button[^>]*>添加<\/button>/), /disabled=""/)

  const past = renderAddRow({ ...defaultScheduleDraft('once'), date: '2026-12-20', time: '09:00' })
  const pastDateTag = tagOf(past, /<input[^>]*type="date"[^>]*>/)
  assert.match(pastDateTag, /aria-invalid="true"/)
  assert.match(pastDateTag, /aria-describedby="scheduled-error"/)
  assert.match(past, /role="alert"[^>]*>这个时间已经过去了，请选一个将来的时间<\/p>/)
  assert.match(tagOf(past, /<button[^>]*>添加<\/button>/), /disabled=""/)

  const noTime = renderAddRow({ ...defaultScheduleDraft('daily'), time: '' })
  const timeTag = tagOf(noTime, /<input[^>]*type="time"[^>]*>/)
  assert.match(timeTag, /aria-invalid="true"/)
  assert.match(timeTag, /aria-describedby="scheduled-error"/)
  assert.match(noTime, /role="alert"[^>]*>请选择时间<\/p>/)
  assert.match(tagOf(noTime, /<button[^>]*>添加<\/button>/), /disabled=""/)

  const valid = renderAddRow(defaultScheduleDraft('daily'))
  const add = tagOf(valid, /<button[^>]*>添加<\/button>/)
  assert.ok(!add.includes('disabled'), `a valid draft must keep Add enabled: ${add}`)
  assert.ok(!valid.includes('schedule-picker-error'))
})

test('repeatable tasks default to no schedule (null) and store weekly once chosen', () => {
  const k = repeatableTasksCopy('zh-CN')
  const noneHtml = renderRepeatableForm(defaultScheduleDraft('none'))
  assert.match(noneHtml, /<option value="none" selected="">不排期（只手动运行）<\/option>/)
  assert.ok(!noneHtml.includes('type="time"'), 'manual-only hides the time input')
  assert.ok(!noneHtml.includes('schedule-picker-preview'))
  assert.ok(noneHtml.includes(k.scheduleHint))
  assert.equal(k.scheduleHint, '不排期则只能手动运行。')
  assert.equal(repeatableTasksCopy('en').scheduleHint, 'Without a schedule it runs only by hand.')
  const noneSave = tagOf(noneHtml, /<button[^>]*>保存任务<\/button>/)
  assert.ok(!noneSave.includes('disabled'), 'manual-only is a valid choice')

  const noneResult = draftToSpec(defaultScheduleDraft('none'), NOW)
  assert.equal(noneResult.ok, true)
  if (noneResult.ok) assert.equal(noneResult.spec, null, 'manual-only stores schedule: null')

  const weeklyDraft: ScheduleDraft = { ...defaultScheduleDraft('weekly'), weekday: 1 }
  const weeklyHtml = renderRepeatableForm(weeklyDraft)
  assert.match(weeklyHtml, /schedule-picker-weekday/)
  assert.match(weeklyHtml, /type="time"[^>]*value="09:00"/)
  assert.ok(weeklyHtml.includes('每周一 9:00'))
  assert.ok(!tagOf(weeklyHtml, /<button[^>]*>保存任务<\/button>/).includes('disabled'))
  const weeklyResult = draftToSpec(weeklyDraft, NOW)
  assert.deepEqual(weeklyResult, { ok: true, spec: { kind: 'weekly', weekday: 1, at: { hour: 9, minute: 0 } } })

  const pastHtml = renderRepeatableForm({ ...defaultScheduleDraft('once'), date: '2026-12-20', time: '09:00' })
  assert.match(pastHtml, /role="alert"/)
  assert.match(pastHtml, /aria-invalid="true"/)
  assert.match(tagOf(pastHtml, /<button[^>]*>保存任务<\/button>/), /disabled=""/)
})

test('picker error and preview rules outrank the dialog paragraph rule', () => {
  const css = read('src/renderer/src/styles.css')
  // `.dialog p` is (0,1,1); a single class loses to it and the error reverts to muted ink (measured
  // in a real window on cut 15). The two-class forms keep the danger token and the 12px preview.
  assert.match(css, /\.schedule-picker \.schedule-picker-error \{[^}]*margin: 0;[^}]*color: var\(--danger-text\)/)
  assert.match(css, /\.schedule-picker \.schedule-picker-preview \{[^}]*margin: 0;[^}]*color: var\(--ink-muted\)/)
})

test('the picker copy has the same non-empty keys in both languages', () => {
  const zh = schedulePickerCopy('zh-CN')
  const en = schedulePickerCopy('en')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
    assert.ok(zh[key].trim().length > 0, `zh ${key} is empty`)
    assert.ok(en[key].trim().length > 0, `en ${key} is empty`)
  }
  assert.equal(zh.none, '不排期（只手动运行）')
  assert.notEqual(zh.errorPast, zh.errorDate)
})

test('both views use the picker and no renderer view calls parseScheduleText any more', () => {
  const scheduleView = read('src/renderer/src/schedule-view.tsx')
  const repeatableView = read('src/renderer/src/repeatable-tasks-view.tsx')
  assert.match(scheduleView, /<ScheduleAddRow/)
  assert.match(
    scheduleView,
    /window\.aster\.scheduled\.add\(\{ spec: check\.spec \}\)/,
    'the scheduled page must send the spec the picker validated'
  )
  assert.ok(!scheduleView.includes('parseScheduleText'), 'the scheduled page still calls the sentence parser')
  assert.match(repeatableView, /<SchedulePicker/)
  assert.match(
    repeatableView,
    /window\.aster\.repeatable\.save\(\{ name, prompt, schedule: check\.spec \}\)/,
    'the repeatable card must save the validated spec (null when none)'
  )
  assert.match(
    repeatableView,
    /useState<ScheduleDraft>\(\(\) => defaultScheduleDraft\('none'\)\)/,
    'repeatable tasks must default to no schedule'
  )
  assert.ok(!repeatableView.includes('parseScheduleText'), 'the repeatable card still calls the sentence parser')
  assert.match(read('src/renderer/src/schedule-text.ts'), /parseScheduleText 已无 UI 调用/)
})
