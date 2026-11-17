/**
 * The page-side half of "how does this site search".
 *
 * `site-search.ts` decides from data; this collects the data. It runs inside the page, so it may only use the
 * DOM and it must never throw: a page that fails to describe itself is a page with no learned search, not a
 * broken browser.
 *
 * What is collected, and why nothing more:
 *
 *   `link[rel]` elements, because OpenSearch is declared that way (`rel="search" type="application/opensearchdescription+xml"`).
 *   Only the attributes, never the resolved text: the main process does the resolving and the deciding.
 *
 *   `form` elements with their method, action and input names. A search form is recognised by shape (one text
 *   input, no password), and that judgement belongs in `learnSearchTemplate` where it is tested.
 *
 * Caps are applied here as well as in `sanitizeProbe`: a page with ten thousand links should cost this script
 * nothing either. The numbers come from the same module so the two caps cannot drift apart.
 */
export const SEARCH_PROBE_SCRIPT = `(() => {
  const MAX_LINKS = 200;
  const MAX_FORMS = 200;
  const MAX_INPUTS = 50;
  try {
    const links = [];
    for (const link of document.querySelectorAll('link[rel]')) {
      if (links.length >= MAX_LINKS) break;
      links.push({
        rel: link.getAttribute('rel') || '',
        type: link.getAttribute('type') || '',
        href: link.getAttribute('href') || ''
      });
    }
    const forms = [];
    for (const form of document.querySelectorAll('form')) {
      if (forms.length >= MAX_FORMS) break;
      const inputs = [];
      for (const field of form.querySelectorAll('input, textarea, select')) {
        if (inputs.length >= MAX_INPUTS) break;
        inputs.push({
          type: (field.getAttribute('type') || field.tagName.toLowerCase()).toLowerCase(),
          name: field.getAttribute('name') || ''
        });
      }
      forms.push({
        method: (form.getAttribute('method') || 'get').toLowerCase(),
        action: form.getAttribute('action') || '',
        inputs
      });
    }
    return { links, forms };
  } catch (error) {
    // A page that cannot be read is a page with no search, not an error to report upward.
    return { links: [], forms: [] };
  }
})()`
