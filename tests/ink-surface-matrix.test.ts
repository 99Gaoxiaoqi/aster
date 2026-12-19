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
 * Every text tier against every surface it can be painted on.
 *
 * On 2026-11-16 five contrast failures were fixed in one pass: 1.81, 4.33, 4.67, 4.48, 4.25. Every
 * one of them sat just under 4.5, and every one appeared the same way - the words did not change,
 * the ground under them did (`--surface-secondary` was swapped for a paler colour; `--backboard-foot`
 * turned out to have been blue all along). A checker that watches text colours cannot see that. A
 * checker that watches a *table of pairs* can, because the table is recomputed from the stylesheet
 * every run.
 *
 * What this gate is: three ink tiers x five surfaces, every cell measured, and any cell below AA
 * either failing the run or naming a reviewed reason why nothing can reach it.
 *
 * What this gate is NOT: proof that no other surface exists. The table can be missing a row - but a
 * missing row is countable, so the count is asserted too. And a reason recorded in UNREACHABLE is a
 * claim a person made, not something this file can verify; when it stops being true, the gate stays
 * green. That is the honest boundary.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';
const MAIN = 'src/main/index.ts';

/** The <style> blocks inside a TypeScript source file: whole pages, not rules in a stylesheet. */
const inlineStyleBlocks = (source: string): { css: string }[] =>
  [...source.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => ({ css: m[1] }));

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

/** Ink tiers, by token name. Values are read from the stylesheet, never copied here. */
const INK = {
  ink: '--ink',
  muted: '--ink-muted',
  faint: '--ink-faint',
} as const;

/** Surfaces text is actually painted on, by token name. */
const SURFACE = {
  window: '--surface',
  panel: '--surface-secondary',
  plate: '--plate',
  dangerCard: '--danger-surface',
  foot: '--backboard-foot',
  backboard: '--backboard',
  side: '--backboard-side',
} as const;

/**
 * Cells allowed to fail, each with the reason nothing can reach it. A reason is a reviewed claim:
 * `faint@foot` was checked by two people (the footer renders only .foot-row and a debug TabRow,
 * built from --ink and --ink-muted). If somebody puts a `.hint` in the footer tomorrow, this file
 * stays green - the claim is what goes stale, not the arithmetic.
 */
const UNREACHABLE: Record<string, string> = {
  'faint@foot': 'the sidebar footer renders only .foot-model and .foot-icon (--ink-muted) plus a debug TabRow (--ink); no faint text there',
  'faint@backboard': 'body paints --backboard and .shell (styles.css:117) paints --backboard-side over all of it; nothing renders on the body colour itself',
};

/**
 * A rule that sets the same property twice is dead code: the second value wins and the first is never
 * seen. `check-tokens` cannot see it (it judges values, not repetition). Recorded rather than hidden,
 * because removing them is the file owner's call - but a new one must be added here deliberately.
 */
// Empty on purpose: the one recorded duplicate (`.topbar`'s dead --backboard-top) was removed with
// the topbar rewrite, and the table is kept so the next one is recorded rather than explained away.
const KNOWN_DUPLICATE_PROPERTIES: Record<string, { count: number; why: string }> = {};

/** Three tiers x seven surfaces. Adding either kind of key must change this number on purpose. */
const EXPECTED_CELLS = 21;

const AA_NORMAL = 4.5;
/** AA relaxes to 3:1 for large text: 24px, or 18.66px when bold. */
const AA_LARGE = 3;
const thresholdFor = (size: number | null, weight: number | null): number =>
  size !== null && (size >= 24 || (size >= 18.66 && weight !== null && weight >= 700)) ? AA_LARGE : AA_NORMAL;

/**
 * One declaration per token, value read to the semicolon and stripped of any trailing comment.
 * Walter writes the reason for a colour on the same line, so a regex that stops at the line end would
 * swallow `/* ... : ... *\/` into the value; one that stops at `;` does not.
 */
/**
 * Comments are removed before parsing, and that is not tidiness: a comment that mentions a token and a
 * ratio - `/* text on --danger-soft: 6.11:1 *\/` - otherwise matches as a second declaration of that
 * token, so the token "has two values" and every rule using it silently drops out of the check. One
 * comment in the palette turned 36 judging rules into "translucent" without any colour changing.
 */
