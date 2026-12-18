import test from 'node:test'
import assert from 'node:assert/strict'
import { AuthBroker, challengeOf, type AuthCredentials } from '../src/main/auth-broker'
import { en, zhCN } from '../src/renderer/src/messages.js'
import { interpolate } from '../src/renderer/src/i18n.js'

const info = (isProxy: boolean, host = 'proxy.example', realm = 'corp') => ({ isProxy, scheme: 'basic', host, port: 8080, realm })

test('a proxy credential is reused for the same host and realm, then forgotten when refused', async () => {
  const prompts: string[] = []
  const broker = new AuthBroker(async (challenge) => {
    prompts.push(`${challenge.host}:${challenge.port}`)
    return { username: 'alice', password: 'first' }
  })
  const first = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(true))
  assert.deepEqual(first, { username: 'alice', password: 'first' })
  const cached = await broker.resolve({ url: 'https://other.test/', firstAuthAttempt: true }, info(true))
  assert.deepEqual(cached, { username: 'alice', password: 'first' })
  assert.equal(prompts.length, 1)

  const refused = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: false }, info(true))
  assert.deepEqual(refused, { username: 'alice', password: 'first' })
  assert.equal(prompts.length, 2)
})

test('a proxy cache is separate per realm and never applied to a site 401', async () => {
  let promptCount = 0
  const broker = new AuthBroker(async () => {
    promptCount += 1
    return { username: 'alice', password: 'pw' }
  })
  await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(true, 'proxy.example', 'corp'))
  const otherRealm = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(true, 'proxy.example', 'other'))
  assert.deepEqual(otherRealm, { username: 'alice', password: 'pw' })
  assert.equal(promptCount, 2)
  const site = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(false))
  assert.deepEqual(site, { username: 'alice', password: 'pw' })
  const siteAgain = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(false))
  assert.deepEqual(siteAgain, { username: 'alice', password: 'pw' })
  assert.equal(promptCount, 4)
})

test('extension credentials answer first and wrong user answers stop after the bound', async () => {
  let prompted = 0
  const broker = new AuthBroker(
    async () => {
      prompted += 1
      return { username: 'user', password: 'wrong' }
    },
    async () => ({ username: 'extension', password: 'secret' })
  )
  const first = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: true }, info(true))
  assert.deepEqual(first, { username: 'extension', password: 'secret' })
  assert.equal(prompted, 0)
  const second = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: false }, info(true))
  assert.deepEqual(second, { username: 'user', password: 'wrong' })
  const third = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: false }, info(true))
  assert.deepEqual(third, { username: 'user', password: 'wrong' })
  const fourth = await broker.resolve({ url: 'https://site.test/', firstAuthAttempt: false }, info(true))
  assert.equal(fourth, 'cancel')
  assert.equal(prompted, 2)
})

test('challenge fields distinguish proxy and site and carry first attempt', () => {
  const challenge = challengeOf({ url: 'https://x.test/', firstAuthAttempt: false }, info(true))
  assert.equal(challenge.status, 407)
  assert.equal(challenge.isProxy, true)
  assert.equal(challenge.firstAuthAttempt, false)
  assert.equal(challenge.host, 'proxy.example')
})

test('a proxy challenge stores the host without the port Electron may already include', () => {
  const challenge = challengeOf({ url: 'https://x.test/', firstAuthAttempt: true }, { ...info(true), host: '127.0.0.1:8080' })
  assert.equal(challenge.host, '127.0.0.1')
  assert.equal(challenge.port, 8080)
})

test('proxy sign-in copy renders the addressed proxy once, never a repeated port', () => {
  const host = '127.0.0.1:19965'
  for (const catalog of [zhCN, en]) {
    const body = catalog['auth.proxyBody']
    assert.equal(body.includes('{port}'), false)
    const rendered = interpolate(body, { host })
    assert.equal((rendered.match(/19965/g) ?? []).length, 1, rendered)
  }
})
