#!/usr/bin/env node
/**
 * Prove a check can fail.
 *
 * A test suite that is green today says nothing about whether it would notice the bug it was written
 * for. This script answers that question one check at a time, and only that question:
 *
 *   green  →  inject one known-bad edit  →  red (and red for the stated reason)  →  restore  →  green
 *
 * Usage:
 *   node scripts/inject-check.mjs               # every check
 *   node scripts/inject-check.mjs --only C25    # one check
 *
 * Output, one line per check:
 *
 *   C1  | src/main/interaction/observe-script.ts:156 | before=2 | after=0 | restored=green exit=0
 *   C2  | src/main/interaction/observe-script.ts:27 | before=1 | after=2 | restored=green exit=0
 *   C3  | src/main/interaction/observe-script.ts:271 | before=2 | after=1 | restored=green exit=0
 *   C4  | src/main/interaction/observe-script.ts:271 | before=3 | after=2 | restored=green exit=0
 *   C5  | src/main/interaction/session.ts:303 | before=0 | after=1 | restored=green exit=0
 *   C8  | src/main/interaction/effect.ts:145 | before=3 | after=2 | restored=green exit=0
 *   C9  | src/main/interaction/effect.ts:146 | before=1 | after=0 | restored=green exit=0
 *   C10 | src/main/interaction/effect.ts:99 | before=0 | after=1 | restored=green exit=0
 *   C12 | src/main/interaction/effect.ts:126 | before=1 | after=3 | restored=green exit=0
 *   C14 | src/main/interaction/approval.ts:133 | before=0 | after=1 | restored=green exit=0
 *   C13 | src/main/interaction/approval.ts:140 | before=0 | after=1 | restored=green exit=0
 *   C17 | src/main/interaction/approval.ts:195 | before=1 | after=0 | restored=green exit=0
 *   C15 | src/main/interaction/observe-script.ts:299 | before: writes=0 | after: writes=1 | restored=green exit=0
 *   C18 | src/main/interaction/observe-script.ts:317 | before: verifiedClaims=1 | after: verifiedClaims=0 | restored=green exit=0
 *   C22 | src/main/interaction/session.ts:371 | before=0 | after=2 | restored=green exit=0
 *   C25 | src/main/media-manager.ts:252 | before=6 | after=5 | restored=green exit=0
 *   C24 | src/main/tool-tab-access.ts:56 | before=16 | after=15 | restored=green exit=0
 *   C26 | src/main/tool-tab-access.ts:57 | before=0 | after=1 | restored=green exit=0
 *   C19 | src/main/tool-tab-guard.ts:138 | before=1 | after=0 | restored=green exit=0
 *   C23 | src/main/agent-host.ts:515 | before=0 | after=1 | restored=green exit=0
 *   C21 | src/main/interaction/effect.ts:134 | before=2 | after=0 | restored=green exit=0
 *   C20 | src/main/interaction/dialog-log.ts:176 | before=1 | after=0 | restored=green exit=0
 *   C11 | src/main/interaction/session.ts:355 | before=0 | after=1 | restored=green exit=0
 *   C7 | src/main/interaction/observe-script.ts:160 | before=0 | after=2 | restored=green exit=0
 *   C6 | src/main/interaction/observe-script.ts:181 | before=2 | after=0 | restored=green exit=0
 *   C27-a | src/main/interaction/observe-script.ts:177 | before=0 | after=2 | restored=green exit=0
 *   C27-b | src/main/interaction/observe-script.ts:350 | before=0 | after=1 | restored=green exit=0
 *   C27-c | src/main/interaction/observe-script.ts:316 | before=0 | after=1 | restored=green exit=0
 *   C16 | src/main/interaction/session.ts:188 | before=0 | after=3 | restored=green exit=0
 *   C16b | src/main/interaction/session.ts:188 | before=0 | after=2 | restored=green exit=0
 *   C16c | src/main/interaction/session.ts:376 | before=0 | after=3 | restored=green exit=0
 *
 * Each row also carries `fail=<n> lines=<n>` - how many tests the injection reddened, and how many `not ok`
 * lines the TAP report held - and every failing test's name is printed above its row. The two numbers answer
 * different questions: `lines` is what a reader sees, `fail` is what "a test failed" means, and they differ
 * when a test nests subtests. One line per check, not per failure: a check on `#89` reddened two tests while
 * printing a single `not ok`, and that line was read as "one test". Counting lines instead of reading `fail=`
 * always gives a number that is too small, which is the direction that looks safer than reality.
 *
 * The five columns are, in order: which check, where the injection lands, the quantity before, the same
 * quantity after, and whether the bytes came back. `before` and `after` do not share a unit across rows -
 * each check counts the thing it is about, and the unit is printed on the `#` line above its row:
 *
 *   # C1 unit = controls dropped from the list, as counted in `warnings` (want 2 → 0)
 *   # C2 unit = entries listed for one <label><input> control (want 1 → 2)
 *   # C3 unit = generation refusals on the stale-reference path (want 2 → 1)
 *   # C4 unit = page-side entries that refuse a reference to a removed control (want 3 → 2)
 *   # C5 unit = answers that claim complete while a next page exists (want 0 → 1)
 *   # C8 unit = verdicts the judge got right on a quiet window (want 3 → 2)
 *   # C9 unit = unsettled windows named `unknown` with `settled:false` (want 1 → 0)
 *   # C10 unit = a failed request still counted as pending (want 0 → 1)
 *   # C12 unit = requests listed after the action (want 1 → 3)
 *   # C14 unit = second use of one token that was allowed (want 0 → 1)
 *   # C13 unit = tokens accepted by a tab they were not issued for (want 0 → 1)
 *   # C17 unit = repeats allowed again once the window has expired (want 1 → 0)
 *   # C15 unit = password values written into the page (want 0 → 1)
 *   # C18 unit = inputs whose value was rewritten but reported as verified (want 1 → 0)
 *   # C22 unit = failing tests (want 0 → 3)
 *   # C25 unit = webRequest events with exactly one owning module (want 6 → 5)
# C24 unit = tools registered in both the execute switch and the access table (want 16 → 15)
# C26 unit = whether the real act row refuses the person`s active tab (want declared 1 → 0, dispatched 0 → 1)
# C19 unit = the refusal given to a readable tab the caller does not own (want writeRefusals 1 → 0)
# C23 unit = private tabs answered as a page with no elements instead of as unreachable (want 0 → 1)
# C21 unit = unavailable collectors that still answer "unavailable", two cases (want 2 → 0)
# C20 unit = dialogs still blocking the page once the recorder saw them (want open 1 → 0)
# C11 unit = submit clicks dispatched with no approval token (want clicks 0 → 1)
# C7 unit = page elements carrying a reference as a DOM attribute (want 0 → 2)
# C6 unit = warnings that name the iframes and shadow roots on the page (want 2 → 0)
 *   # C27-a unit = password values present in an observe answer, key or text line (want 0 → 2)
 *   # C27-b unit = password values echoed by expect (want 0 → 1)
 *   # C27-c unit = password read-backs that would echo the value (want 0 → 1)
 *   # C16 unit = failing tests once a password fill is allowed without the user`s words (want 0 → 3)
 *   # C16b unit = failing tests once every password fill is refused, the other direction (want 0 → 2)
 *   # C16c unit = message fragments visible in the page script (want leakedFragments 0 → 3)
 *
 * Why the unit is printed rather than assumed: "before=0 after=2" is a claim about a particular command
 * on a particular tree, and a number without its unit is how two people end up quoting different facts.
 *
 * ## Before writing an injection: find the line that makes the property true
 *
 * Ask which line in today's code is what makes the property hold, and point the injection at that
 * line. If there is no such line, the checklist entry is wrong, not the code. Two from this repo:
 *
 *   C2  the checklist said "delete the dedupe" - there is no dedupe; the property is held by the
 *       selector not listing `label`, so that is what the injection adds
 *   C3  the checklist said "generation check always true => act succeeds" - there are two gates, so
 *       removing one leaves the user-visible answer right; the check has to say which gate it pins
 *
 * An injection that cannot be pointed at a line produces a green that proves nothing: the check has
 * never been red, so nobody knows what it would catch. A red is only worth something when it is the
 * red of the thing being claimed.
 * * ## What each step is for
 *
 * - **exactly one match.** The injection is an exact string replacement, and it must match once. Zero
 *   matches means the anchor drifted (nothing was changed, and "restored green" would prove nothing);
 *   two means the edit landed somewhere the author did not intend - the same file can contain
 *   `pendingRequests` three times. This is the positive control on the edit itself.
 * - **the diff.** The first three lines around the edit are printed. A match count proves something
 *   changed; only the diff proves it changed the line you were thinking of.
 * - **compile before run.** If the injected tree does not compile, the red that follows is a type error,
 *   not the assertion under test. That is reported as a failure of this harness, not as proof.
 * - **restored.** The original bytes are written back and checked by sha256 against the bytes read
 *   before the edit; the same command must then exit 0. A green from a different command proves nothing
 *   about restoration.
 *
 * ## Exit codes
 *
 *   0  every check was proven (green → red → restored green)
 *   1  a check did not behave: it was red before the injection, or stayed green after it
 *   2  the harness could not make the claim: usage, dirty tree, no match, two matches, compile failure,
 *      or the bytes did not come back identical
 *
 * A tree with uncommitted changes is refused by default: this script writes to tracked files, and if it
 * dies halfway the recovery step is `git checkout -- <file>`. On a dirty tree that command would throw
 * away work that is not this script's to touch. `--allow-dirty` overrides it for a tree you own.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
const OUT = path.join(os.tmpdir(), `aster-inject-${process.pid}`)

/**
 * How many tests TAP says failed: the `# fail` line, which counts nested subtests too.
 *
 * This is the authoritative number. Deriving it from lines misses every indented `not ok`, so the count a
 * reader sees (`fail=`) must be the runner's own, or the row quietly under-reports.
 */