/**
 * The value a token has **in effect by default**.
 *
 * Read from the plain `:root` block only, not from the whole file. The file-wide version was wrong in a
 * way that only shows up later: the day a `:root[data-theme='dark']` block redefines these tokens, every
 * one of them would read as "declared twice" and this file would fail while the stylesheet was correct.
 * A conditioned block is a different context, not a second value for the same context.
 *
 * A token that exists only under a condition is returned anyway, so the caller's "declared N times"
 * assertion still fires with the value it found rather than an empty list - the failure then names the
 * real cause instead of looking like a missing token.
 */
const declaredValues = (css: string, name: string): string[] => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const pattern = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+);', 'g');
  const unconditional: string[] = [];
  const conditioned: string[] = [];
  for (const block of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    const found = [...block[2].matchAll(pattern)].map((m) => m[1].trim().toLowerCase());
    if (selector === ':root') unconditional.push(...found);
    else conditioned.push(...found);
  }
  return unconditional.length > 0 ? unconditional : conditioned;
};

const resolveToken = (css: string, name: string): string => {
  const values = declaredValues(css, name);
  assert.equal(values.length, 1, `${name} is declared ${values.length} times in ${STYLES}; a token with two values has no value`);
  assert.match(values[0], /^#[0-9a-f]{6}$/, `${name} resolves to '${values[0]}', which is not a six-digit hex colour`);
  return values[0];
};

const channelLuminance = (value: number): number => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => channelLuminance(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (foreground: string, background: string): number => {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
};

test('the contrast arithmetic is right, on a pair that failed and a pair that passed', () => {
  // Guilty: the white badge on pale pink that started this thread.
  assert.equal(contrast('#ffffff', '#ffb5bd').toFixed(2), '1.67');
  // Innocent: body text on the window surface.
  assert.equal(contrast('#2e445e', '#ffffff').toFixed(2), '9.98');
  // Symmetric, because a contrast ratio has no direction.
  assert.equal(contrast('#ffffff', '#ffb5bd').toFixed(2), contrast('#ffb5bd', '#ffffff').toFixed(2));
});

test('every token the matrix names resolves to exactly one colour', () => {
  const css = read(STYLES);
  for (const name of [...Object.values(INK), ...Object.values(SURFACE)]) {
    resolveToken(css, name);
  }

  // A name that is not declared must fail rather than be skipped: an empty resolution would make
  // the whole matrix pass by measuring nothing.
  assert.throws(() => resolveToken(css, '--no-such-token'), /declared 0 times/);
});

/**
 * Pairs allowed to sit below AA, each with the reason it is allowed.
 *
 * Registration is not permission. Three ways a record can rot, all of them red:
 *
 *   unregistered   a pair fails AA and is not in this table
 *   value-mismatch the pair is recorded, but it now measures something else - the reason was written
 *                  about the old numbers
 *   stale          the pair is recorded and no longer fails - somebody fixed it, and the note now
 *                  claims a deficiency that does not exist
 *
 * The key is the colour pair, not the selector: one pair can be painted by several rules and it is the
 * pair that gets fixed. Ratios are recorded to two decimals, matching what the failure prints.
 */
type DeviationScope = 'matrix' | 'rules';

/**
 * Which selectors actually paint on each surface token, found by walking the stylesheet rather than by
 * reading it: a rule that sets a colour and no background places its text on whatever its ancestors
 * paint, and every layer between the two that stays transparent keeps it there.
 *
 * Written down because the matrix on its own cannot see this. It computes "ink tier x surface" for all
 * pairs, so an unreachable combination fails the same way a real one does - and the only way to tell
 * them apart is to know what is drawn where. A cell with no consumer is not a defect; it is a colour
 * nobody puts text on.
 */
const REACHABLE: Record<string, { selectors: string[]; why: string }> = {
  'faint@side': {
    selectors: ['.group-label', '.empty-chat', '.tool-time', '.tool-status', '.chat-open small'],
    why: 'their containers .sidebar / .agent-panel paint --backboard-side and every layer between stays transparent',
  },
  'faint@panel': {
    selectors: ['.permission-rows dt'],
    why: 'the permission card paints --surface-secondary and puts faint labels on it',
  },
  'faint@window': {
    selectors: ['.composer textarea', '.model-effort'],
    why: 'the composer card now paints a raised surface (white in light; it used to be grey inside a white band), and its placeholder plus the model pill effort are faint there',
  },
  'faint@plate': {
    selectors: ['.markdown pre'],
    why: 'the only --plate consumer, and its own text is --ink - no faint text sits here, which is why the cell is measured but not judged',
  },
};

/**
 * Both former entries were fixed by token values, not by moving the records:
 *   - white on the accent measured 3.68:1, and the light accent is now deep enough for 4.5:1 both ways;
 *   - --ink-faint on --backboard-side measured 3.52:1, and the light third tier is now dark enough to
 *     clear AA on every backboard it is painted on.
 * An empty table is the state to keep: every ink/surface pair the app paints now passes on its own.
 */
const RECORDED_DEVIATIONS: Record<string, { ratio: number; needs: number; reason: string; scope: DeviationScope }> = {};

/** Every recorded reason has to read like a sentence, or it is a placeholder with a ratio attached. */
const MIN_REASON_WORDS = 12;

interface Deviation {
  pair: string;
  ratio: number;
  needs: number;
  where: string;
}

/**
 * Scoped, because two checks produce pairs and each must only answer for its own: a matrix cell and a
 * rule pair can be the same colours, and neither test may call the other's record stale.
 */
const assertOnlyRecordedDeviations = (found: Deviation[], scope: DeviationScope): void => {
  const recorded = Object.entries(RECORDED_DEVIATIONS).filter(([, record]) => record.scope === scope);
  const unregistered = found
    .filter((entry) => RECORDED_DEVIATIONS[entry.pair] === undefined)
    .map((entry) => `${entry.pair} = ${entry.ratio.toFixed(2)}:1 (needs ${entry.needs})  -  ${entry.where}`);

  const mismatched = found
    .filter((entry) => {
      const record = RECORDED_DEVIATIONS[entry.pair];
      return record !== undefined && Math.abs(record.ratio - Number(entry.ratio.toFixed(2))) > 0.001;
    })
    .map((entry) => {
      const record = RECORDED_DEVIATIONS[entry.pair];
      return `${entry.pair}: recorded ${record.ratio} but measures ${entry.ratio.toFixed(2)} - the reason was written about other numbers`;
    });

  const unexplained = recorded
    .filter(([, record]) => record.reason.trim().split(/\s+/).length < MIN_REASON_WORDS)
    .map(([pair, record]) => `${pair}: reason is ${record.reason.trim().split(/\s+/).length} words, which is a placeholder`);

  const seen = new Set(found.map((entry) => entry.pair));
  const stale = recorded.map(([pair]) => pair)
    .filter((pair) => !seen.has(pair))
    .map((pair) => `${pair}: recorded as a known deviation but no longer fails - fix the record or the check`);

  assert.deepEqual(
    [...unregistered, ...mismatched, ...unexplained, ...stale],
    [],
    'the recorded-deviation table and the findings disagree:\n  ' + [...unregistered, ...mismatched, ...unexplained, ...stale].join('\n  '),
  );
};

test('the matrix has no unexplained cell below AA', () => {
  const css = read(STYLES);
  const inkValues = Object.entries(INK).map(([tier, name]) => [tier, resolveToken(css, name)] as const);
  const surfaceValues = Object.entries(SURFACE).map(([surface, name]) => [surface, resolveToken(css, name)] as const);

  const failures: Deviation[] = [];
  for (const [tier, ink] of inkValues) {
    for (const [surface, plate] of surfaceValues) {
      const key = `${tier}@${surface}`;
      const ratio = contrast(ink, plate);
      if (ratio >= AA_NORMAL) continue;
      if (UNREACHABLE[key] !== undefined) continue;
      failures.push({ pair: `${ink} on ${plate}`, ratio, needs: AA_NORMAL, where: key });
    }
  }

  assertOnlyRecordedDeviations(failures, 'matrix');
});

/**
 * A surface the matrix measures must be a surface something paints. `--backboard-side` lost its last
 * consumer once (six rules moved to --surface-secondary) and came back when that move was reverted, so
 * this assertion is what keeps the column honest in both directions: a token with no var() consumer is
 * not a surface, and measuring "the contrast of text on it" would be choosing a colour for ground that
 * does not exist.
 */
const consumerCount = (css: string, name: string): number => {
  const pattern = new RegExp('var\\(\\s*' + name.replace(/-/g, '\\-') + '\\s*\\)', 'g');
  return [...css.matchAll(pattern)].length;
};

test('every surface the matrix measures is still painted by something', () => {
  const css = read(STYLES);
  const orphaned = Object.entries(SURFACE)
    .filter(([, token]) => consumerCount(css, token) === 0)
    .map(([surface, token]) => `${surface} (${token}) has no var() consumer - it is not a surface any more, remove its column`);

  assert.deepEqual(orphaned, [], orphaned.join('\n'));
});

type Duplicate = { key: string; count: number };

const duplicatePropertyDeclarations = (css: string, rel: string): Duplicate[] => {
  const found = new Map<string, number>();
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    const counts = new Map<string, number>();
    for (const declaration of block[2].split(';')) {
      const property = /^\s*([a-z-]+)\s*:/.exec(declaration);
      if (property === null) continue;
      counts.set(property[1], (counts.get(property[1]) ?? 0) + 1);
    }
    for (const [property, count] of counts) {
      if (count < 2) continue;
      const key = rel + '::' + selector + '|' + property;
      found.set(key, count);
    }
  }
  return [...found.entries()].map(([key, count]) => ({ key, count }));
};

/** Every surface that carries CSS: the stylesheet and the two inline pages in the main process. */
const cssSurfaces = (): { rel: string; css: string }[] => [
  { rel: STYLES, css: read(STYLES) },
  ...inlineStyleBlocks(read(MAIN)).map((block, index) => ({ rel: MAIN + '#' + (index + 1), css: block.css })),
];

test('no rule sets the same property twice unless it is recorded, with the recorded count', () => {
  const duplicates = cssSurfaces().flatMap(({ rel, css }) => duplicatePropertyDeclarations(css, rel));
  const byKey = new Map(duplicates.map((d) => [d.key, d.count]));

  const unrecorded = duplicates
    .filter((d) => KNOWN_DUPLICATE_PROPERTIES[d.key] === undefined)
    .map((d) => d.key + ' (' + d.count + 'x)');
  assert.deepEqual(unrecorded, [], 'rules set a property twice (the later value wins, the earlier is dead):\n  ' + unrecorded.join('\n  '));

  // A recorded key also records how many times it repeats: two duplicates and three duplicates are
  // different facts, and the first is what somebody "helpfully" adds a third line to.
  const wrongCount = Object.entries(KNOWN_DUPLICATE_PROPERTIES)
    .filter(([key, expected]) => byKey.has(key) && byKey.get(key) !== expected.count)
    .map(([key, expected]) => key + ' now repeats ' + byKey.get(key) + 'x, recorded as ' + expected.count + 'x');
  assert.deepEqual(wrongCount, [], 'a recorded duplicate changed how many times it repeats:\n  ' + wrongCount.join('\n  '));

  const stale = Object.keys(KNOWN_DUPLICATE_PROPERTIES).filter((key) => !byKey.has(key));
  assert.deepEqual(stale, [], 'KNOWN_DUPLICATE_PROPERTIES names rules that no longer duplicate:\n  ' + stale.join('\n  '));
});

test('the cell count is stated, so a new tier or a new surface cannot be added quietly', () => {
  const actual = Object.keys(INK).length * Object.keys(SURFACE).length;
  assert.equal(
    actual,
    EXPECTED_CELLS,
    `the matrix now has ${actual} cells; update EXPECTED_CELLS and add the new cell with a measured value or a reviewed reason`,
  );

  // Every recorded exception must still name a cell that exists - a stale reason would silently
  // excuse nothing while looking like coverage.
  for (const key of Object.keys(UNREACHABLE)) {
    assert.ok(
      key in Object.fromEntries(Object.keys(INK).flatMap((t) => Object.keys(SURFACE).map((s) => [`${t}@${s}`, true]))),
      `UNREACHABLE names '${key}', which is not a cell in the matrix`,
    );
  }
});

/**
 * A rule that sets its own colour and its own background is a pair nobody has to infer: the two values
 * are written together. That makes it the one form of contrast check that needs no ancestor walking, and
 * it is where a whole text-colour family (danger, accent, success) can be judged without the matrix
 * knowing that family exists.
 *
 * Translucent backgrounds are counted, not judged: a wash resolves to an alpha colour, and the ratio of
 * text against "a colour at 8% over an unknown parent" is not a number this file can compute honestly.
 */
/**
 * Rules whose colour or background cannot be reduced to one opaque hex, so no ratio can be computed.
 *
 * The number is 36 and it was 0 for an hour without anybody noticing: this assertion sits *after* the
 * recorded-deviation check in the same test, and while that one was failing (the danger badge), this one
 * never ran. A test that fails early hides every assertion below it - the counter said 0 because nothing
 * had counted.
 *
 * What the count contains, by kind: `transparent` backgrounds (text on whatever is behind), the wash and
 * hover tokens (8-digit alpha over an unknown parent), `inherit`, and one value carrying `!important`.
 * None of them is a defect; all of them are outside what a colour-pair check can honestly judge.
 */
// 40 since the spaces and pins rules arrived: four background: transparent buttons (the pill and the
// three pin controls) plus .space-chip-active's accent wash. Each is text over an unknown parent,
// which is exactly what this count means - counted, not judged. Judging the pill's wash by hand gave
// --accent on --accent-wash = 3.26:1 at the time, so the label was moved to --ink (8.83:1) instead of
// accepted; the accent is deeper now, but the wash's parent is still unknown, so the ink label stays.
// 41 since the toolbar menu arrived: `.toolbar-menu-item` sets `background: transparent` so its hover
// wash is the only background it ever paints - text over an unknown parent, which is what this count
// is for. The bar itself adds no pair: `.sidebar-toolbar` sets neither colour nor background.
// 43 after the space picker rows and the new-space button arrived: both are text on whatever the
// popup sits over, which is the definition of a pair this check cannot judge.
// 44 since the adblock settings block: `.adblock-remove` paints no background of its own, so its text
// sits on the settings panel - again counted rather than judged.
// 45 since the site-permissions view: `.permissions-revoke` is the same shape as the line above.
// 46 since the skills panel: `.skills-item` paints only a hover wash, so its text sits on the panel.
// 47 since the unresponsive-page row: `.hang-action` carries text on `--wash` (the bar itself sets an opaque
// pair and is judged), so the button is another text-over-an-unknown-parent case, counted rather than judged.
// The tab pin/group surface adds ten more: seven controls paint no background of their own (`.pinned-empty`,
// `.group-new`, `.group-toggle`, `.group-choice`, `.group-editor-cancel`, `.tab-close`, and the active group
// swatch's transparent border), the two drop targets paint an accent wash, and the group editor and pinned
// strip paint a solid `--surface` paired with ink elsewhere. Counted, not judged.
// 57 after the tab pin/group surface, then the toast and toolbar round: the undo toast's action paints
// `--accent-wash`, its close button and the bookmark bar's buttons paint `transparent`, the bookmark
// bar's edit input has no background of its own, and the shared control-state fill (rest/hover/press)
// is translucent by design. Counted, not judged.
// 70 since the engine menu and the queue/composer controls: three menu buttons and three composer
// buttons paint `transparent` over the panel, the active engine row and the tool-button hover paint
// `--wash`, and the queue tag paints `--wash` behind faint text. None sets an opaque background of its
// own, so each is text over an unknown parent - the definition of counted rather than judged.
// 71 since Settings › Extensions: its Remove button paints `transparent` like the other row verbs
// (permissions, adblock), so it is the same text-over-an-unknown-parent case as those.
// 73 since the extension toolbar: `.extension-action` is transparent at rest and `--wash` on hover,
// the same control-state pair as the action buttons beside it - counted, not judged.
// 78 since profiles: the space menu's profile line and choices paint no background (or a wash on hover /
// the active accent wash), and Settings › Profiles' rename/create/delete buttons paint `transparent` over
// the settings panel. Each is text on an unknown parent, which is what this count is for.
// 80 since the branch control under agent replies: `.message-branch` paints no background at rest and
// the hover wash on hover, the same counted-not-judged shape as the row verbs above.
// 83 since Settings' pane list: the pane row's hover (--hover) and chosen row (--accent-wash), and the
// narrow-layout select (--wash). Each is text over a wash whose parent it does not paint, so the same
// counted-not-judged case - not three new colour decisions the matrix could measure.
// 81 since the selected-state language was unified: `.tab:hover` and `.tab.active` now paint
// `--surface-secondary` (opaque) instead of `--hover` / `--hover-strong`, so two rows moved out of the
// counted set. The remaining rows are unchanged; this is the same decision, one number smaller.
// 89 since the agent visual layer: the helper row and the close/keep offer are text on --hover, and
// the helper's stop button paints transparent over the row. Each is text over a parent it does not
// paint, counted rather than judged.
// 86 since the chrome/composer pass: the sidebar pins row replaced the topbar strip (three transparent
// pill controls in, three out), and the footer's three label rows became `.foot-icon` / `.foot-model`
// with their hover washes, plus the model pill's hover - each is text over a parent it does not paint,
// which is what this count is for rather than a judgement.
// 91 since Settings › Sign-ins: the state pill paints `--accent-wash` (and `--warn-wash` when
// expiring) behind its label, which is text over a parent it does not paint - the same
// counted-not-judged case as the pane row above.
// 92 since the bounded tool body: its "show all lines" button paints `--accent-wash` behind its
// label - text over a parent it does not paint, counted like the rest.
// 93 since the settings error line: `.settings-error` paints `--danger-wash` behind danger text. It is
// text over a wash its own rule defines, the same counted-not-judged shape as the sign-ins pill.
// 97 since the composer's record chip: `.recorder` became transparent like the `.tool-button` chips
// beside it, its status text and segment button keep painting on it, and `.recorder-input` lost its
// opaque `--surface` fill so the review name sits on the same chip as the status. Four more
// text-over-parent pairs, counted rather than judged.
// 98 since the skills tab hover: `.skills-tab:not(.active):hover` paints `--wash` behind `--ink` on the
// control itself. Counted like the rest - the pair is defined in one rule, so it is checkable there.
// 99 since Settings › Agent's engine model picker: `.engine-settings-model` is a second select on the
// same `--wash` / `--ink` pair the provider fields already use, but it stands in the engines card rather
// than in a `.field`, so it paints its own background. Same pair, same counted-not-judged shape.
// 97 since settings control unification (#246): the six old class rules and the helpers folded into
// `.ghost` / `.primary` were removed (their colour+background pairs went with them) while the new
// `.field-control`, `.field-textarea` and `.profiles-warning` rules each add one counted pair.
// 96 since the engine model picker joined `.field-control` (#246): it now shares the shared select
// rule's wash/ink pair instead of painting a second one, so one counted pair left with its own rule.
// 99 since reset-to-defaults (#257): `.field-reset` paints transparent at rest and `--hover` on hover
// (text over an unknown parent either way), and `.key-collision` paints `--danger-wash` behind
// `--danger-text` - the same counted-not-judged wash shape as `.settings-error`.
const TRANSLUCENT_PAIRS = 99;

/**
 * Rules whose element holds an icon and no text, so WCAG 1.4.11 applies (3:1 for a non-text UI
 * component) rather than 1.4.3 (4.5:1 for text). Each entry names the markup that proves it - a rule
 * cannot tell you whether its element renders a glyph or a word, and guessing would make this check
 * fail correctly-written icons.
 */
const ICON_RULES: Record<string, string> = {
  '.brand-mark': 'a span with aria-hidden="true" wrapping an svg (chrome.tsx:269) - the logo, never text',
  '.empty-mark': 'a div wrapping SparkIcon and nothing else (agent-panel.tsx:285) - decoration',
};
const AA_ICON = 3;

/**
 * What this check does not prove: it judges what a rule *wrote*, not what the page *paints*. A more
 * specific selector can override either half - `.empty-mark` sets color and background that its own
 * child rule `.empty-mark svg { color: var(--accent) }` repaints, so the pair is real in the file and
 * never appears on screen. Rule-level checks cannot see that; keeping the limitation written down is
 * cheaper than a DOM-driven check, and the honest failure mode here is a false alarm, not a silence.
 */

const rulePairs = (css: string): { selector: string; color: string; background: string; size: number | null; weight: number | null }[] => {
  const out: { selector: string; color: string; background: string; size: number | null; weight: number | null }[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of css.matchAll(pattern)) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const body = match[2];
    const color = /(?:^|[;\s])color\s*:\s*([^;]+)/.exec(body);
    const background = /(?:^|[;\s])background(?:-color)?\s*:\s*([^;]+)/.exec(body);
    if (color === null || background === null) continue;
    const size = /(?:^|[;\s])font-size\s*:\s*([0-9.]+)px/.exec(body);
    const weight = /(?:^|[;\s])font-weight\s*:\s*([0-9]+)/.exec(body);
    out.push({
      selector,
      color: color[1].trim(),
      background: background[1].trim(),
      size: size === null ? null : Number(size[1]),
      weight: weight === null ? null : Number(weight[1]),
    });
  }
  return out;
};

