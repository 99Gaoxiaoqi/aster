/**
 * Learning a site's own search: the template that lets the address bar offer "search this site".
 *
 * Two sources exist, and they are not equally reliable:
 *
 *   OpenSearch   `<link rel="search" type="application/opensearchdescription+xml" href="…">` points at an
 *                XML document holding the real template. The link proves the site *has* one; the template
 *                only arrives after fetching that document. So the link is reported separately rather than
 *                pretended into a template.
 *
 *   A form      A single text box that submits with GET is the search box in practice, template and all.
 *
 * The input here is a description of a page, not a live DOM, so this file stays testable and runs on either
 * side of the process boundary. Whoever probes the page (in the isolated world) hands over links and forms.
 *
 * The refusals matter more than the matches: a learned template is stored and offered on every future visit,
 * so one learned from a login form or a `javascript:` action would follow the user around forever.
 */

export interface PageLink {
  rel: string
  type: string
  href: string
}

export interface PageInput {
  type: string
  name: string
}

export interface PageForm {
  method: string
  action: string
  inputs: PageInput[]
}

export interface PageProbe {
  links: PageLink[]
  forms: PageForm[]
}

export interface SearchTemplate {
  /** Absolute http(s) URL containing `{searchTerms}`. */
  url: string
  param: string
  source: 'form' | 'opensearch'
  /** True when the template posts to another origin - worth showing the user before offering it. */
  crossOrigin: boolean
}

export const SEARCH_PLACEHOLDER = '{searchTerms}'

/** Caps on what a page may hand back. A page can return any number of forms; a thousand of them is a
 *  slow main process rather than a search box. */
export const MAX_LINKS = 200
export const MAX_FORMS = 200
export const MAX_INPUTS_PER_FORM = 50

/**
 * A string or the empty string.
 *
 * Every field below arrives from JavaScript running in a page, which is not bound by this file's types:
 * `{ method: null }` is a shape the probe can genuinely receive. Reading it as a string would throw inside
 * the probe and take the whole feature down with no message - the failure mode this codebase keeps meeting.
 */
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/**
 * Turn whatever the page returned into a PageProbe, dropping anything of the wrong type.
 *
 * Call this at the boundary (the probe channel), not in the page: the page is exactly the part we do not
 * trust, so it must not be the part that promises the shape.
 */
export const sanitizeProbe = (raw: unknown): PageProbe => {
  const root = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>

  const links = asArray(root.links)
    .slice(0, MAX_LINKS)
    .map((entry) => {
      const link = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
      return { rel: str(link.rel), type: str(link.type), href: str(link.href) }
    })

  const forms = asArray(root.forms)
    .slice(0, MAX_FORMS)
    .map((entry) => {
      const form = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
      const inputs = asArray(form.inputs)
        .slice(0, MAX_INPUTS_PER_FORM)
        .map((candidate) => {
          const input = (typeof candidate === 'object' && candidate !== null ? candidate : {}) as Record<string, unknown>
          return { type: str(input.type), name: str(input.name) }
        })
      return { method: str(form.method), action: str(form.action), inputs }
    })

  return { links, forms }
}

/** Inputs that make a form something other than a search box. */
const NON_TEXT_TYPES = new Set(['submit', 'button', 'image', 'reset', 'file'])

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * An absolute http(s) URL with no fragment, or null.
 *
 * `javascript:` and `data:` are refused rather than filtered: a stored template built from either would run
 * code the next time the user searches, and stripping the scheme would turn that into a broken URL instead
 * of an honest refusal.
 */
