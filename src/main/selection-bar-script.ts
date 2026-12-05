/**
 * The in-page half of the selection bar.
 *
 * The page is a native `WebContentsView`, so our DOM cannot draw over it: the bar has to live inside the page. That
 * brings three risks and this file is written around them.
 *
 *   **Isolation.** The script is meant to be evaluated in the preload's isolated world, where `ipcRenderer` exists and
 *   the page's own JavaScript cannot see or modify it. It is not meant for the page's main world; a bar the page can
 *   reach is a bar the page can read.
 *
 *   **What it sends back.** Only the selected text and the selection rectangle. Never the page's text, never the
 *   document title, never a URL. The person chose to act on that selection; everything else is not ours to move.
 *
 *   **A bar that fails is a bar that is absent.** If the stylesheet is blocked, the element cannot be inserted, or the
 *   geometry is unusable, the correct outcome is nothing on screen. A half-drawn bar over somebody's page reads as
 *   "this site is broken".
 *
 * The placement arithmetic is **not** in this script: main computes it with `selection-bar-model.ts` and sends a
 * position. One implementation, one set of tests, no chance of the two drifting.
 */

/**
 * The bar's own colours.
 *
 * They cannot be design tokens: the bar is drawn inside the page, in a closed shadow root, where none of our CSS
 * variables exist. Carrying the literal colours here is what lets it look like the app rather than inherit the page's
 * palette.
 */
const BAR_BACKGROUND = '#1c1c1ef5' // colour-literal:ok #1c1c1ef5 the in-page bar cannot read our tokens, 96% alpha
const BAR_TEXT = '#fff' // colour-literal:ok #fff same reason: no token reaches into the page
const BAR_SHADOW = '#00000059' // colour-literal:ok #00000059 same reason, 35% alpha

/** The name the injected script installs, and the one main calls afterwards. Kept here so both sides agree. */
export const SELECTION_BAR_GLOBAL = '__asterSelectionBar'

/**
 * The installer. Idempotent: evaluating it twice must not add a second pair of listeners, because that would report
 * every selection twice and draw two bars.
 *
 * It draws into a closed-ish shadow root so the page's stylesheets cannot restyle it and its own styles cannot leak
 * out. `position: fixed` is used with coordinates from main, which already clamped them to the viewport.
 */