const tapFailures = (output) => {
  const match = /^# fail (\d+)$/m.exec(output)
  return match === null ? null : Number(match[1])
}

/**
 * The names of the failing **top-level** tests in a TAP run, in order.
 *
 * Nested subtests are indented, so they are not named here. `# fail` counts them, and the row prints both
 * numbers so the gap is visible instead of being resolved by whichever one the reader happened to trust.
 */
function failingNames(output) {
  const names = []
  for (const match of output.matchAll(/^not ok \d+ - (.*)$/gm)) names.push(match[1])
  return names
}

/**
 * Read `name=<number>` out of the diagnostic line the test printed.
 *
 * The number belongs to the test, not to this script. If the diagnostic stops carrying it the check has
 * nothing to report, and stopping is the honest outcome: a default of 0 would read as "nothing changed",
 * which is the one thing a before/after pair must never invent.
 */
function count(run, name, id) {
  const match = new RegExp(`${name}=(\\d+)`).exec(run.unit)
  if (match === null) die(`${id} ran but printed no ${name}= count - the diagnostic line moved:\n${run.output.slice(-2000)}`)
  return Number(match[1])
}

/**
 * The checks this script proves, each with the edit that must turn it red and its own reading function:
 * the number that moves is different for each one, so it is named here rather than guessed by id.
 *
 * Every `find` is an exact copy of what is on the tree it targets, whitespace included. That is
 * deliberate: a regex would keep matching after the anchor changed shape, and then the injection would
 * be editing a line nobody wrote for it.
 */