export const absoluteUrl = (href: string, base: string): string | null => {
  const trimmed = str(href).trim()
  if (trimmed === '') return null
  let resolved: URL
  try {
    resolved = new URL(trimmed, base)
  } catch {
    return null
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
  resolved.hash = ''
  return resolved.toString()
}

/** The href of an OpenSearch description, if the page advertises one. */
export const opensearchDescriptionHref = (probe: PageProbe, pageUrl: string): string | null => {
  // Sanitise at the entry rather than trusting the caller: the probe is page data, and the iteratee below
  // calls methods on every entry. Doing it here makes the guard impossible to forget.
  const safe = sanitizeProbe(probe)
  for (const link of safe.links) {
    const rel = str(link.rel).toLowerCase()
    const type = str(link.type).toLowerCase()
    if (!rel.split(/\s+/).includes('search')) continue
    if (!type.includes('opensearchdescription')) continue
    const href = absoluteUrl(link.href, pageUrl)
    if (href !== null) return href
  }
  return null
}

interface Candidate {
  template: SearchTemplate
}

/**
 * The search box of a page, or null.
 *
 * Refusals, each for a reason that would otherwise produce a plausible wrong answer:
 *   - POST forms: the query is not in the URL, so there is nothing to store.
 *   - a password field: this is a login form, and offering it as search would send queries to a login page.
 *   - zero or two text boxes: one is a search box, two is ambiguous and guessing picks the wrong one.
 */
export const learnSearchTemplate = (probe: PageProbe, pageUrl: string): SearchTemplate | null => {
  const pageOrigin = originOf(pageUrl)
  const candidates: Candidate[] = []
  const safe = sanitizeProbe(probe)

  for (const form of safe.forms) {
    const method = str(form.method).trim().toLowerCase()
    if (method !== '' && method !== 'get') continue

    if (form.inputs.some((input) => str(input.type).toLowerCase() === 'password')) continue

    const textInputs = form.inputs.filter((input) => {
      const type = str(input.type).toLowerCase()
      if (NON_TEXT_TYPES.has(type)) return false
      if (type === 'hidden') return false
      return type === '' || type === 'text' || type === 'search'
    })
    if (textInputs.length !== 1) continue
    const onlyText = textInputs[0]
    if (onlyText === undefined) continue
    const param = str(onlyText.name).trim()
    if (param === '') continue

    // An empty action submits to the current URL, query string and all - strip it, or the site's own
    // parameters end up baked into the stored template.
    const base = str(form.action).trim() === '' ? stripQuery(pageUrl) : str(form.action)
    const url = absoluteUrl(base, pageUrl)
    if (url === null) continue

    candidates.push({
      template: {
        url: withTerms(url, param),
        param,
        source: 'form',
        crossOrigin: pageOrigin !== null && originOf(url) !== pageOrigin
      }
    })
  }

  if (candidates.length === 0) return null
  // Same-origin first: a form that posts elsewhere is usually a reseller or an embedded widget, not the site.
  const sameOrigin = candidates.find((candidate) => !candidate.template.crossOrigin)
  const chosen = sameOrigin ?? candidates[0]
  return chosen === undefined ? null : chosen.template
}

const stripQuery = (url: string): string => {
  try {
    const parsed = new URL(url)
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return url
  }
}

/**
 * A template with the placeholder in place of the parameter's value, or the URL unchanged.
 *
 * The placeholder has to survive as a literal: `URL` re-encoding would turn `{` into `%7B`, and a stored
 * template full of percent signs is one the user cannot read and we cannot debug.
 */
const withTerms = (url: string, param: string): string => {
  const encoded = SEARCH_PLACEHOLDER
  try {
    const parsed = new URL(url)
    parsed.searchParams.set(param, encoded)
    return decodeURIComponent(parsed.toString())
  } catch {
    return url
  }
}

/** Substitute a query into a template, encoding it once. */
export const fillTemplate = (template: SearchTemplate, query: string): string => {
  return template.url.split(SEARCH_PLACEHOLDER).join(encodeURIComponent(query))
}

/**
 * The template inside an OpenSearch description document.
 *
 * Hand-parsed because the shape is fixed and tiny: a `<Url>` element with `type="text/html"` and a
 * `template` attribute containing `{searchTerms}`. A full XML parser is not worth its weight for this, but
 * the attribute may be single- or double-quoted and the element may span lines.
 */
export const templateFromOpensearch = (xml: string, base: string): SearchTemplate | null => {
  const urls = xml.match(/<Url\b[^>]*>/gi) ?? []
  for (const tag of urls) {
    if (!/type\s*=\s*["']text\/html["']/i.test(tag)) continue
    const match = tag.match(/template\s*=\s*(["'])([\s\S]*?)\1/i)
    if (match === null) continue
    const captured = match[2]
    if (captured === undefined) continue
    const raw = captured.replace(/&amp;/g, '&').trim()
    if (!raw.includes(SEARCH_PLACEHOLDER)) continue
    const withBase = absoluteUrl(raw.split(SEARCH_PLACEHOLDER).join('%7BsearchTerms%7D'), base)
    if (withBase === null) continue
    const url = withBase.split('%7BsearchTerms%7D').join(SEARCH_PLACEHOLDER)
    return { url, param: 'q', source: 'opensearch', crossOrigin: originOf(url) !== originOf(base) }
  }
  return null
}

/**
 * The template to offer for a page: OpenSearch wins when both exist.
 *
 * A site that publishes an OpenSearch description has stated how it wants to be searched; a form is what we
 * inferred. When the description cannot be fetched, the form remains - which is why the two are separate.
 */
export const chooseTemplate = (
  probe: PageProbe,
  pageUrl: string,
  opensearchXml: string | null
): SearchTemplate | null => {
  if (opensearchXml !== null) {
    const fromXml = templateFromOpensearch(opensearchXml, pageUrl)
    if (fromXml !== null) return fromXml
  }
  return learnSearchTemplate(probe, pageUrl)
}