const opaque = (value: string, css: string): string | null => {
  const token = /^var\(\s*(--[a-z0-9-]+)\s*\)$/.exec(value);
  let raw = value;
  if (token !== null) {
    // Deliberately not resolveToken(): that one asserts a six-digit hex, which is right for a surface
    // the matrix measures directly and wrong here - a wash is a legitimate value this check counts.
    const values = declaredValues(css, token[1]);
    if (values.length !== 1) return null;
    raw = values[0];
  }
  return /^#[0-9a-f]{6}$/.test(raw) ? raw : null;
};

test('a rule that sets its own colour and background meets AA, without anyone inferring an ancestor', () => {
  const css = read(STYLES);
  const failuresByPair = new Map<string, { selectors: string[]; ratio: number; needs: number }>();
  let judged = 0;
  let translucent = 0;
  const translucentKinds = new Map<string, number>();

  for (const pair of rulePairs(css)) {
    const foreground = opaque(pair.color, css);
    const background = opaque(pair.background, css);
    if (foreground === null || background === null) {
      translucent += 1;
      const kind = foreground === null && background === null ? 'both' : foreground === null ? 'color' : 'background';
      const raw = foreground === null ? pair.color : pair.background;
      translucentKinds.set(kind + ': ' + raw, (translucentKinds.get(kind + ': ' + raw) ?? 0) + 1);
      continue;
    }
    judged += 1;
    const ratio = contrast(foreground, background);
    const threshold = ICON_RULES[pair.selector] === undefined ? thresholdFor(pair.size, pair.weight) : AA_ICON;
    if (ratio < threshold) {
      // Grouped by colour pair, not by selector: several selectors can share one pair, and it is the pair
      // that gets fixed. Per-selector output makes one colour decision look like several separate bugs.
      const key = `${foreground} on ${background}`;
      const group = failuresByPair.get(key) ?? { selectors: [], ratio, needs: threshold };
      group.selectors.push(pair.selector);
      failuresByPair.set(key, group);
    }
  }

  assertOnlyRecordedDeviations(
    [...failuresByPair].map(([pair, group]) => ({
      pair,
      ratio: group.ratio,
      needs: group.needs,
      where: group.selectors.join(', '),
    })),
    'rules',
  );
  assert.equal(
    translucent,
    TRANSLUCENT_PAIRS,
    `rules with a translucent colour or background went from ${TRANSLUCENT_PAIRS} to ${translucent}; they are counted, not judged - record the new ones deliberately:\n  ` +
      [...translucentKinds].sort((a, b) => b[1] - a[1]).map(([kind, count]) => count + ' x ' + kind).join('\n  '),
  );
  assert.ok(judged >= 1, 'no rule declares both a colour and an opaque background, so this check judged nothing');
});

