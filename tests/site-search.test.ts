/**
 * @kind regression
 *
 * What a page can teach us about its own search box. Every refusal here exists because the alternative is a
 * stored template that follows the user to every future visit: a login form offered as search, a
 * `javascript:` action that runs on the next query, or a two-box form guessed wrong.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  absoluteUrl,
  chooseTemplate,
  fillTemplate,
  learnSearchTemplate,
  opensearchDescriptionHref,
  sanitizeProbe,
  templateFromOpensearch,
  type PageProbe
} from '../src/main/site-search.js'

const probe = (parts: Partial<PageProbe>): PageProbe => ({ links: [], forms: [], ...parts })

test('a single text box on a GET form becomes a template with the placeholder in the query', () => {
  const found = learnSearchTemplate(
    probe({
      forms: [{ method: 'get', action: '/search', inputs: [{ type: 'text', name: 'q' }] }]
    }),
    'https://example.com/page'
  )
  assert.equal(found?.url, 'https://example.com/search?q={searchTerms}')
  assert.equal(found?.param, 'q')
  assert.equal(found?.crossOrigin, false)
})

test('a POST search box is refused, because the query never reaches the URL', () => {
  const found = learnSearchTemplate(
    probe({ forms: [{ method: 'POST', action: '/search', inputs: [{ type: 'text', name: 'q' }] }] }),
    'https://example.com/'
  )
  assert.equal(found, null)
})

test('a form with a password field is a login form, not a search box', () => {
  const found = learnSearchTemplate(
    probe({
      forms: [
        {
          method: 'get',
          action: '/login',
          inputs: [
            { type: 'text', name: 'user' },
            { type: 'password', name: 'pass' }
          ]
        }
      ]
    }),
    'https://example.com/'
  )
  assert.equal(found, null, 'offering a login form as search sends queries to a login page')
})

test('two text boxes are ambiguous and refused rather than guessed', () => {
  const found = learnSearchTemplate(
    probe({
      forms: [
        {
          method: 'get',
          action: '/search',
          inputs: [
            { type: 'text', name: 'from' },
            { type: 'text', name: 'to' }
          ]
        }
      ]
    }),
    'https://example.com/'
  )
  assert.equal(found, null)
})

test('hidden and submit inputs do not count as the search box', () => {
  const found = learnSearchTemplate(
    probe({
      forms: [
        {
          method: 'get',
          action: '/s',
          inputs: [
            { type: 'hidden', name: 'tbm' },
            { type: 'search', name: 'q' },
            { type: 'submit', name: 'go' }
          ]
        }
      ]
    }),
    'https://example.com/'
  )
  assert.equal(found?.param, 'q')
})

test('an empty action submits to this page, and the site parameters are not baked in', () => {
  const found = learnSearchTemplate(
    probe({ forms: [{ method: '', action: '', inputs: [{ type: 'text', name: 'q' }] }] }),
    'https://example.com/list?sort=new&page=2'
  )
  assert.equal(found?.url, 'https://example.com/list?q={searchTerms}')
})

test('a javascript: or data: action is refused instead of stripped', () => {
  for (const action of ['javascript:alert(1)', 'data:text/html,x']) {
    const found = learnSearchTemplate(
      probe({ forms: [{ method: 'get', action, inputs: [{ type: 'text', name: 'q' }] }] }),
      'https://example.com/'
    )
    assert.equal(found, null, `${action} must not become a stored template`)
  }
})

test('a fragment is dropped, because it is not part of the query', () => {
  assert.equal(absoluteUrl('/search#results', 'https://example.com/'), 'https://example.com/search')
})

test('same-origin is preferred when a page carries an embedded widget that also searches', () => {
  const found = learnSearchTemplate(
    probe({
      forms: [
        { method: 'get', action: 'https://widget.other.test/s', inputs: [{ type: 'text', name: 'q' }] },
        { method: 'get', action: '/search', inputs: [{ type: 'text', name: 'q' }] }
      ]
    }),
    'https://example.com/'
  )
  assert.equal(found?.url, 'https://example.com/search?q={searchTerms}')
  assert.equal(found?.crossOrigin, false)
})

test('a cross-origin-only form is still returned, but marked', () => {
  const found = learnSearchTemplate(
    probe({ forms: [{ method: 'get', action: 'https://search.partner.test/find', inputs: [{ type: 'text', name: 'q' }] }] }),
    'https://example.com/'
  )
  assert.equal(found?.crossOrigin, true, 'the user should be told before a query leaves the site')
})

test('the OpenSearch link is reported as a link, not pretended into a template', () => {
  const href = opensearchDescriptionHref(
    probe({
      links: [
        { rel: 'stylesheet', type: 'text/css', href: '/a.css' },
        { rel: 'search', type: 'application/opensearchdescription+xml', href: '/osd.xml' }
      ]
    }),
    'https://example.com/page'
  )
  assert.equal(href, 'https://example.com/osd.xml')
  assert.equal(learnSearchTemplate(probe({ links: [{ rel: 'search', type: 'application/opensearchdescription+xml', href: '/osd.xml' }] }), 'https://example.com/'), null, 'a link alone is not a template')
})

test('an OpenSearch document yields the template, with the placeholder preserved literally', () => {
  const xml = `<?xml version="1.0"?>
    <OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
      <ShortName>Example</ShortName>
      <Url type="application/x-suggestions+json" template="https://example.com/suggest?q={searchTerms}"/>
      <Url type="text/html" template="https://example.com/find?query={searchTerms}&amp;source=osd"/>
    </OpenSearchDescription>`
  const found = templateFromOpensearch(xml, 'https://example.com/')
  assert.equal(found?.url, 'https://example.com/find?query={searchTerms}&source=osd')
  assert.equal(found?.source, 'opensearch')
})

test('an OpenSearch document without a text/html Url, or without the placeholder, yields nothing', () => {
  const noHtml = '<OpenSearchDescription><Url type="application/atom+xml" template="https://e.test/a?q={searchTerms}"/></OpenSearchDescription>'
  assert.equal(templateFromOpensearch(noHtml, 'https://e.test/'), null)
  const noTerms = '<OpenSearchDescription><Url type="text/html" template="https://e.test/s"/></OpenSearchDescription>'
  assert.equal(templateFromOpensearch(noTerms, 'https://e.test/'), null)
})

test('OpenSearch wins over the form when both are available, and the form is the fallback', () => {
  const withForm = probe({ forms: [{ method: 'get', action: '/search', inputs: [{ type: 'text', name: 'q' }] }] })
  const osd = '<Url type="text/html" template="https://example.com/osd?q={searchTerms}"/>'
  assert.equal(chooseTemplate(withForm, 'https://example.com/', osd)?.url, 'https://example.com/osd?q={searchTerms}')
  assert.equal(chooseTemplate(withForm, 'https://example.com/', null)?.url, 'https://example.com/search?q={searchTerms}')
})

test('filling a template encodes the query once, so a query with & or a space survives', () => {
  const template = { url: 'https://example.com/s?q={searchTerms}', param: 'q', source: 'form' as const, crossOrigin: false }
  assert.equal(fillTemplate(template, 'a & b'), 'https://example.com/s?q=a%20%26%20b')
  assert.equal(fillTemplate(template, '猫'), 'https://example.com/s?q=%E7%8C%AB')
})

test('a query containing a fragment is encoded, not interpreted as part of the URL', () => {
  const template = { url: 'https://example.com/s?q={searchTerms}', param: 'q', source: 'form' as const, crossOrigin: false }
  assert.equal(fillTemplate(template, 'a#b'), 'https://example.com/s?q=a%23b')
  // A query that looks like a placeholder is still a query: it must not be substituted again.
  assert.equal(fillTemplate(template, '{searchTerms}'), 'https://example.com/s?q=%7BsearchTerms%7D')
})

test('an empty query fills the parameter rather than leaving the placeholder behind', () => {
  const template = { url: 'https://example.com/s?q={searchTerms}', param: 'q', source: 'form' as const, crossOrigin: false }
  assert.equal(fillTemplate(template, ''), 'https://example.com/s?q=')
  assert.doesNotMatch(fillTemplate(template, ''), /searchTerms/)
})

test('a very long query is not truncated, because shortening it would search for something else', () => {
  const template = { url: 'https://example.com/s?q={searchTerms}', param: 'q', source: 'form' as const, crossOrigin: false }
  const filled = fillTemplate(template, 'x'.repeat(2000))
  // Exact equality rather than counting x's: the host name contains one, so a count is the test's own bug.
  assert.equal(filled, 'https://example.com/s?q=' + 'x'.repeat(2000))
  // The length limit belongs to the address bar's input, not here: silently cutting the query would show
  // results for a search the user did not type.
})

test('probe data comes from a page, so missing or wrong-typed fields are dropped rather than thrown on', () => {
  // Every one of these is a shape a page can genuinely return: null fields, a number where a string
  // belongs, a form that is not an object at all.
  const dirty = {
    links: [{ rel: null, type: 42, href: undefined }, 'not a link'],
    forms: [
      { method: null, action: 7, inputs: [{ type: null, name: 3 }, null] },
      null
    ]
  }
  const clean = sanitizeProbe(dirty)
  assert.deepEqual(clean, {
    links: [
      { rel: '', type: '', href: '' },
      { rel: '', type: '', href: '' }
    ],
    forms: [
      { method: '', action: '', inputs: [{ type: '', name: '' }, { type: '', name: '' }] },
      { method: '', action: '', inputs: [] }
    ]
  })
  // And the judgement functions must survive the same input without sanitising first: a caller that
  // forgets is a caller, and the feature must not die silently because of it.
  assert.equal(learnSearchTemplate(dirty as unknown as PageProbe, 'https://example.com/'), null)
  assert.doesNotThrow(() => learnSearchTemplate({ links: [{ rel: undefined } as never], forms: [] }, 'https://example.com/'))
})

test('nothing at all, or a non-object, sanitises to an empty probe instead of throwing', () => {
  for (const raw of [null, undefined, 0, 'x', []]) {
    assert.deepEqual(sanitizeProbe(raw), { links: [], forms: [] })
  }
})

test('a page returning thousands of forms is capped, so the probe cannot stall the main process', () => {
  const many = { forms: Array.from({ length: 500 }, () => ({ method: 'get', action: '/s', inputs: [] })) }
  assert.equal(sanitizeProbe(many).forms.length, 200)
  const deepInputs = { forms: [{ method: 'get', action: '/s', inputs: Array.from({ length: 500 }, () => ({ type: 'text', name: 'q' })) }] }
  assert.equal(sanitizeProbe(deepInputs).forms[0]?.inputs.length, 50)
})