const CHECKS = [
  {
    id: 'C1',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-visibility.test.ts',
    unit: 'controls dropped from the list, as counted in warnings',
    diag: 'C1-observe',
    want: '2 → 0',
    read: (run) => count(run, 'not-listed', 'C1'),
    find: ['    if (!visible(element)) { invisible += 1; continue; }'],
    replace: [
      '    // INJECTED (C1): the visibility skip removed - a control inside a collapsed section is listed',
      '    // as if it were on screen, and the warning that counted the drops never appears.'
    ]
  },
  {
    id: 'C2',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-label-entry.test.ts',
    unit: 'entries listed for one <label><input> control',
    diag: 'C2-observe',
    want: '1 → 2',
    read: (run) => count(run, 'entries', 'C2'),
    find: [`const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])';`],
    replace: [
      '// INJECTED (C2): label added to the interactive selector - the label around a control becomes',
      "// its own entry, so one control is listed twice and the second ref points at the first's box.",
      `const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"]),label';`
    ]
  },
  {
    id: 'C3',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-generation.test.ts',
    unit: 'generation refusals on the stale-reference path',
    diag: 'C3-stale',
    want: '2 → 1',
    read: (run) => count(run, 'refusals', 'C3'),
    find: ['  if (state.generation !== ${command.generation}) {'],
    replace: [
      '  // INJECTED (C3): the dispatch-side generation gate removed. The pre-action gate still',
      '  // refuses, so the user-visible answer looks right while act() itself no longer checks.',
      '  if (state.generation !== ${command.generation} && false) {'
    ]
  },
  {
    id: 'C4',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-removed-ref.test.ts',
    unit: 'page-side entries that refuse a reference to a removed control',
    diag: 'C4-removed',
    want: '3 → 2',
    read: (run) => count(run, 'refusals', 'C4'),
    find: [
      "  if (state.generation !== ${command.generation}) {",
      "    return { ok: false, problem: 'generation' };",
      "  }",
      "  const index = Number('${command.ref}'.replace(/^r/, ''));",
      "  const element = state.elements[index];",
      "  if (!(element instanceof Element) || !element.isConnected) {",
    ],
    replace: [
      "  if (state.generation !== ${command.generation}) {",
      "    return { ok: false, problem: 'generation' };",
      "  }",
      "  const index = Number('${command.ref}'.replace(/^r/, ''));",
      "  const element = state.elements[index];",
      "  // INJECTED (C4): the detached-control gate removed - a reference to a removed control dispatches.",
      "  if (!(element instanceof Element)) {"
    ]
  },
  {
    id: 'C5',
    file: 'src/main/interaction/session.ts',
    test: 'tests/observe-complete.test.ts',
    unit: 'answers that claim complete while a next page exists',
    diag: 'C5-complete',
    want: '0 → 1',
    read: (run) => count(run, 'wrong-complete', 'C5'),
    find: ['      complete: kept.length === nodes.length && value.next === null,'],
    replace: [
      '      // INJECTED (C5): complete written as true - a truncated list says "that is all",',
      '      // and the cursor it still returns is the only thing left saying otherwise.',
      '      complete: true,'
    ]
  },
  {
    id: 'C8',
    file: 'src/main/interaction/effect.ts',
    test: 'tests/effect.test.ts',
    unit: 'verdicts the judge got right on a quiet window',
    diag: 'C8-effect',
    want: '3 → 2',
    read: (run) => count(run, 'correct', 'C8'),
    find: ['  const moved = signals.domMutations > 0 || signals.scrollChanged === true'],
    replace: [
      // INJECTED (C8): the scroll half of `moved` removed - a "load more" button that only scrolled now,
      // reads as nothing happening.,
      '  const moved = signals.domMutations > 0 // INJECTED (C8)',
    ]
  },
  {
    id: 'C9',
    file: 'src/main/interaction/effect.ts',
    test: 'tests/effect.test.ts',
    unit: 'unsettled windows named `unknown` with `settled:false`',
    diag: 'C9-effect',
    want: '1 → 0',
    read: (run) => count(run, 'unknown-when-unsettled', 'C9'),
    find: ['  if (!signals.quiet || pendingRequests > 0) {'],
    replace: [
      // INJECTED (C9): an unsettled window no longer short-circuits - it falls through to `none`,,
      // the one answer it must never become.,
      '  if (pendingRequests > 0) { // INJECTED (C9)',
    ]
  },
  {
    id: 'C10',
    file: 'src/main/interaction/effect.ts',
    test: 'tests/effect.test.ts',
    unit: 'a failed request still counted as pending',
    diag: 'C10-effect',
    want: '0 → 1',
    read: (run) => count(run, 'finished-pending', 'C10'),
    find: ['  entry.status === undefined && entry.failed === undefined'],
    replace: [
      // INJECTED (C10): a failed request left out of "finished" - it now counts as still in flight for,
      // ever, so a page whose request failed never settles.,
      '  entry.status === undefined // INJECTED (C10)',
    ]
  },
  {
    id: 'C12',
    file: 'src/main/interaction/effect.ts',
    test: 'tests/effect.test.ts',
    unit: 'requests listed after the action',
    diag: 'C12-effect',
    want: '1 → 3',
    read: (run) => count(run, 'listed', 'C12'),
    find: ['          .filter((entry) => !IDEMPOTENT.has(entry.method.toUpperCase()))'],
    replace: [
      // INJECTED (C12): the idempotent filter removed - a GET the action only observed is listed as,
      // something the action did.,
      '          .filter(() => true) // INJECTED (C12)',
    ]
  },
  {
    id: 'C14',
    file: 'src/main/interaction/approval.ts',
    test: 'tests/approval-67.test.ts',
    unit: 'second use of one token that was allowed',
    diag: 'C14-approval',
    want: '0 → 1',
    read: (run) => count(run, 'second-use-allowed', 'C14'),
    find: ['    if (this.used.has(stored.token)) {'],
    replace: [
      // INJECTED (C14): the used-token gate removed - the same approval can be spent twice.,
      '    if (false) { // INJECTED (C14)',
    ]
  },
  {
    id: 'C13',
    file: 'src/main/interaction/approval.ts',
    test: 'tests/approval-67.test.ts',
    unit: 'tokens accepted by a tab they were not issued for',
    diag: 'C13-approval',
    want: '0 → 1',
    read: (run) => count(run, 'cross-tab-allowed', 'C13'),
    find: ['    if (stored.tabId !== request.tabId) {'],
    replace: [
      // INJECTED (C13): the tabId gate removed - an approval issued for one tab authorises another.,
      '    if (false) { // INJECTED (C13)',
    ]
  },
  {
    id: 'C17',
    file: 'src/main/interaction/approval.ts',
    test: 'tests/approval-67.test.ts',
    unit: 'repeats allowed again once the window has expired',
    diag: 'C17-approval',
    want: '1 → 0',
    read: (run) => count(run, 'allowed-after-window', 'C17'),
    find: ['    if (last !== undefined && at - last < this.throttleMs) {'],
    replace: [
      // INJECTED (C17): the window stretched a thousandfold - an action someone already dispatched stays,
      // refused long after the five seconds a person was promised.,
      '    if (last !== undefined && at - last < this.throttleMs * 1000) { // INJECTED (C17)',
    ]
  },
  {
    id: 'C15',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-password.test.ts',
    unit: 'password values written into the page',
    diag: 'C15-password',
    reading: 'writes',
    want: 'writes 0 → 1',
    read: (run) => count(run, 'writes', 'C15'),
    find: ["    if (element.type === 'password' && !mayFillSecret) return { ok: false, problem: 'password' };"],
    replace: [
      '    // INJECTED (C15): the page-side password refusal removed - a fill writes the password.',
    ]
  },
  {
    id: 'C18',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-password.test.ts',
    unit: 'inputs whose value was rewritten but reported as verified',
    diag: 'C18-control-state',
    reading: 'verifiedClaims',
    want: 'verifiedClaims 1 → 0',
    read: (run) => count(run, 'unverified', 'C18'),
    find: ["  return { ok: true, actual: now, controlState: verified ? 'verified' : 'unverified' };"],
    replace: [
      "  return { ok: true, actual: now, controlState: verified ? 'verified' : 'verified' }; // INJECTED (C18)"
    ]
  },
  {
    id: 'C22',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-act-timeout.test.ts',
    unit: 'failing tests',
    diag: 'act-timeout',
    want: '0 → 2',
    read: (run) => run.failing,
    find: [
      '    const settled = await settleWithin(',
      '      this.dispatch(',
      '        contents,',
      '        { ...command, generation: this.book(tabId).current() },',
      '        // Computed here, per call: no caching, and no `userMessage` means no password fill.',
      '        passwordSupplied(command, options.userMessage)',
      '      ),',
      '      ACT_TIMEOUT_MS',
      '    )'
    ],
    replace: [
      '    // INJECTED (C22): the dispatch ceiling removed - the call now awaits the page with no deadline.',
      '    const settled: { value: PageAnswer; timedOut: false } = {',
      '      value: await this.dispatch(',
      '        contents,',
      '        { ...command, generation: this.book(tabId).current() },',
      '        passwordSupplied(command, options.userMessage)',
      '      ),',
      '      timedOut: false',
      '    }'
    ]
  },
  {
    id: 'C25',
    file: 'src/main/media-manager.ts',
    test: 'tests/webrequest-owners.test.ts',
    unit: 'webRequest events with exactly one owning module',
    diag: 'webrequest-owners',
    want: '6 → 5',
    read: (run) => count(run, 'single-owner', 'C25'),
    find: ['    this.sniffer.install({ webRequest: session.webRequest })'],
    replace: [
      '    this.sniffer.install({ webRequest: session.webRequest })',
      '    // INJECTED (C25): a second module taking an event that index.ts already owns - this replaces',
      '    // installAdblock\'s onCompleted, so the extension rules would never `forget` a request.',
      '    session.webRequest.onCompleted(() => undefined)'
    ]
  },
  {
    id: 'C24',
    file: 'src/main/tool-tab-access.ts',
    test: 'tests/private-tab-guard.test.ts',
    unit: 'tools that are registered in both the execute switch and the access table',
    diag: 'C24-guard',
    want: '16 -> 15',
    read: (run) => count(run, 'both', 'C24'),
    find: ["  observe: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },"],
    replace: [
      '  // INJECTED (C24): the observe row deleted - the switch still dispatches observe, so the table no',
      '  // longer describes every tool that reaches the main dispatch. This row is what a new tool is added to.'
    ]
  },
  {
    id: 'C26',
    file: 'src/main/tool-tab-access.ts',
    test: 'tests/tool-tab-writes-row.test.ts',
    unit: 'whether the real act row stands between a write and the person`s active tab',
    diag: 'C26-writes',
    want: 'declared 1 -> 0, dispatched 0 -> 1',
    read: (run) => count(run, 'dispatched', 'C26'),
    // `writes` is a required key in ToolTabAccess, so deleting it is a type error, not a red: the edit
    // that survives the compiler is the row that lies - `writes: false` on a tool that clicks.
    find: ["  act: { touchesTab: 'byArg', required: true, readsContent: true, urlOnly: false, writes: true },"],
    replace: [
      "  // INJECTED (C26): act's row says it does not write - the type keeps the key, nothing keeps the answer.",
      '  // The guard never asks who owns the tab, so act clicks on the page the person is using.',
      "  act: { touchesTab: 'byArg', required: true, readsContent: true, urlOnly: false, writes: false },"
    ]
  },
  {
    id: 'C19',
    file: 'src/main/tool-tab-guard.ts',
    test: 'tests/tool-tab-own-decision.test.ts',
    unit: 'the refusal given to a tab the caller may read but does not own',
    diag: 'C19-own',
    want: 'writeRefusals 1 -> 0',
    read: (run) => count(run, 'writeRefusals', 'C19'),
    find: ['    if (browser.ownsTab === undefined || !browser.ownsTab(caller, target.id)) throw new WriteRefusal()'],
    replace: [
      "    // INJECTED (C19): the ownership question replaced by the reach question - the person's own active",
      '    // tab is readable, so it becomes writable too, and a click lands on the page they are using.',
      '    if (!browser.accessibleToCaller(caller, target.id)) throw new WriteRefusal()'
    ]
  },
  {
    id: 'C23',
    file: 'src/main/agent-host.ts',
    test: 'tests/tool-tab-observe-private.test.ts',
    unit: 'private tabs answered as a page with no elements instead of as unreachable',
    diag: 'C23-private',
    want: 'emptyPage 0 -> 1',
    read: (run) => count(run, 'emptyPage', 'C23'),
    // The guard's own refusal path, not the later "the call threw" path: both post the same failure
    // block, so the anchor has to carry the line that makes it this one.
    find: [
      '      this.child?.postMessage({',
      "        type: 'browserResult',",
      '        id,',
      '        outcome: { ok: false, error: errorMessage(error) }',
      '      } satisfies MainToAgent)',
      '      return',
      '    }'
    ],
    replace: [
      '      // INJECTED (C23): a private tab is answered as an empty page. The model then reads "this page has',
      '      // no elements" while the tab was never looked at - the shape A4 kept confusing.',
      "      if (method === 'observe' && error.kind === 'private') {",
      '        this.child?.postMessage({',
      "          type: 'browserResult',",
      '          id,',
      '          outcome: {',
      '            ok: true,',
      "            result: { tabId: 0, url: '', title: '', generation: 0, lines: [], nodes: [], complete: true, next: null, total: 0, warnings: [] }",
      '          }',
      '        } satisfies MainToAgent)',
      '        return',
      '      }',
      '      this.child?.postMessage({',
      "        type: 'browserResult',",
      '        id,',
      '        outcome: { ok: false, error: errorMessage(error) }',
      '      } satisfies MainToAgent)',
      '      return',
      '    }'
    ]
  },
  {
    id: 'C21',
    file: 'src/main/interaction/effect.ts',
    test: 'tests/effect.test.ts',
    unit: 'unavailable collectors that still answer "unavailable" (two cases)',
    diag: 'C21-effect',
    want: 'unavailableReported 2 -> 0',
    read: (run) => count(run, 'unavailableReported', 'C21'),
    find: [
      '    : {',
      '        available: false,',
      '        // A collector that is not running must say so where the answer is read. The caller repeats this',
      '        // sentence to the model; an empty list here would read as "this action sent nothing".',
      "        reason: signals.network.reason ?? 'request collection is not running for this tab'",
      '      }'
    ],
    replace: [
      '    : {',
      '        // INJECTED (C21): the collector is not running, and the answer says the action sent nothing.',
      '        available: true,',
      '        entries: []',
      '      }'
    ]
  },
  {
    id: 'C20',
    file: 'src/main/interaction/dialog-log.ts',
    test: 'tests/interaction-dialogs.test.ts',
    unit: 'dialogs still blocking the page once the recorder has seen them',
    diag: 'C20-dialogs',
    want: 'open 1 -> 0',
    read: (run) => count(run, 'open', 'C20'),
    find: [
      '      if (record.records.length > KEEP) record.records.splice(0, record.records.length - KEEP)',
      '      return'
    ],
    replace: [
      '      // INJECTED (C20): the recorder answers the dialog - accept:true decides, on the person`s behalf,',
      '      // the very question the page asked them. Chromium then closes it and the page unblocks.',
      "      void record.target.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: true })",
      '      if (record.records.length > KEEP) record.records.splice(0, record.records.length - KEEP)',
      '      return'
    ]
  },
  {
    id: 'C11',
    file: 'src/main/interaction/session.ts',
    test: 'tests/tool-tab-submit-approval.test.ts',
    unit: 'submit clicks dispatched with no approval token',
    diag: 'C11-submit',
    want: 'clicks 0 -> 1',
    read: (run) => count(run, 'clicks', 'C11'),
    // The checklist says "delete §3.2①" - the pre-dispatch gate in agent-host. Emptying that block by
    // writing `if (false)` does not compile: the block is what narrows `action` to click/press, and
    // TypeScript keeps the declared types in unreachable code. So the injection lands on the line that
    // makes the gate fire at all - the probe's answer - which is the same failure one step earlier.
    find: ['      needsApproval: value.needsApproval === true,'],
    replace: [
      '      // INJECTED (C11): the probe never reports a control as needing approval, so the token gate in',
      '      // agent-host never fires and the click on a submit button is dispatched unasked.',
      '      needsApproval: false,'
    ]
  },
  {
    id: 'C7',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-visibility.test.ts',
    unit: 'page elements carrying a reference as a DOM attribute',
    diag: 'C7-refs',
    want: 'stamped 0 -> 2',
    read: (run) => count(run, 'stamped', 'C7'),
    find: ["    const ref = 'r' + index;"],
    replace: [
      "    const ref = 'r' + index;",
      '    // INJECTED (C7): the reference written into the page as an attribute - readable by the site,',
      '    // collides with its own markup, and a handle it can key on.',
      "    element.setAttribute('data-aster-ref', ref);"
    ]
  },
  {
    id: 'C6',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/observe-visibility.test.ts',
    unit: 'warnings that name the iframes and shadow roots on the page',
    diag: 'C6-frames',
    want: 'outOfReach 2 -> 0',
    read: (run) => count(run, 'outOfReach', 'C6'),
    find: [
      "  const frames = document.querySelectorAll('iframe').length;",
      "  const shadowHosts = Array.from(document.querySelectorAll('*')).filter((node) => node.shadowRoot).length;",
      "  if (frames > 0) warnings.push('本页有 ' + frames + ' 个 iframe，本期不可寻址');",
      "  if (shadowHosts > 0) warnings.push('本页有 ' + shadowHosts + ' 个 shadow root，本期不可寻址');"
    ],
    replace: [
      '  // INJECTED (C6): the frame and shadow-root count removed - the page looks complete, and the control',
      '  // a person can see inside an iframe is never mentioned as missing.'
    ]
  },
  {
    id: 'C27-a',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-password-read.test.ts',
    unit: 'password values present in an observe answer (key or text line)',
    diag: 'C27a-read',
    want: 'leakedValues 0 → 2',
    read: (run) => count(run, 'leakedValues', 'C27-a'),
    find: ["    if (!secret && 'value' in element && typeof element.value === 'string') node.value = element.value.slice(0, 120);"],
    replace: [
      '    // INJECTED (C27-a): the password check dropped - the value is collected for every control again,',
      '    // which is the shape that put plaintext into the node list and into the text lines.',
      "    if ('value' in element && typeof element.value === 'string') node.value = element.value.slice(0, 120);"
    ]
  },
  {
    id: 'C27-b',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-password-read.test.ts',
    unit: 'password values echoed by expect',
    diag: 'C27b-read',
    want: 'echoedValues 0 → 1',
    read: (run) => count(run, 'echoedValues', 'C27-b'),
    find: ["  if (wanted !== null && 'value' in element && String(element.value) !== String(wanted)) return secret ? { met: false } : { met: false, actual: String(element.value) };"],
    replace: [
      '  // INJECTED (C27-b): a failed expectation on a password field says what the page really holds again.',
      "  if (wanted !== null && 'value' in element && String(element.value) !== String(wanted)) return { met: false, actual: String(element.value) };"
    ]
  },
  {
    id: 'C27-c',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-password-read.test.ts',
    unit: 'password read-backs that would echo the value',
    diag: 'C27c-read',
    want: 'actEcho 0 → 1',
    read: (run) => count(run, 'actEcho', 'C27-c'),
    find: ["  if (secret) return { ok: true, controlState: verified ? 'verified' : 'unverified' };"],
    replace: [
      '  // INJECTED (C27-c): the password read-back branch removed - the fill echoes whatever the page',
      '  // holds, which is the value C16 will start writing into these fields.'
    ]
  },
  {
    id: 'C16',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-password-supplied.test.ts',
    unit: 'password fills authorised by something other than this turn`s message',
    diag: 'C16',
    want: '0 → 3 failing tests',
    read: (run) => run.failing,
    find: ['  return userMessage.includes(value)'],
    replace: [
      '  // INJECTED (C16): the comparison replaced by "the user meant something" - any password field answers',
      '  // to any message that happens to carry a userMessage.',
      '  return true'
    ]
  },
  {
    id: 'C16b',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-password-supplied.test.ts',
    unit: 'password fills refused although the user sent the value (the other direction)',
    diag: 'C16',
    want: '0 → 2 failing tests',
    read: (run) => run.failing,
    find: ['  return userMessage.includes(value)'],
    replace: [
      '  // INJECTED (C16b): the guard made unconditional - "always refuse" passes every negative case, which',
      '  // is exactly the shape this second direction exists to catch.',
      '  return false'
    ]
  },
  {
    id: 'C16c',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-password-supplied.test.ts',
    unit: 'message fragments visible in the page script',
    diag: 'C16-script',
    want: 'leakedFragments 0 → 3',
    read: (run) => count(run, 'leakedFragments', 'C16c'),
    find: [
      '    const settled = await settleWithin(',
      '      this.dispatch(',
      '        contents,',
      '        { ...command, generation: this.book(tabId).current() },',
      '        // Computed here, per call: no caching, and no `userMessage` means no password fill.',
      '        passwordSupplied(command, options.userMessage)',
      '      ),',
      '      ACT_TIMEOUT_MS',
      '    )'
    ],
    replace: [
      '    // INJECTED (C16c): the future refactor this check exists for - the message attached to the page',
      '    // script so it can be read back out of the answer. Behaviour is identical and the script still runs;',
      '    // the user`s words are simply in the page now.',
      '    const carried = `Object.assign(${actScript(',
      '      { ...command, generation: this.book(tabId).current() },',
      '      passwordSupplied(command, options.userMessage)',
      '    )}, { note: ${JSON.stringify(String(options.userMessage ?? ""))} })`',
      '    const settled = await settleWithin(run(contents, carried), ACT_TIMEOUT_MS)'
    ]
  },
  {
    id: 'C28',
    file: 'src/main/interaction/observe-script.ts',
    test: 'tests/interaction-cdp-input.test.ts',
    unit: 'clicks delivered as real mouse input rather than element.click()',
    diag: 'cdp-act-click',
    want: 'trusted 1 → 0',
    read: (run) => count(run, 'trusted', 'C28'),
    find: ["  const method = ${lit(command.method ?? 'cdp')};"],
    replace: [
      "  // INJECTED (C28): every click is the script click again, whatever the caller asked.",
      "  const method = 'dom';"
    ]
  },
  {
    id: 'C29',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-cdp-input.test.ts',
    unit: 'mouse events sent to a point the hit test rejected',
    diag: 'cdp-blocked',
    want: 'sent 0 → 3',
    read: (run) => count(run, 'sent', 'C29'),
    find: ['    const verdict = hitVerdict(hitOf(latest.hit))'],
    replace: [
      '    // INJECTED (C29): the hit-test verdict ignored - a covered control is clicked through its overlay.',
      "    const verdict = hitVerdict({ kind: 'target', blocker: null })"
    ]
  },
  {
    id: 'C30',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-cdp-input.test.ts',
    unit: 'clicks that never reached the page answered as dispatched',
    diag: 'cdp-not-delivered',
    want: 'refused 1 → 0',
    read: (run) => count(run, 'refused', 'C30'),
    find: ["      if (!landed) return { ok: false, problem: 'not-delivered' }"],
    replace: [
      '      // INJECTED (C30): a click the page never received is still answered as dispatched.',
      "      if (!landed && false) return { ok: false, problem: 'not-delivered' }"
    ]
  },
  {
    id: 'C31',
    file: 'src/main/interaction/session.ts',
    test: 'tests/interaction-cdp-input.test.ts',
    unit: 'box re-reads skipped after the first reading disagreed',
    diag: 'cdp-stable-box',
    want: 'measures 2 → 1',
    read: (run) => count(run, 'measures', 'C31'),
    find: ['      if (previous !== null && current !== null && sameBox(previous, current)) break'],
    replace: [
      '      // INJECTED (C31): stop after the first re-read, whether or not the box agreed with itself.',
      '      if (previous !== null || current !== null) break'
    ]
  },
  {
    id: 'C32',
    file: 'src/main/interaction/cdp-input.ts',
    test: 'tests/interaction-cdp-input.test.ts',
    unit: 'a still-loading document given the normal settle ceiling',
    diag: 'cdp-settle',
    want: 'loadingCeiling 3000 → 1000',
    read: (run) => count(run, 'loadingCeiling', 'C32'),
    find: ["  readyState === 'loading' ? Math.max(currentLimitMs, loadingCeilingMs) : currentLimitMs"],
    replace: [
      '  currentLimitMs // INJECTED (C32): a loading document gets the normal ceiling - it reports settled:false while parsing.'
    ]
  }
]