/**
 * The reachability map decides which cells are judged at all, so a stale entry there is worse than a
 * stale cell: it would keep a cell out of the check while naming selectors that no longer exist. Every
 * selector it names has to be findable in the stylesheet, and every entry has to say why.
 */
test('every selector in the reachability map still exists', () => {
  const css = read(STYLES);
  const problems: string[] = [];
  let named = 0;

  for (const [cell, entry] of Object.entries(REACHABLE)) {
    if (entry.why.trim().split(/\s+/).length < 8) problems.push(cell + ': the reason is too short to be one');
    for (const selector of entry.selectors) {
      named += 1;
      const head = selector.split(/\s+/)[0];
      // A boundary, not a substring: `.tool-time` renamed to `.tool-time-renamed` still contains the
      // old text, and a substring test would keep claiming the selector exists.
      const pattern = head.startsWith('.')
        ? new RegExp(head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])')
        : new RegExp('(?:^|[\\s,{])' + head + '(?![\\w-])');
      if (!pattern.test(css)) problems.push(cell + ': ' + selector + ' no longer exists in ' + STYLES);
    }
  }

  assert.deepEqual(problems, [], 'the reachability map and the stylesheet disagree:\n  ' + problems.join('\n  '));
  assert.ok(named >= 5, 'the map names ' + named + ' selectors; if it stopped naming any, every cell would silently leave the check');
});

