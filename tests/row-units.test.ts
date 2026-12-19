import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind regression
 * Landed on a clean tree; its reds so far came from planted faults only.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 *
 * Controls that share one visual unit must share one height.
 *
 * On 2026-11-16 this file's subject was argued for two hours and settled on a narrow reading: a row of
 * controls is one unit, and inside a unit the heights must agree. `.rename-form` is the only place in
 * the app where an input and its buttons stand in one row, and all three are 30px - the row is right.
 * The same three values are also three separate declarations, so nothing would tell anyone if one of
 * them moved.
 *
 * Why the units are written out by hand instead of inferred from selector prefixes: CSS cannot tell
 * `.nav-button` (the control), `.nav-button svg` (its child) and `.permission-actions .ghost` (the
 * control inside a container) apart - all three start with a class followed by something. Grouping by
 * prefix puts `.nav-button` at the child's 17px and drops its own 34px, which is a silent pass, not a
 * detection. So the units are a table a person maintains, and the table is guarded in two directions:
 * a control with no unit is red, and the uncovered declarations are counted and printed.
 *
 * That count is the whole point. Without it this gate would be true and useless: 5 units checked,
 * nothing said about the other forty height declarations in the file. A gate that reports its own
 * coverage can be trusted to be narrow; one that does not will be mistaken for complete.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

/**
 * One visual unit: a container, and the controls that stand in it side by side.
 * Adding a row here is the only way to have it checked - and CONTROLS below makes an unadded row loud.
 */
const ROW_UNITS: Record<string, string[]> = {
  '.chat-actions': ['.ghost', '.danger'],
  '.rename-form': ['input', '.primary', '.ghost'],
  '.permission-actions': ['.ghost', '.primary', '.danger-solid'],
  '.field': ['input', 'select'],
  '.grant-section': ['.ghost'],
  // Settings' left column: the search field, the pane rows and the narrow-layout select are one
  // stack, so one height; the select stands in for the list at a narrow width and must not jump.
  '.settings-nav': ['.settings-search', '.settings-nav-item', '.settings-nav-select'],
  // A settings row's control is 32px, not the 37px dialog default: the row is a label and a control
  // on one line, and the taller default would make every description sit beside a stretched field.
  '.settings-pane': ['.field > input', '.field > select', '.field-control'],
};

/**
 * Every class this app treats as a control. Each one must appear either in a unit above, or in
 * STANDALONE with a reason - a control that is in neither is a height nobody is watching.
 */
const STANDALONE: Record<string, string> = {
  '.nav-button': 'top-level: stands in the topbar next to the address bar, and the two are deliberately different roles (icon button vs text input)',
  '.chrome': 'same rule as .nav-button - it shares that declaration block',
  '.agent-toggle': 'top-level: sits in .top-actions, alone in its row with no sibling control',
  '.new-tab': 'top-level: alone in the sidebar footer row',
  '.icon-button': 'top-level: one per agent panel header, no sibling control',
  '.window-button': 'top-level: window controls, height comes from --top-height so the strip fills edge to edge',
};

const CONTROLS = [
  '.ghost',
  '.primary',
  '.danger',
  '.danger-solid',
  '.nav-button',
  '.chrome',
  '.agent-toggle',
  '.new-tab',
  '.icon-button',
  '.window-button',
];

type Rule = { selectors: string[]; height: string | null };

const parseRules = (css: string): Rule[] => {
  const rules: Rule[] = [];
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = block[1]
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    const height = /(?:^|[;\s])height\s*:\s*([^;}]+)/.exec(block[2]);
    rules.push({ selectors, height: height === null ? null : height[1].trim() });
  }
  return rules;
};

/**
 * The height a selector ends up with. Later declarations win in CSS, so the last match is the answer -
 * returning the first one is the same mistake as reading the first of two `background` declarations in
 * a rule, which already cost this project a wrong conclusion once.
 */
const heightOf = (rules: Rule[], selector: string): string | null => {
  let height: string | null = null;
  for (const rule of rules) {
    if (!rule.selectors.includes(selector)) continue;
    if (rule.height !== null) height = rule.height;
  }
  return height;
};

