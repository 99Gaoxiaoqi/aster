/**
 * The page half of `observe`, `act` and `expect`.
 *
 * Every function here returns the source of a script that runs in one isolated world (world 1903, below),
 * which is the only place the element table lives. Nothing is written into the page's DOM: no attributes,
 * no globals on the page's own `window` - a site that could read them would get a stable hook into our
 * agent, and an attribute would collide with the site's own.
 *
 * The scripts are strings because that is what `executeJavaScriptInIsolatedWorld` takes. They are written
 * to be small and boring: one entry point per operation, one JSON value back, no timers (the caller owns
 * every clock so a timeout is a decision rather than a race between two clocks).
 */

/** The world the interaction table lives in. Distinct from the selection (1901) and visuals (1902) worlds. */
export const INTERACTION_WORLD = 1903

/** Keys the isolated world uses. Only reachable from our own world, never from the page. */
const STATE = '__asterInteraction'

/**
 * The shared runtime: element table plus the name/visibility rules.
 *
 * Idempotent - installing it before every call is cheaper than tracking whether the document changed.
 */
const RUNTIME = `
const state = globalThis.${STATE} ?? (globalThis.${STATE} = { generation: 0, elements: [], names: [] });
const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])';
const text = (value) => (value || '').replace(/\\s+/g, ' ').trim();

  // 一个控件的名字值 40 字符：清单里 90% 的信息在前 40 个字符，而名字是节点里最大的一块
  // （实测 137.5 字符/节点，名字占 40+）。超出部分用省略号说明"这里还有"，不静默丢。
  const NAME_MAX = 40;
  const shorten = (value) => (value.length <= NAME_MAX ? value : value.slice(0, NAME_MAX - 1) + '…');
const visible = (element) => {
  if (element.getAttribute('aria-hidden') === 'true') return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
};
const labelOf = (element) => {
  const id = element.getAttribute('aria-labelledby');
  if (id) {
    const named = id.split(/\\s+/).map((part) => document.getElementById(part)).filter(Boolean).map((node) => text(node.textContent)).join(' ');
    if (named) return named;
  }
  const aria = element.getAttribute('aria-label');
  if (aria && text(aria)) return text(aria);
  if (element.id) {
    const explicit = document.querySelector('label[for="' + CSS.escape(element.id) + '"]');
    if (explicit && text(explicit.textContent)) return text(explicit.textContent);
  }
  const wrapped = element.closest('label');
  if (wrapped && text(wrapped.textContent)) return text(wrapped.textContent);
  const title = element.getAttribute('title');
  if (title && text(title)) return text(title);
  if (element.tagName === 'INPUT' && (element.type === 'submit' || element.type === 'button') && element.value) return text(element.value);
  if (element.tagName === 'IMG' && element.alt) return text(element.alt);
  const own = text(element.innerText || element.textContent);
  if (own) return own.slice(0, 120);
  const placeholder = element.getAttribute('placeholder');
  return placeholder ? text(placeholder) : '';
};
const roleOf = (element) => {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit;
  const tag = element.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const type = (element.type || 'text').toLowerCase();
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'search') return 'searchbox';
    if (type === 'submit' || type === 'button' || type === 'image') return 'button';
    return 'textbox';
  }
  return tag;
};
const stateOf = (element) => {
  const parts = [];
  if (element.disabled) parts.push('disabled');
  if (element.checked === true) parts.push('checked');
  if (element.getAttribute('aria-current')) parts.push('current=' + element.getAttribute('aria-current'));
  if (element.getAttribute('aria-expanded')) parts.push('expanded=' + element.getAttribute('aria-expanded'));
  return parts;
};
`

export interface ObserveOptions {
  readonly generation: number
  readonly format: 'aria' | 'dom'
  readonly limit: number
  readonly start: number
  /** 只在这一棵子树里找（CSS 选择器）。一个都匹配不到 ⇒ 结果为空，不是"退回全页"。 */
  readonly within?: string
  /** 只要这个 role（`roleOf` 的返回值，例如 `button`）。 */
  readonly role?: string
  /** 只要名字里含这段文字（大小写不敏感）。真站的名字是长中文标题，子串匹配会命中多条，这是预期的。 */
  readonly text?: string
}

export interface ActCommand {
  readonly generation: number
  readonly ref: string
  readonly action: 'click' | 'fill' | 'type' | 'press' | 'scroll' | 'select'
  readonly value?: string
  readonly key?: string
  readonly dy?: number
}

export interface ExpectQuery {
  readonly generation: number
  readonly ref: string
  readonly value?: string
  readonly checked?: boolean
  readonly enabled?: boolean
  readonly text?: string
}

/** Serialise a value into the script safely. `JSON.stringify` is enough for the shapes above. */
const lit = (value: unknown): string => JSON.stringify(value ?? null)

/**
 * Enumerate what a person could act on.
 *
 * Returns `{ nodes, warnings, counts, total, next }`: `next` is non-null only when the page did not fit,
 * and `complete` on the caller's side describes pagination only - never "I saw the whole page".
 */