/**
 * A custom property declared twice **in the same block**.
 *
 * Scoped to one block on purpose, and the first draft was not: it counted the whole file, which would
 * have failed the moment a second `:root[data-theme='dark']` block redefined the same tokens. Redefining
 * a token in another block is the cascade doing its job - it is how a theme is written - so a file-wide
 * count would have called "dark theme exists" a duplicate-definition bug.
 *
 * Inside one block the second declaration is dead, silently.
 *
 * Worth knowing why this exists at all: `resolveToken` already refuses a token it reads twice, but only
 * for the ten the matrix names. `--danger-soft` is not one of them, and a comment that mentioned it once
 * made it read as declared twice; nothing was watching that token, and the only trace was a rule quietly
 * dropping out of the contrast check.
 */
const duplicateTokensInBlocks = (css: string): string[] => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const problems: string[] = [];
  for (const block of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    const counts = new Map<string, number>();
    for (const match of block[2].matchAll(/(--[a-z][a-z0-9-]*)\s*:/g)) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
    for (const [name, count] of counts) {
      if (count > 1) problems.push(selector + ' declares ' + name + ' ' + count + ' times');
    }
  }
  return problems;
};

test('no block declares the same custom property twice', () => {
  const css = read(STYLES);
  const problems = duplicateTokensInBlocks(css);
  assert.deepEqual(problems, [], 'the later declaration wins and the earlier one is dead:\n  ' + problems.join('\n  '));

  // Guard against a scan that found nothing to look at: the file has token blocks by construction.
  const blocksWithTokens = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((block) => /--[a-z][a-z0-9-]*\s*:/.test(block[2])).length;
  assert.ok(blocksWithTokens >= 1, 'no block declares any custom property, so this check judged nothing');
});