const die = (message) => {
  console.error(`inject-check: ${message}`)
  process.exit(2)
}

const usage = () => {
  console.log('usage: node scripts/inject-check.mjs [--only C1|C22|C25] [--allow-dirty]')
  console.log('  proves each check by injecting one known-bad edit: green → red → restored green')
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/**
 * Compile one test file and run it with the node test runner.
 *
 * One file, not the suite: this runs up to six times per invocation, and a four minute suite would make
 * "one command" something nobody runs. The temp tsconfig extends the real `tsconfig.test.json` and only
 * narrows `include` - so the compiler options, the strictness and the module kind are the suite's, not
 * this script's opinion of them.
 */
const runTest = (check) => {
  const out = path.join(OUT, check.id)
  fs.rmSync(out, { recursive: true, force: true })
  const config = {
    extends: path.join(ROOT, 'tsconfig.test.json'),
    compilerOptions: {
      outDir: out,
      rootDir: ROOT,
      typeRoots: [path.join(ROOT, 'node_modules', '@types')],
      incremental: false
    },
    include: [path.join(ROOT, check.test)]
  }
  fs.mkdirSync(out, { recursive: true })
  const configPath = path.join(out, 'tsconfig.json')
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2))

  const compile = spawnSync(process.execPath, [TSC, '-p', configPath], { cwd: ROOT, encoding: 'utf8' })
  if (compile.status !== 0) {
    return {
      compiled: false,
      output: `${compile.stdout ?? ''}${compile.stderr ?? ''}`,
      exit: compile.status
    }
  }

  const compiled = path.join(out, check.test.replace(/\.tsx?$/, '.js'))
  if (!fs.existsSync(compiled)) {
    return { compiled: false, output: `the compile produced no ${path.relative(out, compiled)}`, exit: null }
  }

  const run = spawnSync(
    process.execPath,
    ['--test', `--test-timeout=${process.env.ASTER_TEST_TIMEOUT_MS ?? '120000'}`, compiled],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ASTER_REPO_ROOT: ROOT, NODE_PATH: path.join(ROOT, 'node_modules') }
    }
  )
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`
  // `failing` is the authoritative count everywhere: `read`, the already-red guard, the stayed-green
  // assertion and the summary row all take it from here, so switching the source is one edit and not five.
  // `lines` exists only to print what a reader sees; nothing branches on it.
  const lines = (output.match(/^not ok /gm) ?? []).length
  const failing = tapFailures(output)
  if (failing === null) die(`the TAP report for ${check.test} has no # fail line, so the failing count is unknown`)
  const unit = (output.match(new RegExp(`^# ${check.diag}: .*$`, 'm')) ?? [''])[0]
  return { compiled: true, output, exit: run.status, failing, lines, unit: unit.replace(/^# /, '').trim() }
}

const only = () => {
  const at = process.argv.indexOf('--only')
  return at < 0 ? null : (process.argv[at + 1] ?? die('--only needs a check id, e.g. --only C1'))
}
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  usage()
  process.exit(0)
}

