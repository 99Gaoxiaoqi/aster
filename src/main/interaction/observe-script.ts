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
const rectOf = (element) => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
};
const viewportOf = () => ({ width: window.innerWidth || 0, height: window.innerHeight || 0 });
// 元素中心点（视口 CSS 像素），夹到 0：中心在视口外时拒绝，不猜。与 Kaze 的 resolve 同一算法。
const pointOf = (element) => {
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return { ok: false, problem: 'not-visible' };
  const x = Math.max(0, rect.left + rect.width / 2);
  const y = Math.max(0, rect.top + rect.height / 2);
  const viewport = viewportOf();
  if (x > viewport.width || y > viewport.height) return { ok: false, problem: 'outside-viewport' };
  return { ok: true, x, y, viewport };
};
const describeNode = (node) => {
  if (!node || !node.tagName) return '另一个元素';
  const tag = node.tagName.toLowerCase();
  const id = node.id ? '#' + node.id : '';
  const raw = typeof node.className === 'string' ? node.className.trim() : '';
  const cls = raw ? '.' + raw.split(/\\s+/).slice(0, 2).join('.') : '';
  const name = text(node.innerText || node.textContent || '').slice(0, 40);
  return tag + id + cls + (name ? ' "' + name + '"' : '');
};
// 命中判定：点落在目标或目标的后代上才算目标；别的元素在上面就是遮挡，名字带回去。
const hitTestOf = (element, x, y) => {
  const at = document.elementFromPoint(x, y);
  if (!at) return { kind: 'none', blocker: null };
  if (at === element || (typeof element.contains === 'function' && element.contains(at))) return { kind: 'target', blocker: null };
  return { kind: 'other', blocker: describeNode(at) };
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

/** Inputs where Chromium inserts text: `fill`/`type` go through `Input.insertText`. */
export const TEXT_INPUT_TYPES = ['text', 'search', 'url', 'tel', 'email', 'password', 'number'] as const

/**
 * Inputs with a segmented or picker-driven UI: inserting text does not set their value, so `fill` writes
 * it through the prototype setter instead (the same branch Playwright/Kaze take) and reports `method: 'dom'`.
 */
export const NON_TEXT_INPUT_TYPES = ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'] as const

export interface ActCommand {
  readonly generation: number
  readonly ref: string
  readonly action: 'click' | 'fill' | 'type' | 'press' | 'scroll' | 'select'
  readonly value?: string
  readonly key?: string
  readonly dy?: number
  /** click only: `'dom'` keeps `HTMLElement.click()`; absent/`'cdp'` is real mouse input. */
  readonly method?: 'cdp' | 'dom'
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
 * Resolve one reference for an action.
 *
 * Three outcomes live here, in one page call:
 *
 *   - **finished in the page** (`phase` absent): `scroll`, an explicit `method: 'dom'` click, a `<select>`
 *     option and the segmented date/color inputs. Those have no CDP input command that does the job, so
 *     they still run page JS and say so with `method: 'dom'`.
 *   - **refused** (`ok: false`): generation, removed, renamed, password, no-option, not-visible,
 *     not-enabled, not-editable, outside-viewport - each with its own `problem`.
 *   - **resolved** (`phase: 'resolved'`): the control passed validation, was scrolled into view, its box
 *     was measured and hit-tested. The caller sends the real input through CDP and checks the box is
 *     still (see `measureScript`) before it does.
 *
 * Why the page still computes the point: `elementFromPoint` is a page API and the coordinate space is the
 * page's CSS pixels. The caller re-reads the box over a short window before sending, which is what makes
 * a late layout shift a refusal rather than a click at a stale spot.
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
  const action = ${lit(command.action)};
  const method = ${lit(command.method ?? 'cdp')};
  if (action === 'scroll') {
    // 程序化滚动不是输入事件：仍走页面调用（与上一版一致），答案标 method:'dom'。
    const before = window.scrollY;
    const dy = ${lit(command.dy ?? 0)};
    if (element === document.documentElement || element === document.body) window.scrollBy(0, dy);
    else element.scrollTop += dy;
    return { ok: true, delivery: 'applied', method: 'dom', scrolled: window.scrollY !== before };
  }
  if (action === 'click' && method === 'dom') {
    // 显式 DOM 兜底：不发任何鼠标事件（element.click() 产生的 click 是 isTrusted:false 的合成事件）。
    element.click();
    return { ok: true, delivery: 'dispatched', method: 'dom' };
  }
  if (!visible(element)) return { ok: false, problem: 'not-visible' };
  if (element.disabled === true) return { ok: false, problem: 'not-enabled' };
  if (action === 'fill' || action === 'type' || action === 'select') {
    // The main process decides this before dispatch; the page is only told whether it may proceed. The
    // user's words never travel into the page (C16), and the boolean is per call, never cached.
    const mayFillSecret = ${allowPassword ? 'true' : 'false'};
    if (element.type === 'password' && !mayFillSecret) return { ok: false, problem: 'password' };
    if (action === 'select' && element.tagName !== 'SELECT') return { ok: false, problem: 'not-a-select' };
    const value = ${lit(command.value ?? '')};
    if (element.tagName === 'SELECT') {
      if (action === 'type') return { ok: false, problem: 'not-editable' };
      // <select> 的原生下拉是 OS 弹层，CDP 没有选 option 的输入命令：这里仍走页面 JS（value + input/change），
      // 答案里 method:'dom' 写明（Kaze 也走注入的 selectOptions）。
      const wanted = value.trim().toLowerCase();
      const option = Array.from(element.options).find((entry) => (entry.value || '').toLowerCase() === wanted || (entry.textContent || '').trim().toLowerCase() === wanted);
      if (!option) return { ok: false, problem: 'no-option', actual: Array.from(element.options).map((entry) => entry.textContent || '').join(' | ').slice(0, 200) };
      element.value = option.value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, delivery: 'applied', method: 'dom', selected: option.textContent || option.value };
    }
    const earlyTag = element.tagName;
    const earlyType = earlyTag === 'INPUT' ? String(element.type || 'text').toLowerCase() : '';
    if (action === 'fill' && earlyTag === 'INPUT' && ${lit(NON_TEXT_INPUT_TYPES)}.includes(earlyType)) {
      // date/time/color/range 在 Chromium 里是分段/选择器控件，insertText 不会设置 value（Playwright/Kaze
      // 走同一条分支）。明确走 JS 写值，答案标 method:'dom'。
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value');
      if (descriptor && descriptor.set) descriptor.set.call(element, value);
      else element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      const now = String(element.value ?? '');
      if (now === value) return { ok: true, delivery: 'applied', method: 'dom', actual: now, controlState: 'verified' };
      return { ok: true, delivery: 'applied', method: 'dom', actual: now, controlState: 'unverified' };
    }
  }
  const tag = element.tagName;
  const inputType = tag === 'INPUT' ? String(element.type || 'text').toLowerCase() : '';
  const contentEditable = element.isContentEditable === true || element.getAttribute('contenteditable') === '' || element.getAttribute('contenteditable') === 'true';
  const textControl = tag === 'TEXTAREA' || (tag === 'INPUT' && ${lit(TEXT_INPUT_TYPES)}.includes(inputType));
  const editable = contentEditable || textControl;
  const secret = tag === 'INPUT' && inputType === 'password';
  const value = ${lit(command.value ?? '')};
  if ((action === 'fill' || action === 'type') && (!editable || element.readOnly === true)) return { ok: false, problem: 'not-editable' };
  let chosen = null;
  for (const block of ['center', 'end', 'start']) {
    try { element.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' }); } catch {}
    const spot = pointOf(element);
    if (!spot.ok) { chosen = { ok: false, problem: spot.problem }; break; }
    const hit = hitTestOf(element, spot.x, spot.y);
    chosen = { ok: true, x: spot.x, y: spot.y, box: rectOf(element), viewport: spot.viewport, hit };
    if (hit.kind === 'target') break;
  }
  if (!chosen.ok) return { ok: false, problem: chosen.problem };
  if (action === 'click' || action === 'fill' || action === 'type' || action === 'press') {
    if (action === 'fill' || action === 'type') {
      const previous = contentEditable ? String(element.textContent ?? '') : String(element.value ?? '');
      // expected 留在隔离世界：readback 拿它比 controlState，密码框的旧值/新值都不回传。
      state.pending = {
        ref: '${command.ref}',
        generation: state.generation,
        expected: action === 'type' ? previous + value : value,
        secret: secret
      };
      try { element.focus({ preventScroll: true }); } catch { try { element.focus(); } catch {} }
      if (action === 'fill') {
        if (contentEditable) {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } else if (typeof element.select === 'function') {
          try { element.select(); } catch {}
        }
      } else if (contentEditable) {
        const range = document.createRange();
        range.selectNodeContents(element);
        range.collapse(false);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        try {
          const length = String(element.value ?? '').length;
          if (typeof element.setSelectionRange === 'function') element.setSelectionRange(length, length);
        } catch {}
      }
    } else if (action === 'press') {
      try { element.focus({ preventScroll: true }); } catch { try { element.focus(); } catch {} }
    }
    return { ok: true, phase: 'resolved', x: chosen.x, y: chosen.y, box: chosen.box, viewport: chosen.viewport, hit: chosen.hit, tag: tag.toLowerCase(), inputType: inputType, editable: editable, secret: secret };
  }
  return { ok: false, problem: 'unknown-action' };
})()
`

/** What `measureScript` re-reads while the caller waits for the box to stop moving. */
export interface MeasureQuery {
  readonly generation: number
  readonly ref: string
}

/**
 * Re-measure after the short stability wait: same element, current box, current point, current hit test.
 *
 * No scroll: if the page moved the element after the first reading, the second says where it is now; the
 * caller only sends input once two readings agree (or the 700 ms budget is spent).
 */
export const measureScript = (query: MeasureQuery): string => `
(() => {
${RUNTIME}
  if (state.generation !== ${query.generation}) return { ok: false, problem: 'generation' };
  const index = Number('${query.ref}'.replace(/^r/, ''));
  const element = state.elements[index];
  if (!(element instanceof Element) || !element.isConnected) return { ok: false, problem: 'removed' };
  if (!visible(element)) return { ok: false, problem: 'not-visible' };
  const spot = pointOf(element);
  if (!spot.ok) return { ok: false, problem: spot.problem };
  const hit = hitTestOf(element, spot.x, spot.y);
  return { ok: true, phase: 'measured', x: spot.x, y: spot.y, box: rectOf(element), viewport: spot.viewport, hit };
})()
`

/** Read back after the input went in. `expected` was recorded in `state.pending` by `actScript`. */
export interface ReadbackQuery {
  readonly generation: number
  readonly ref: string
}

/**
 * Read what the control holds now and answer `controlState`.
 *
 * A password's value never travels back, not even as "what the page actually holds": the caller already
 * has the words it sent, and the readback is the only place the page's version would leave (C27-c).
 * `controlState` stays because it is a verdict, not text (C18 needs it on every fill).
 */
export const readbackScript = (query: ReadbackQuery): string => `
(() => {
${RUNTIME}
  const pending = state.pending;
  if (!pending || pending.ref !== '${query.ref}' || pending.generation !== ${query.generation}) return { ok: false, problem: 'generation' };
  const index = Number('${query.ref}'.replace(/^r/, ''));
  const element = state.elements[index];
  if (!(element instanceof Element) || !element.isConnected) return { ok: false, problem: 'removed' };
  const contentEditable = element.isContentEditable === true || element.getAttribute('contenteditable') === '' || element.getAttribute('contenteditable') === 'true';
  const now = contentEditable ? String(element.textContent ?? '') : ('value' in element ? String(element.value ?? '') : '');
  const verified = now === pending.expected;
  const secret = pending.secret === true;
  state.pending = null;
  if (secret) return { ok: true, controlState: verified ? 'verified' : 'unverified' };
  return { ok: true, actual: now, controlState: verified ? 'verified' : 'unverified' };
})()
`

/** Capture-phase listeners that prove a real pointerdown/mousedown reached the document. */
export const armClickProbeScript = (): string => `
(() => {
  const key = '__asterClickProbe';
  const prior = globalThis[key];
  if (prior && typeof prior.stop === 'function') prior.stop();
  const probe = { hits: 0, stop: null };
  const on = () => { probe.hits += 1; };
  document.addEventListener('pointerdown', on, true);
  document.addEventListener('mousedown', on, true);
  probe.stop = () => {
    document.removeEventListener('pointerdown', on, true);
    document.removeEventListener('mousedown', on, true);
  };
  globalThis[key] = probe;
  return { ok: true };
})()
`

/** Read the probe and remove its listeners (both are always removed, hit or not). */
export const readClickProbeScript = (): string => `
(() => {
  const key = '__asterClickProbe';
  const probe = globalThis[key];
  if (!probe) return { hit: false };
  const hit = probe.hits > 0;
  if (typeof probe.stop === 'function') probe.stop();
  delete globalThis[key];
  return { hit };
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