/**
 * The one colour pair the owner already had to fix once, pinned by name.
 *
 * `60363f5` replaced a literal `color: #2b0a12` with `var(--danger-ink)` at the *reference site*, so
 * the badge went from 8.4:1 to **1.67:1** - white on the pale pink fill - and no comparison of token
 * values could have seen it, because the token did not change: the rule started pointing at another
 * one. It was found by reading `git log -S 'color: #2b0a12'`, days later.
 *
 * The matrix above would catch it again, but only while `--danger-ink` happens to be a token it reads.
 * This pins the pair itself: whichever token `.permission-kind` on a dangerous card uses for its ink
 * must stay readable on `--danger-soft`, and naming it here means renaming the token does not quietly
 * move the badge out of every check.
 */
test('a dangerous permission badge stays readable on the pale pink fill', () => {
  const css = read(STYLES);
  const rules = rulePairs(css).filter((rule) => rule.selector.includes('.permission-card.dangerous'));
  assert.ok(
    rules.length >= 1,
    'no .permission-card.dangerous rule sets both a colour and a background; the anchor below would be judging nothing'
  );

  const badge = rules.find((rule) => rule.selector.includes('.permission-kind'));
  assert.ok(badge !== undefined, 'the dangerous badge rule is gone; update this anchor rather than deleting it');

  const ink = opaque(badge.color, css);
  const fill = opaque(badge.background, css);
  assert.ok(ink !== null && fill !== null, 'the badge uses a translucent colour, so its contrast cannot be read here');

  const ratio = Number(contrast(ink, fill).toFixed(2));
  assert.ok(
    ratio >= 4.5,
    'the dangerous badge reads ' + ratio + ':1 (' + ink + ' on ' + fill + '); it was 1.67:1 once and had to be fixed twice'
  );
  assert.ok(
    badge.color.includes('var(--danger'),
    'the badge ink is ' + badge.color + ' rather than a --danger* token; a literal here is how the 1.67:1 regression happened'
  );
});