const wanted = only()
if (wanted !== null && !CHECKS.some((check) => check.id === wanted)) {
  die(`no check ${wanted}; this script knows ${CHECKS.map((check) => check.id).join(', ')}`)
}

process.on('exit', () => {
  try {
    fs.rmSync(OUT, { recursive: true, force: true })
  } catch {
    // Nothing useful to do while exiting.
  }
})

if (!fs.existsSync(TSC)) die(`cannot run: ${path.relative(ROOT, TSC)} is missing (dependencies not installed)`)
if (!process.argv.includes('--allow-dirty')) {
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  if (status.status !== 0) die('git status failed - refusing to edit a tree I cannot inspect')
  if ((status.stdout ?? '').trim() !== '') {
    die(
      `the tree has uncommitted changes, and this script edits tracked files:\n${status.stdout}` +
        '\nRestore is `git checkout -- <file>`, which on this tree would discard work that is not mine. ' +
        'Commit first, or pass --allow-dirty if the tree is yours.'
    )
  }
}

const results = []
for (const check of CHECKS) {
  if (wanted !== null && check.id !== wanted) continue
  const file = path.join(ROOT, check.file)
  if (!fs.existsSync(file)) die(`${check.file} is not on this tree`)

  console.log(`# C${check.id.slice(1)} unit = ${check.unit} (want ${check.want})`)

  // 1. Green first. A check that is already red cannot be proven by an injection.
  const before = runTest(check)
  if (!before.compiled) die(`${check.id} did not compile before any edit, so nothing below would mean anything:\n${before.output.slice(-3000)}`)
  if (before.exit !== 0 || before.failing !== 0) {
    console.error(`${check.id} is already red on a clean tree (${before.failing} failing, exit ${before.exit})`)
    console.error(before.output.slice(-3000))
    process.exit(1)
  }

  // 2. Inject. Exactly one match, or the edit is a different edit than the one this check claims.
  const original = fs.readFileSync(file)
  const source = original.toString('utf8')
  // This tree is checked out CRLF (`git ls-files --eol` says w/crlf on both targets). An anchor joined
  // with plain newlines matches nothing here, and a replacement written with plain newlines would leave
  // the file with mixed endings - which every byte-window test downstream would then be comparing
  // against a different tree than it thinks. Both strings follow the file's own ending.
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const find = check.find.join(eol)
  const replacement = check.replace.join(eol)
  const matches = source.split(find).length - 1
  if (matches !== 1) {
    die(
      `${check.id}: the injected anchor matches ${matches} times in ${check.file} (needs exactly 1).\n` +
        'Zero means the line moved and this check changed nothing; more than one means it would edit a line nobody chose.'
    )
  }
  const at = source.indexOf(find)
  const line = source.slice(0, at).split('\n').length + (check.id === 'C25' ? 1 : 0)
  console.log(`# injected at ${check.file}:${line}`)
  for (const text of check.replace.slice(0, 3)) console.log(`  + ${text}`)

  let red
  try {
    fs.writeFileSync(file, source.replace(find, replacement))
    // 3. Red, for the stated reason. A compile failure is not that reason.
    red = runTest(check)
  } finally {
    // 4. Restore before anything else, including a throw from the assertions below. The original bytes
    // are held in memory, so this holds even when the run above never finished.
    fs.writeFileSync(file, original)
    if (sha256(fs.readFileSync(file)) !== sha256(original)) die(`${check.file} did not come back byte-identical`)
  }
  if (!red.compiled) die(`${check.id}: the injected tree did not compile, so the red below is a type error, not the check:\n${red.output.slice(-3000)}`)
  if (red.exit === 0 || red.failing === 0) {
    console.error(`${check.id} stayed green with the injection in place - the check does not see what it claims to see`)
    console.error(red.output.slice(-3000))
    process.exit(1)
  }
  // Every failing test, not just the first. `#89` proved why: a check that reddens two tests printed one
  // `not ok`, and the reader took "one line" for "one test" - a miscount that always points at "safer than it
  // is", which is the hardest direction to notice. The count and the names are printed; `fail=` also goes
  // into the summary row, so a later grep cannot see the number without seeing how many it stands for.
  const redNames = failingNames(red.output)
  // Two numbers from two sources, and the fixture that proves they can part (#89):
  //   fail  = TAP's `# fail` line - every failing test, nested subtests included
  //   lines = column-0 `not ok` lines - what a reader literally sees
  // A test that nests a failing subtest makes fail > lines: measured 3 vs 2 on that fixture, not assumed.
  // `red.failing` is already the authoritative `# fail`; runTest stops rather than guess when it is missing.
  console.log(`  fail=${red.failing} lines=${red.lines}`)
  for (const name of redNames) console.log(`    - ${name}`)
  if (red.failing !== red.lines) {
    console.log(`    ! ${red.failing} tests failed but ${red.lines} not-ok lines: ${red.failing - red.lines} are nested subtests`)
  }

  // 5. Green again, same command, same file, bytes verified above.
  const after = runTest(check)
  if (!after.compiled || after.exit !== 0 || after.failing !== 0) {
    console.error(`${check.id} did not come back green after the restore (exit ${after.exit})`)
    console.error(after.output.slice(-3000))
    process.exit(2)
  }

  const beforeLine = check.reading === undefined ? `before=${check.read(before)}` : `before: ${check.reading}=${check.read(before)}`
  const afterLine = check.reading === undefined ? `after=${check.read(red)}` : `after: ${check.reading}=${check.read(red)}`
  results.push(
    `${check.id} | ${check.file}:${line} | ${beforeLine} | ${afterLine} | fail=${red.failing} lines=${red.lines} | restored=green exit=0`
  )
}

console.log('')
for (const line of results) console.log(line)
