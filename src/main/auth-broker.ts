/**
 * Proxy and site authentication decisions, kept pure so the retry rules can be tested without a
 * browser window.
 *
 * Credentials are credentials only for the proxy the user answered for: they live in memory for this
 * process and are never written to settings. A site's 401 is never cached. A refused answer forgets
 * the cached proxy credentials and asks again, but a bounded number of times so a bad password cannot
 * become an endless prompt loop.
 */
export interface AuthChallenge {
  url: string
  isProxy: boolean
  status: 407 | 401
  scheme: string
  host: string
  port: number
  realm: string
  firstAuthAttempt: boolean
}

export interface AuthCredentials {
  username: string
  password: string
}

export type AuthAnswer = AuthCredentials | 'cancel' | undefined

export interface AuthDetails {
  url: string
  firstAuthAttempt?: boolean
}

export interface AuthInfo {
  isProxy: boolean
  scheme: string
  host: string
  port: number
  realm: string
}

export interface AuthPromptPort {
  (challenge: AuthChallenge): Promise<AuthCredentials | null>
}

export interface ExtensionAuthPort {
  (challenge: AuthChallenge, session?: unknown): Promise<AuthAnswer>
}

/** A proxy's credentials once given, in memory only. */
export class ProxyCredentials {
  private readonly known = new Map<string, AuthCredentials>()

  private static key(challenge: AuthChallenge): string {
    return `${challenge.host.toLowerCase()}:${challenge.port}|${challenge.realm}`
  }

  remember(challenge: AuthChallenge, credentials: AuthCredentials): void {
    if (challenge.isProxy) this.known.set(ProxyCredentials.key(challenge), credentials)
  }

  recall(challenge: AuthChallenge): AuthCredentials | undefined {
    return challenge.isProxy ? this.known.get(ProxyCredentials.key(challenge)) : undefined
  }

  forget(challenge: AuthChallenge): void {
    this.known.delete(ProxyCredentials.key(challenge))
  }
}

const bareHost = (host: string, port: number): string => {
  const suffix = `:${port}`
  return port > 0 && host.endsWith(suffix) ? host.slice(0, -suffix.length) : host
}

export const challengeOf = (details: AuthDetails, info: AuthInfo): AuthChallenge => {
  const first = details.firstAuthAttempt !== false
  return {
    url: details.url,
    isProxy: info.isProxy,
    status: info.isProxy ? 407 : 401,
    scheme: info.scheme,
    host: bareHost(info.host, info.port),
    port: info.port,
    realm: info.realm,
    firstAuthAttempt: first
  }
}

const challengeKey = (challenge: AuthChallenge): string => {
  if (challenge.isProxy) return `proxy|${challenge.host.toLowerCase()}:${challenge.port}|${challenge.realm}`
  return `site|${challenge.host.toLowerCase()}:${challenge.port}|${challenge.realm}`
}

export class AuthBroker {
  private readonly credentials = new ProxyCredentials()
  private readonly promptCounts = new Map<string, number>()

  constructor(
    private readonly prompt: AuthPromptPort,
    private readonly askExtension: ExtensionAuthPort = async () => undefined
  ) {}

  async resolve(details: AuthDetails, info: AuthInfo, session?: unknown): Promise<AuthAnswer> {
    const challenge = challengeOf(details, info)
    if (challenge.isProxy) {
      if (!challenge.firstAuthAttempt) this.credentials.forget(challenge)
      else {
        const known = this.credentials.recall(challenge)
        if (known !== undefined) return known
      }
    }

    if (challenge.firstAuthAttempt) {
      const fromExtension = await this.askExtension(challenge, session)
      if (fromExtension === 'cancel') return 'cancel'
      if (fromExtension !== undefined) {
        this.credentials.remember(challenge, fromExtension)
        return fromExtension
      }
    }

    const key = challengeKey(challenge)
    // A new first attempt is a new challenge. Only consecutive retries share the bound.
    if (challenge.firstAuthAttempt) this.promptCounts.delete(key)
    const attempts = this.promptCounts.get(key) ?? 0
    if (attempts >= 2) return 'cancel'
    this.promptCounts.set(key, attempts + 1)
    const answer = await this.prompt(challenge)
    if (answer === null) return 'cancel'
    this.credentials.remember(challenge, answer)
    return answer
  }
}