export const selectionBarInstallScript = (): string => `(() => {
  if (window['${SELECTION_BAR_GLOBAL}']) return;
  if (typeof document === 'undefined' || document.body === null) return;

  const host = document.createElement('div');
  host.setAttribute('data-aster', 'selection-bar');
  host.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;width:0;height:0;';
  let root;
  try {
    root = host.attachShadow({ mode: 'closed' });
  } catch (_) {
    return; // No shadow DOM: do not draw an unstyled bar into the page.
  }
  const bar = document.createElement('div');
  // These are interpolated, not concatenated: the whole installer is one template literal, so a bare BAR_BACKGROUND
  // inside it would be text rather than a reference - the constants would look unused and the bar would be colourless.
  bar.style.cssText = 'display:none;position:fixed;display:none;gap:4px;padding:4px;border-radius:8px;' +
    'background:${BAR_BACKGROUND};box-shadow:0 6px 20px ${BAR_SHADOW};font:12px system-ui;color:${BAR_TEXT};';
  root.appendChild(bar);
  document.documentElement.appendChild(host);

  // If a strict CSP stripped the inline styles, the bar would sit in the page as an unstyled stack of words - the
  // half-drawn failure this file exists to avoid. One computed-style check decides it, and a bar that cannot be
  // styled is removed rather than left looking broken.
  try {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed';
    root.appendChild(probe);
    const styled = window.getComputedStyle(probe).position === 'fixed';
    root.removeChild(probe);
    if (!styled) {
      host.remove();
      return;
    }
  } catch (_) {
    host.remove();
    return;
  }

  let last = null;
  /**
   * What the bar is currently about: the text, its box, and how to put text back there.
   *
   * Kept apart from "last" because "clear" runs when somebody presses a bar button, and the card's
   * Apply button arrives later - after the selection is gone. "last" is only the "did this change"
   * marker for the message stream; "pick" is the instruction the write is applied through.
   */
  let pick = null;

  const clear = () => {
    bar.style.display = 'none';
    bar.textContent = '';
    last = null;
  };

  const editableOf = (node) => {
    if (!node || !node.nodeType) return null;
    const element = node.nodeType === 1 ? node : node.parentElement;
    if (!element || typeof element.closest !== 'function') return null;
    const field = element.closest('input, textarea, [contenteditable]');
    if (!field) return null;
    const tag = String(field.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      return { field, kind: tag, password: tag === 'input' && field.type === 'password' };
    }
    return { field, kind: 'contenteditable', password: false };
  };

  const report = () => {
    try {
      const active = document.activeElement;
      const activeTag = active && active.tagName ? String(active.tagName).toLowerCase() : '';
      // A password field has no bar. Its selection is not read, not reported, and therefore cannot
      // become the text a model rewrites or a write targets.
      if (activeTag === 'input' && active.type === 'password') {
        pick = null;
        if (last === null) return;
        last = null;
        window.postMessage({ source: 'aster-selection', kind: 'clear' }, '*');
        return;
      }
      if ((activeTag === 'input' || activeTag === 'textarea') && typeof active.selectionStart === 'number') {
        const start = active.selectionStart;
        const end = active.selectionEnd;
        if (end > start) {
          const text = String(active.value || '').slice(start, end);
          if (text.trim().length > 1) {
            const rect = active.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              last = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
              pick = { text, rect: last, start, end, field: active, range: null, target: { kind: activeTag, password: false } };
              window.postMessage({ source: 'aster-selection', kind: 'select', text, rect: last, target: pick.target }, '*');
              return;
            }
          }
        }
      }
      const selection = window.getSelection();
      const text = selection === null ? '' : String(selection);
      if (selection === null || selection.rangeCount === 0 || text.trim().length <= 1) {
        if (last === null) return;
        last = null;
        window.postMessage({ source: 'aster-selection', kind: 'clear' }, '*');
        return;
      }
      const range = selection.getRangeAt(0).cloneRange();
      const rect = range.getBoundingClientRect();
      if (!(rect.width > 0) || !(rect.height > 0)) return;
      const editable = editableOf(selection.anchorNode);
      last = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      pick = {
        text,
        rect: last,
        start: null,
        end: null,
        field: editable === null ? null : editable.field,
        range,
        target: { kind: editable === null ? 'other' : 'contenteditable', password: false }
      };
      window.postMessage({ source: 'aster-selection', kind: 'select', text, rect: last, target: pick.target }, '*');
    } catch (_) {
      // An exception here means the page's selection cannot be read. Say nothing rather than guess.
    }
  };

  document.addEventListener('selectionchange', report, true);
  window.addEventListener('mouseup', report, true);
  window.addEventListener('keyup', report, true);
  window.addEventListener('scroll', report, true);
  window.addEventListener('resize', report, true);

  // Main hands back a position and the buttons it wants. The relay in the preload forwards these
  // messages into this world; a message from the page itself is not ours and is ignored.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'aster-selection') return;
    if (data.kind === 'clear') { clear(); return; }
    if (data.kind !== 'place') return;
    if (typeof data.x !== 'number' || typeof data.y !== 'number') return;
    const barApi = window['${SELECTION_BAR_GLOBAL}'];
    if (barApi) barApi.show({ left: data.x, top: data.y }, Array.isArray(data.actions) ? data.actions : []);
  });

  window['${SELECTION_BAR_GLOBAL}'] = {
    /** Show the bar at a position main already computed. Unknown labels are skipped rather than drawn blank. */
    show(position, actions) {
      try {
        bar.textContent = '';
        for (const action of actions) {
          if (typeof action.label !== 'string' || action.label === '') continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = action.label;
          if (typeof action.title === 'string' && action.title !== '') button.title = action.title;
          button.style.cssText = 'all:unset;cursor:pointer;padding:4px 8px;border-radius:6px;';
          button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const payload = { source: 'aster-selection', kind: 'action', action: action.id, text: action.text };
            // The card needs the box the bar was drawn over; the caret may be somewhere else by the
            // time the model answers, and a click on the bar itself can collapse the selection.
            if (pick !== null) {
              payload.rect = pick.rect;
              payload.target = pick.target;
            }
            window.postMessage(payload, '*');
            clear();
          });
          bar.appendChild(button);
        }
        if (bar.childElementCount === 0) return; // Nothing to show is shown as nothing.
        bar.style.left = position.left + 'px';
        bar.style.top = position.top + 'px';
        bar.style.display = 'flex';
      } catch (_) {
        clear();
      }
    },
    /**
     * Put rewritten text back where the bar was drawn.
     *
     * The page repeats the password and target checks rather than trusting main: the card can be open
     * while somebody clicks into a different field, so the instruction and the page can disagree.
     * execCommand("insertText") is what keeps this on the undo stack - the person can press Ctrl+Z
     * and get their own sentence back, which a field.value assignment would not allow.
     */
    apply(mode, text) {
      if (mode !== 'replace' && mode !== 'insert' && mode !== 'after') return 'bad-mode';
      const saved = pick;
      if (saved === null) return 'no-target';
      if (saved.target && saved.target.password) return 'password';
      try {
        if (saved.field && (saved.target.kind === 'input' || saved.target.kind === 'textarea')) {
          const field = saved.field;
          if (!field.isConnected) return 'no-target';
          field.focus();
          const length = String(field.value || '').length;
          const start = Math.max(0, Math.min(saved.start, saved.end, length));
          const end = Math.max(0, Math.min(Math.max(saved.start, saved.end), length));
          if (mode === 'replace') field.setSelectionRange(start, end);
          else if (mode === 'insert') field.setSelectionRange(start, start);
          else field.setSelectionRange(end, end);
          return document.execCommand('insertText', false, String(text)) ? 'ok' : 'exec-failed';
        }
        if (saved.target.kind === 'contenteditable' && saved.range !== null) {
          if (saved.field && saved.field.focus) saved.field.focus();
          const selection = window.getSelection();
          if (selection === null) return 'no-target';
          const range = saved.range.cloneRange();
          if (mode === 'insert') range.collapse(true);
          else if (mode === 'after') range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
          return document.execCommand('insertText', false, String(text)) ? 'ok' : 'exec-failed';
        }
        return 'no-target';
      } catch (_) {
        return 'exec-failed';
      }
    },
    hide: clear
  };
})()`