export const observeScript = (options: ObserveOptions): string => `
(() => {
${RUNTIME}
  state.generation = ${options.generation};
  state.elements = [];
  state.names = [];
  const warnings = [];
  // 收窄在**页面里**做：把 300 条发给模型再让它自己筛，等于把 8 页一次给它看，
  // 正是这张卡要消掉的成本。三层都是可选的，缺省 = 今天的行为，一个字节都不变。
  const within = ${lit(options.within ?? null)};
  const wantRole = ${lit(options.role ?? null)};
  const wantText = ${lit(options.text === undefined || options.text === null ? null : String(options.text).toLowerCase())};
  const roots = within === null ? null : Array.from(document.querySelectorAll(within));
  const all = Array.from(document.querySelectorAll(INTERACTIVE));
  const candidates = all.filter((element) => {
    if (roots !== null && !roots.some((root) => root === element || root.contains(element))) return false;
    if (wantRole !== null && roleOf(element) !== wantRole) return false;
    if (wantText !== null && !labelOf(element).toLowerCase().includes(wantText)) return false;
    return true;
  });
  const nodes = [];
  let invisible = 0;
  let scanned = 0;
  for (const element of all) if (visible(element)) scanned += 1;
  for (const element of candidates) {
    if (!visible(element)) { invisible += 1; continue; }
    const index = state.elements.push(element) - 1;
    const name = shorten(labelOf(element));
    state.names[index] = name;
    const ref = 'r' + index;
    const parts = stateOf(element);
    // A password field's current text is the user's secret, not a description of the control. The key is
    // left out entirely rather than masked: a masked string still reads as "this field's value is ***" to
    // whoever finds it, and one of them will type it back into the field (C27-a).
    const secret = element.tagName === 'INPUT' && element.type === 'password';
    const node = {
      ref,
      name,
      role: roleOf(element),
      tag: element.tagName.toLowerCase(),
      state: parts.filter(Boolean),
      disabled: element.disabled === true,
      id: element.id || undefined,
      type: element.tagName === 'INPUT' ? element.type : undefined,
      className: ${options.format === 'dom'} ? String(element.className || '').slice(0, 80) || undefined : undefined
    };
    if (!secret && 'value' in element && typeof element.value === 'string') node.value = element.value.slice(0, 120);
    nodes.push(node);
  }
  if (invisible > 0) warnings.push(invisible + ' 个控件当前不可见，未列入清单');
  const frames = document.querySelectorAll('iframe').length;
  const shadowHosts = Array.from(document.querySelectorAll('*')).filter((node) => node.shadowRoot).length;
  if (frames > 0) warnings.push('本页有 ' + frames + ' 个 iframe，本期不可寻址');
  if (shadowHosts > 0) warnings.push('本页有 ' + shadowHosts + ' 个 shadow root，本期不可寻址');
  const total = nodes.length;
  const start = Math.max(0, ${options.start});
  const limit = Math.max(1, ${options.limit});
  const page = nodes.slice(start, start + limit);
  return {
    nodes: page,
    warnings,
    total,
    scanned,
    next: start + page.length < total ? start + page.length : null,
    generation: state.generation,
    title: document.title || '',
    url: location.href
  };
})()
`

/** Which elements a click or Enter would submit, download or upload - the cases the design says to
 *  refuse before anything is dispatched (§3.2①). */
export interface RiskQuery {
  readonly generation: number
  readonly ref: string
  readonly action: 'click' | 'press'
}

/**
 * Ask what this element is *before* touching it.
 *
 * The first gate has to run before dispatch, not after: `element.click()` on a submit button submits
 * the form synchronously, so a check made afterwards would be a report on damage already done. This
 * script only reads - no focus, no scroll, no events - so it cannot change the page.
 *
 * `reason` names the case so the refusal can say which one fired; a single "needs approval" would
 * leave the model guessing what to put on the card.
 */
export const riskScript = (query: RiskQuery): string => `
(() => {
${RUNTIME}
  if (state.generation !== ${query.generation}) {
    return { ok: false, problem: 'generation' };
  }
  const index = Number('${query.ref}'.replace(/^r/, ''));
  const element = state.elements[index];
  if (!(element instanceof Element) || !element.isConnected) {
    return { ok: false, problem: 'removed' };
  }
  const recorded = state.names[index];
  const current = labelOf(element);
  if (typeof recorded === 'string' && recorded !== '' && current !== recorded) {
    return { ok: false, problem: 'renamed', actual: current };
  }
  const action = ${lit(query.action)};
  const tag = element.tagName;
  const type = (element.getAttribute('type') || '').toLowerCase();
  const form = element.closest('form');
  const submits =
    (action === 'click' && (tag === 'BUTTON' || (tag === 'INPUT' && (type === 'submit' || type === 'image')))) ||
    (action === 'press' && tag === 'INPUT');
  const reason = submits && form !== null
    ? 'form-submit'
    : action === 'click' && tag === 'A' && element.hasAttribute('download')
      ? 'download-link'
      : action === 'click' && tag === 'INPUT' && type === 'file'
        ? 'file-input'
        : null;
  return {
    ok: true,
    name: current,
    needsApproval: reason !== null,
    inForm: form !== null,
    ...(reason === null ? {} : { reason })
  };
})()
`

