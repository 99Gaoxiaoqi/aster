import test from 'node:test'
import assert from 'node:assert/strict'
import { ERROR_CSS, renderErrorPage } from '../src/main/error-page'

test('certificate warning renders a continuation link only when main supplied one-time href', () => {
  const escape = (value: string) => value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
  const without = renderErrorPage({ url: 'https://bad.test/', code: -200, description: '', escape, style: ERROR_CSS })
  assert.equal(without.includes('class="continue"'), false)
  const withLink = renderErrorPage({
    url: 'https://bad.test/',
    code: -200,
    description: '',
    escape,
    style: ERROR_CSS,
    continueHref: 'aster://error?continue=a&b'
  })
  assert.match(withLink, /class="continue" href="aster:\/\/error\?continue=a&#38;b"/)
  assert.match(withLink, /仍然继续访问/)
})
