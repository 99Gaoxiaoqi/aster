/**
 * Does this page hold something the person typed and has not submitted?
 *
 * A tab with unsent input is the one case where sleeping it destroys work nobody can recover: the text is in
 * a field, not in a file, and reloading the page is what "wake" does. The sweep therefore asks the page
 * rather than guessing, and this file holds the question so it can be answered in a test.
 *
 * Three ways the answer must be "no", and all three are the same trap - markup that looks like input:
 *
 *   An empty field. `value` is `''`, which is not a typed value.
 *   A field whose only content is a placeholder. The placeholder lives in an attribute, never in `value`,
 *     which is exactly why a probe that reads `placeholder` would keep a tab alive forever.
 *   A field the page itself filled and then cleared. `value` is empty again, and the person is unaffected.
 *
 * And one way it must be "no" although the field has text: a *prefilled* value equal to `defaultValue` is
 * markup, not typing. A search box with "Search…" already in its value is not someone's work.
 *
 * Field types that never carry typing are skipped before anything is read: a checkbox's `value` is `"on"`,
 * a hidden field carries CSRF tokens, and a submit button's value is its label.
 *
 * Exported as source text because it runs inside the page, and as `inputProbeHolds` so tests can run it
 * against a stand-in document without a browser.
 */

export const INPUT_PROBE = `(() => {
  const fields = document.querySelectorAll('input, textarea, [contenteditable="true"]');
  for (const field of fields) {
    if (field.tagName === 'INPUT') {
      const type = (field.type || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(type)) continue;
    }
    const value = field.tagName === 'INPUT' || field.tagName === 'TEXTAREA' ? field.value : field.innerText;
    if (typeof value !== 'string' || value.trim() === '') continue;
    if (value === field.defaultValue) continue;
    return true;
  }
  return false;
})()`

/**
 * The same question, against any document-shaped object.
 *
 * Used by the tests and nothing else: the shipped path evaluates `INPUT_PROBE` inside the page, where a real
 * document exists. Keeping a second implementation is a risk, so this one is built from the same source
 * string rather than written twice.
 */
export const inputProbeHolds = (document: unknown): boolean => {
  const run = new Function('document', `return ${INPUT_PROBE}`) as (target: unknown) => boolean
  return run(document) === true
}