/**
 * Move or hide the bar that `selectionBarInstallScript` installed.
 *
 * `position === null` hides it. Kept as a separate script so main can update the bar without re-running the installer
 * (which would be idempotent but wasteful on every selection change).
 */
export const selectionBarShowScript = (
  position: { top: number; left: number } | null,
  actions: ReadonlyArray<{ id: string; label: string; text: string }>
): string => {
  if (position === null) return `(() => { const b = window['${SELECTION_BAR_GLOBAL}']; if (b) b.hide(); })()`
  return `(() => { const b = window['${SELECTION_BAR_GLOBAL}']; if (!b) return; b.show(${JSON.stringify(position)}, ${JSON.stringify(
    actions
  )}); })()`
}

/**
 * Apply rewritten text through the bar's page half.
 *
 * The answer is one of the page's own words (`ok`, `password`, `no-target`, `exec-failed`, `bad-mode`),
 * which main turns into a sentence for the card. A missing bar means the page navigated since the
 * selection was made, and `no-target` is the honest answer then too.
 */
export const selectionBarWriteScript = (mode: string, text: string): string =>
  `(() => { const b = window['${SELECTION_BAR_GLOBAL}']; return b ? b.apply(${JSON.stringify(mode)}, ${JSON.stringify(
    text
  )}) : 'no-target'; })()`