const rules = (): Rule[] => parseRules(read(STYLES));

/**
 * The inline pages carry controls too. They are not the same surface as the stylesheet - each block is a
 * whole document - so they get their own units rather than being folded into the table above. Block 1
 * is the unknown-address page and its two links (34px); block 2 is the history page's search field and
 * its two actions (36px). The numbers differ between pages because the two documents differ; inside
 * one row they may not.
 *
 * A block is identified by its position rather than by a name, because inline pages have no stable name
 * to point at. That makes the position an implicit key: a new <style> block inserted above would shift
 * every `block` below it onto the wrong css. It cannot slide silently, though - the members would no
 * longer be found in the block they are supposed to be in, and any height in the block that took their
 * place is counted as unjudged - so the two inline assertions fail together. Do not "simplify" this into
 * taking blocks in order without those two assertions behind it.
 */
const INLINE_UNITS: { block: number; members: string[] }[] = [
  // Block 1 is the unknown-address page: two links stand in one row and share one height.
  { block: 1, members: ['.actions a'] },
  { block: 2, members: ['form.search', '.danger', '.quiet'] },
];

/** Inline height rules outside those units. One today: the history row's 16px site icon. */
const INLINE_UNJUDGED_RULES = 1;

/**
 * The height rules this gate does not judge (one per rule, not per selector). Recorded as a count, not as a list: the list is
 * printed on failure so a person can see it, but the assertion is that the size of the unjudged set
 * does not change quietly. A new height anywhere in the file makes this number move.
 */
// 30 since .space-chip and .space-add arrived: both are 24px controls in the sidebar's space bar,
// and neither is part of a row unit table yet. When the space bar gets a unit of its own, this number
// goes back down and the unit takes over.
// 31 before the tab pin/group surface. 39 now: `.pinned-dot` (5), `.group-dot` (8), `.group-swatch` (20),
// `.group-new` (22), `.group-editor-input` / `.group-editor-save` / `.group-editor-cancel` (28), and
// `.pinned-tile` (32). None shares a row with another sized control: the tile is a square icon block, the
// dots are marks inside other controls, and each panel field is alone on its line - so there is no row
// whose members could disagree and nothing for ROW_UNITS to hold together.
// 44 now: `.toolbar-glyph` (16), the bookmark bar's title input (24), `.toolbar-icon` (16), and the
// schedule switch with its knob (20 / 14) are sized controls outside any row unit; each is alone in
// its row.
// 46 since the extension toolbar: `.extension-action` (30) is alone in its row, and its badge (12)
// is positioned inside it - neither shares a baseline with another sized control.
// 50 since real site icons: `.tab-icon` / `.tab-favicon` (14) and `.pinned-icon` / `.pinned-favicon` (18)
// are marks drawn over a tab's owner dot, not controls; each is alone inside the row it already had.
// 51 since Settings' two-column surface: `.settings-dialog` (min(86vh, 880px)) is the container, not a
// control in a row - the pane it holds scrolls inside that height, which is the point of the number.
// 52 since the agent header's two icon buttons were put on the 36px grid: `.agent-head .icon-button`
// is a narrower declaration than the standalone `.icon-button` (30px) and is judged alone, not as a
// row - there is no sibling whose height it must match.
// 53 since `.effort-chip` became a 24px inline box: it is a status mark inside a text line, not a
// control beside another, so there is no row for the table to hold together.
// 73 since the chrome/composer pass: the composer's chips (`.tool-button`, `.skill-select`,
// `.attachment.chip`, `.context-chip`, `.recorder-input`, `.model-pill`) are 24px, the send row's
// `.send`/`.stop` pair is 28px, the footer's `.foot-icon`/`.foot-model` are 28px, and the icon
// rules (`.context-icon`, `.sidebar-pin-add svg`, `.tool-icon svg`, `.send svg`) plus `.foot-badge`
// are marks inside those controls. They do not form row units because each height is declared once
// on a shared class that every member of the row already uses - a unit would pin the same number a
// second time. `.sidebar-toolbar .icon-button` is the narrower 28px declaration for the toolbar row,
// and the four pin-chip rules (`.sidebar-pin`, its two children at height:100%, `.sidebar-pin-add`)
// are one 24px row declared on the chip classes themselves.
// 75 since the settings checkbox fix: a checkbox is a 16px control of its own, not a 36px text field
// or a member of a labelled row unit; `.field input[type='checkbox']` and its `.settings-pane`
// refinement are two height declarations for that one control.
// 77 since the settings pane cross-dissolve: the two `::view-transition-(old|new)(settings-panes)`
// snapshot pseudos carry `height: 100%` / `height: auto` so the outgoing snapshot covers the box
// while the incoming one lays out - both are transition plumbing, not row units.
// 78 since the composer's record chip: `.recorder .tool-button` is 22px so that 22 + the chip's 2px of
// border is the same 24px as its siblings. It is a segment inside one chip, not a control with a
// sibling in its own row, so there is no row unit to hold it to.
// 79 since the skills page: `.skills-page` fills the page rectangle (`height: 100%`) because it is the
// tab's whole surface, not a control in a row - the native view it stands in for had that same box. Its
// card icons are 28px squares by `aspect-ratio`, so they add no height declaration of their own.
// 80 since the crash page: `.crash-page` fills the same page rectangle (`height: 100%`) while it stands
// in for a crashed native view; its button belongs to the ordinary control row table.
// 82 since #238: the proxy/site auth prompt's input and action buttons are 36px controls inside a modal
// prompt, not members of the settings or composer row units.
const UNJUDGED_HEIGHT_RULES = 82;

