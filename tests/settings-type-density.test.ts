import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind regression
 *
 * Settings typography hierarchy and density (#249): card headings must read as headings against
 * 13px row labels, every card must have one, and the general pane must fit eight rows on a 920px
 * window. The CSS numbers are asserted here because the real-window readings depend on them; the
 * browser check in the handoff measures the rendered result.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';
const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

/** One top-level rule body by exact selector (comments removed). */
const rule = (css: string, selector: string): string => {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const pattern = new RegExp('(?:^|\\})\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}');
  const match = pattern.exec(clean);
  assert.ok(match, `missing CSS rule: ${selector}`);
  return match[1].replace(/\s+/g, ' ').trim();
};

test('B1: card h3 is 15px/600 while row labels stay 13px/600', () => {
  const css = read(STYLES);
  const h3 = rule(css, '.settings-card h3');
  const label = rule(css, '.settings-pane .field > span');
  assert.match(h3, /font-size:\s*calc\(15px \* var\(--font-scale\)\)/, 'card heading is not the 15px tier');
  assert.match(h3, /letter-spacing:\s*\.01em/);
  assert.match(label, /font-size:\s*calc\(13px \* var\(--font-scale\)\)/, 'row label is not the 13px tier');
  assert.match(label, /font-weight:\s*600/);
  assert.match(rule(css, '.settings-head h2, .settings-card h3'), /font-weight:\s*600/);
  assert.match(rule(css, '.logs-settings h3'), /font-size:\s*calc\(15px \* var\(--font-scale\)\)/, 'log card heading drifted off the 15px tier');
});

test('B2: rows are 64px, cards are 12/16 and card gap is 24px, all on the 4-based ladder', () => {
  const css = read(STYLES);
  const pane = rule(css, '.settings-pane');
  const card = rule(css, '.settings-card');
  const field = rule(css, '.settings-pane .field');
  const h3 = rule(css, '.settings-card h3');
  assert.match(pane, /gap:\s*24px/, 'card gap is not 24px');
  assert.match(card, /padding:\s*12px 16px/, 'card padding is not 12/16');
  assert.match(field, /padding:\s*12px 0/, 'row padding is not 12/0');
  assert.match(field, /min-height:\s*64px/, 'row min-height is not 64px');
  assert.match(h3, /margin:\s*0 0 8px/, 'card heading still carries a top margin');
  for (const [selector, body] of [['.settings-pane', pane], ['.settings-card', card], ['.settings-pane .field', field], ['.settings-card h3', h3]]) {
    assert.ok(!/padding:\s*14px|padding:\s*12px 20px/.test(body), `${selector} uses an off-ladder padding value`);
  }
});

test('B1: profiles has two h3 card titles and no div.profiles-title', () => {
  const profiles = read('src/renderer/src/profiles-settings.tsx');
  const remote = read('src/renderer/src/remote-settings.tsx');
  assert.match(profiles, /<h3>\{t\('profiles\.section'\)\}<\/h3>/);
  assert.match(remote, /<h3 title=\{t\('remote\.hint'\)\}>\{t\('remote\.section'\)\}<\/h3>/);
  assert.ok(!profiles.includes('profiles-title') && !remote.includes('profiles-title'), 'profiles still renders a div title');
  assert.ok(!read(STYLES).includes('.profiles-title'), 'stale .profiles-title CSS rule remains');
});

test('B1: every formerly untitled settings card now has an h3', () => {
  const cases: Array<[string, RegExp]> = [
    ['src/renderer/src/settings.tsx', /<h3>\{headings\.appearance\}<\/h3>/],
    ['src/renderer/src/settings.tsx', /<h3>\{headings\.skills\}<\/h3>/],
    ['src/renderer/src/signins-settings.tsx', /<h3>\{t\('signins\.section'\)\}<\/h3>/],
    ['src/renderer/src/extensions-settings.tsx', /<h3>\{t\('extension\.section'\)\}<\/h3>/],
    ['src/renderer/src/schedule-view.tsx', /<h3>\{t\('schedule\.section'\)\}<\/h3>/],
    ['src/renderer/src/repeatable-tasks-view.tsx', /<h3>\{k\.title\}<\/h3>/],
    ['src/renderer/src/adblock-settings.tsx', /<h3>\{t\('adblock\.section'\)\}<\/h3>/],
    ['src/renderer/src/permissions-view.tsx', /<h3>\{t\('permission\.section'\)\}<\/h3>/]
  ];
  for (const [file, pattern] of cases) {
    assert.match(read(file), pattern, `${file} is missing its card heading`);
  }
});

test('B1: agent card titles are h3 and every subheading/row head is h4', () => {
  const engines = read('src/renderer/src/agent-engines-settings.tsx');
  assert.ok(engines.includes('<h3>{t(\'settings.enginesTitle\')}</h3>'));
  assert.ok(engines.includes('<h4 className="engine-settings-group-head">'));
  assert.ok(engines.includes('<h4 className="engine-settings-head">'), 'engine row head is not an h4');
  assert.ok(!engines.includes('<div className="engine-settings-head">'), 'engine row head is still a div');
  for (const file of ['provider-settings.tsx', 'agent-models-settings.tsx', 'search-settings.tsx', 'mcp-settings.tsx']) {
    assert.match(read(`src/renderer/src/${file}`), /<h3\b/, `${file} has no h3 card title`);
  }
});
