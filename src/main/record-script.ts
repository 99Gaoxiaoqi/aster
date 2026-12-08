/**
 * The in-page half of recording: what the person did, as steps.
 *
 * Until this landed, a recorded skill was a list of page loads - the only source of steps was the
 * browser reporting a navigation - so a "skill" could not press a button or fill a field. This script
 * is the missing half: it listens on the document and reports each action as the control it touched.
 *
 * ## What it sends, and what it refuses to send
 *
 * A step names the element by attributes that belong to it - tag, id, name, role, and the label the
 * person reads. It never carries the page's text, its title, or a CSS path assembled from the
 * document: a skill that depends on markup drifts the first time the site is restyled, and a skill
 * that carries page text is a file full of somebody's data. A value typed into a password field is
 * not recorded at all; the step says "something was typed here" and the recorder writes the
 * placeholder it already has for that case.
 *
 * Only trusted events are reported. A page that could synthesise a click could otherwise write steps
 * into a skill, and a replay would perform them.
 *
 * ## Why the steps are computed here and judged in main
 *
 * The action list, the target shape and the password rule live in `main/skill-recorder.ts`, because
 * that is where the file format is written. This script produces the same shape and sends it; main
 * decides whether it is a legal step. One authority, one place to change the rule.
 */
import { RECORD_MESSAGE_SOURCE } from '../shared/record-protocol'

/** The global the installed script keeps its state on; also how a second install is refused. */
const RECORD_GLOBAL = '__asterRecord'

export const recordInstallScript = (): string => `(() => {
  if (window['${RECORD_GLOBAL}']) return;
  window['${RECORD_GLOBAL}'] = true;

  const clean = (value) => (typeof value === 'string' ? value : '').trim().replace(/\\s+/g, ' ').slice(0, 120);

  // The label a person reads for a control: its own accessible name before anything positional.
  const labelOf = (el) => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    const by = clean(el.getAttribute('aria-labelledby'));
    if (by) return clean(by.split(/\\s+/).map((id) => (document.getElementById(id) || {}).textContent || '').join(' '));
    const labels = el.labels;
    if (labels && labels.length) return clean(labels[0].textContent);
    return clean(el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || el.id);
  };

  const roleOf = (el) => {
    const role = clean(el.getAttribute('role'));
    if (role) return role;
    const map = { A: 'link', BUTTON: 'button', SELECT: 'select', TEXTAREA: 'textbox', SUMMARY: 'button', FORM: 'form', INPUT: '' };
    if (el.tagName === 'INPUT') return clean(el.type) || 'input';
    return map[el.tagName] || el.tagName.toLowerCase();
  };

  const targetOf = (el) => {
    const target = { tag: (el.tagName || '').toLowerCase() };
    if (el.id) target.id = clean(el.id);
    const name = el.getAttribute('name');
    if (name) target.name = clean(name);
    const role = roleOf(el);
    if (role) target.role = role;
    const label = labelOf(el);
    if (label) target.label = label;
    if (el.tagName === 'INPUT' && el.type === 'password') target.secret = true;
    return target;
  };

  const send = (step) => {
    window.postMessage({ source: '${RECORD_MESSAGE_SOURCE}', step: step }, '*');
  };

  const pressable = 'a, button, summary, label, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=switch], input[type=submit], input[type=button], input[type=checkbox], input[type=radio]';

  document.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    const node = event.target instanceof Element ? event.target : null;
    if (!node) return;
    const el = node.closest(pressable);
    if (!el) return;
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      send({ action: 'check', target: targetOf(el), checked: el.checked === true });
      return;
    }
    send({ action: 'click', target: targetOf(el) });
  }, true);

  document.addEventListener('change', (event) => {
    if (!event.isTrusted) return;
    const el = event.target;
    if (!el || !el.tagName) return;
    if (el.tagName === 'SELECT') {
      const option = el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].text : el.value;
      send({ action: 'select', target: targetOf(el), option: clean(option) });
      return;
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      send({ action: 'check', target: targetOf(el), checked: el.checked === true });
      return;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      // A password's value is never read; the step only says a value was typed there.
      const value = el.type === 'password' ? '' : clean(el.value).slice(0, 300);
      send({ action: 'fill', target: targetOf(el), value: value });
    }
  }, true);

  // A rich editor has no change event: what it holds when the person leaves it.
  document.addEventListener('focusout', (event) => {
    const el = event.target;
    if (!event.isTrusted || !el || !el.isContentEditable) return;
    const text = clean(el.innerText);
    if (!text) return;
    send({ action: 'fill', target: targetOf(el), value: text.slice(0, 300) });
  }, true);

  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.key !== 'Enter' || event.isComposing) return;
    const el = event.target;
    if (!el || el.tagName !== 'INPUT' || el.type === 'password') return;
    send({ action: 'enter', target: targetOf(el) });
  }, true);

  document.addEventListener('submit', (event) => {
    if (!event.isTrusted) return;
    send({ action: 'submit', target: targetOf(event.target) });
  }, true);
})()`