const judgedSelectors = (): Set<string> => {
  const judged = new Set<string>();
  for (const [unit, members] of Object.entries(ROW_UNITS)) {
    for (const member of members) judged.add(unit + ' ' + member);
  }
  return judged;
};

/**
 * One entry per CSS rule, not per selector: `.a, .b { height: 10px }` is one declaration that happens
 * to name two selectors, and counting it twice would make the anchor below drift for a reason nobody
 * could find later. The whole selector list is printed so the entry still says which elements it covers.
 */
const unjudged = (all: Rule[]): string[] => {
  const judged = judgedSelectors();
  const out: string[] = [];
  for (const rule of all) {
    if (rule.height === null) continue;
    if (rule.selectors.every((selector) => judged.has(selector))) continue;
    out.push(rule.selectors.join(', ') + ' { height: ' + rule.height + ' }');
  }
  return out;
};

test('controls in one row share one height', () => {
  const all = rules();
  const failures: string[] = [];

  for (const [unit, members] of Object.entries(ROW_UNITS)) {
    const measured = members.map((member) => {
      const selector = unit + ' ' + member;
      return { selector, height: heightOf(all, selector) };
    });

    const missing = measured.filter((m) => m.height === null).map((m) => m.selector);
    assert.deepEqual(missing, [], `row unit ${unit} names members with no height rule of their own: ${missing.join(', ')}`);

    const distinct = [...new Set(measured.map((m) => m.height))];
    if (distinct.length > 1) {
      failures.push(unit + ': ' + measured.map((m) => m.selector + '=' + m.height).join(' · '));
    }
  }

  assert.deepEqual(failures, [], `controls standing in one row disagree on height:\n  ${failures.join('\n  ')}`);
});

test('every control belongs to a row unit, so a new one cannot arrive unchecked', () => {
  const seen = new Set<string>();
  for (const members of Object.values(ROW_UNITS)) for (const member of members) seen.add(member);

  const orphans = CONTROLS.filter((control) => !seen.has(control) && !(control in STANDALONE));
  assert.deepEqual(
    orphans,
    [],
    `these controls are in CONTROLS but in no row unit and not recorded as standalone: ${orphans.join(', ')}`,
  );

  // A recorded standalone control that has since joined a unit is a stale record, not coverage.
  const stale = Object.keys(STANDALONE).filter((control) => seen.has(control));
  assert.deepEqual(stale, [], `STANDALONE names controls that are now in a row unit: ${stale.join(', ')}`);
});