/**
 * One action against one reference.
 *
 * The script answers with what it *did*, not with what it thinks the page will do: `delivery` is
 * `applied` (a value really went in), `dispatched` (an event really fired) or `received` (the page took it
 * but showed nothing yet). Whether the page reacted is decided by the caller from DOM silence and the
 * network, never here.
 */
export const actScript = (command: ActCommand, allowPassword = false): string => `
(() => {
${RUNTIME}
  if (state.generation !== ${command.generation}) {
    return { ok: false, problem: 'generation' };
  }
  const index = Number('${command.ref}'.replace(/^r/, ''));
  const element = state.elements[index];
  if (!(element instanceof Element) || !element.isConnected) {
    return { ok: false, problem: 'removed' };
  }
  const recorded = state.names[index];
  const current = labelOf(element);
  if (typeof recorded === 'string' && recorded !== '' && current !== recorded) {
    return { ok: false, problem: 'renamed', actual: current };
  }
  const focus = () => { try { element.scrollIntoView({ block: 'center', inline: 'center' }); } catch {} try { element.focus({ preventScroll: true }); } catch {} };
  const setValue = (value) => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value');
    if (descriptor && descriptor.set) descriptor.set.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  focus();
  const action = ${lit(command.action)};
  if (action === 'click') { element.click(); return { ok: true, delivery: 'dispatched' }; }
  if (action === 'fill' || action === 'type') {
    // The main process decides this before dispatch; the page is only told whether it may proceed. The
    // user's words never travel into the page (C16), and the boolean is per call, never cached.
    const mayFillSecret = ${allowPassword ? 'true' : 'false'};
    if (element.type === 'password' && !mayFillSecret) return { ok: false, problem: 'password' };
    const value = ${lit(command.value ?? '')};
    if (element.tagName === 'SELECT') {
      const wanted = value.trim().toLowerCase();
      const option = Array.from(element.options).find((entry) => (entry.value || '').toLowerCase() === wanted || (entry.textContent || '').trim().toLowerCase() === wanted);
      if (!option) return { ok: false, problem: 'no-option', actual: Array.from(element.options).map((entry) => entry.textContent || '').join(' | ').slice(0, 200) };
      element.value = option.value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, delivery: 'applied', selected: option.textContent || option.value };
    }
    const previous = 'value' in element ? String(element.value ?? '') : '';
    setValue(action === 'type' ? previous + value : value);
    const now = 'value' in element ? String(element.value ?? '') : '';
    // A password's value never travels back, not even as "what the page actually holds": the caller
    // already has the words it sent, and the readback is the only place the page's version would leave
    // (C27-c). controlState stays because it is a verdict, not text (C18 needs it on every fill).
    if (element.type === 'password') return { ok: true, delivery: 'applied', controlState: now === (action === 'type' ? previous + value : value) ? 'verified' : 'unverified' };
    return { ok: true, delivery: 'applied', actual: now, controlState: now === (action === 'type' ? previous + value : value) ? 'verified' : 'unverified' };
  }
  if (action === 'press') {
    const key = ${lit(command.key ?? 'Enter')};
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    element.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    return { ok: true, delivery: 'dispatched' };
  }
  if (action === 'scroll') {
    const before = window.scrollY;
    const dy = ${lit(command.dy ?? 0)};
    if (element === document.documentElement || element === document.body) window.scrollBy(0, dy);
    else element.scrollTop += dy;
    return { ok: true, delivery: 'applied', scrolled: window.scrollY !== before };
  }
  return { ok: false, problem: 'unknown-action' };
})()
`

/** Whether one expectation holds right now. The caller polls this; the script never waits. */
export const expectScript = (query: ExpectQuery): string => `
(() => {
${RUNTIME}
  if (state.generation !== ${query.generation}) return { met: false, stale: true };
  const index = Number('${query.ref}'.replace(/^r/, ''));
  const element = state.elements[index];
  if (!(element instanceof Element) || !element.isConnected) return { met: false, removed: true };
  const wanted = ${lit(query.value)};
  const wantChecked = ${lit(query.checked)};
  const wantEnabled = ${lit(query.enabled)};
  const wantText = ${lit(query.text)};
  // Same rule as observe: a password field can be compared but never echoed (C27-b).
  const secret = element.tagName === 'INPUT' && element.type === 'password';
  if (wanted !== null && 'value' in element && String(element.value) !== String(wanted)) return secret ? { met: false } : { met: false, actual: String(element.value) };
  if (wantChecked !== null && Boolean(element.checked) !== wantChecked) return { met: false, actual: Boolean(element.checked) };
  if (wantEnabled !== null && Boolean(element.disabled) === wantEnabled) return { met: false, actual: !element.disabled ? 'enabled' : 'disabled' };
  if (wantText !== null && !text(element.textContent).includes(String(wantText))) return { met: false, actual: text(element.textContent).slice(0, 160) };
  if (secret) return { met: true };
  return { met: true, actual: wantText !== null ? text(element.textContent).slice(0, 160) : wanted ?? (wantChecked ?? undefined) };
})()
`
