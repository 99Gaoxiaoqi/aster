import test from 'node:test'
import assert from 'node:assert/strict'
import { PROXY_DEFAULTS } from '../src/main/proxy'
import { proxySettingsOf } from '../src/main/extensions/chrome-proxy'
import { AuthBroker } from '../src/main/auth-broker'

test('the standard Chrome PAC shape is accepted alongside the older nested shape', () => {
  const settings = proxySettingsOf({ mode: 'pac_script', pacScript: { url: 'https://p.test/proxy.pac' } })
  assert.deepEqual(settings, { ...PROXY_DEFAULTS, mode: 'pac', pacUrl: 'https://p.test/proxy.pac' })
})

test('a successful site sign-in resets the retry count for the next challenge', async () => {
  let prompts = 0
  const broker = new AuthBroker(async () => {
    prompts += 1
    return { username: 'u', password: `${prompts}` }
  })
  const info = { isProxy: false, scheme: 'basic', host: 'site.test', port: 443, realm: 'site' }
  for (let index = 0; index < 4; index += 1) {
    const answer = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info)
    assert.deepEqual(answer, { username: 'u', password: `${index + 1}` })
  }
  assert.equal(prompts, 4)
})