/**
 * A rule that mixes judged and unjudged selectors is the one way this table can lose an element
 * silently: `.rename-form input, .new-row input { height: 30px }` looks like a sensible way to write
 * "both are 30", and it would hide `.new-row input` from both the units and the count. So a mixed rule
 * is its own failure, not a rounding detail.
 */
const mixedSelectors = (all: Rule[]): string[] => {
  const judged = judgedSelectors();
  const out: string[] = [];
  for (const rule of all) {
    if (rule.height === null) continue;
    const yes = rule.selectors.filter((selector) => judged.has(selector));
    const no = rule.selectors.filter((selector) => !judged.has(selector));
    if (yes.length > 0 && no.length > 0) out.push(rule.selectors.join(', ') + ' { height: ' + rule.height + ' }');
  }
  return out;
};

test('no rule mixes judged and unjudged selectors', () => {
  const mixed = mixedSelectors(rules());
  assert.deepEqual(
    mixed,
    [],
    'a rule names both a control this table judges and one it does not, so the second one is invisible:\n  ' + mixed.join('\n  '),
  );
});

test('the gate reports how much of the file it does not judge', () => {
  const rest = unjudged(rules());

  assert.equal(
    rest.length,
    UNJUDGED_HEIGHT_RULES,
    `height rules outside every row unit went from ${UNJUDGED_HEIGHT_RULES} to ${rest.length}.\n` +
      `Either the row table needs a new unit, or the recorded count changes on purpose.\nUnjudged:\n  ${rest.join('\n  ')}`,
  );
});

// #116: the history page moved to protocol/pages/history.ts; #151 cut 4 moved the unknown-address
// page to internal-pages.ts. The order is the unit table's key: block 1 is unknown, block 2 is history.
const INLINE_PAGE_FILES = ['src/main/internal-pages.ts', 'src/main/protocol/pages/history.ts'];
const inlineBlocks = (): string[] =>
  INLINE_PAGE_FILES.flatMap((rel) => [...read(rel).matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]));

test('controls in one inline page share one height', () => {
  const blocks = inlineBlocks();
  assert.ok(blocks.length >= 2, `expected at least 2 inline <style> blocks across ${INLINE_PAGE_FILES.join(', ')}, found ${blocks.length}`);

  const failures: string[] = [];
  for (const unit of INLINE_UNITS) {
    const css = blocks[unit.block - 1];
    assert.ok(css !== undefined, `${INLINE_PAGE_FILES.join(', ')} has no inline <style> block ${unit.block}`);

    const parsed = parseRules(css);
    const measured = unit.members.map((member) => ({ member, height: heightOf(parsed, member) }));

    const missing = measured.filter((m) => m.height === null).map((m) => m.member);
    assert.deepEqual(missing, [], `block ${unit.block} names members with no height rule: ${missing.join(', ')}`);

    const distinct = [...new Set(measured.map((m) => m.height))];
    if (distinct.length > 1) {
      failures.push(`block ${unit.block}: ` + measured.map((m) => m.member + '=' + m.height).join(' · '));
    }
  }

  assert.deepEqual(failures, [], `controls in one inline page disagree on height:\n  ${failures.join('\n  ')}`);
});

test('every inline height rule is inside a unit', () => {
  const blocks = inlineBlocks();
  const uncovered: string[] = [];

  blocks.forEach((css, index) => {
    const unit = INLINE_UNITS.find((u) => u.block === index + 1);
    const members = new Set(unit === undefined ? [] : unit.members);
    for (const rule of parseRules(css)) {
      if (rule.height === null) continue;
      const covered = rule.selectors.every((selector) => members.has(selector));
      if (!covered) uncovered.push('block ' + (index + 1) + ': ' + rule.selectors.join(', ') + ' { height: ' + rule.height + ' }');
    }
  });

  assert.equal(
    uncovered.length,
    INLINE_UNJUDGED_RULES,
    `inline height rules outside every unit went from ${INLINE_UNJUDGED_RULES} to ${uncovered.length}:\n  ${uncovered.join('\n  ')}`,
  );
});
