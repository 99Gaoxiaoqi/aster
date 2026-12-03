/**
 * The slice of `chrome.declarativeNetRequest` this build implements.
 *
 * The types are the API's own shapes, written out here because the extension's rules cross the IPC
 * boundary as plain JSON: a rule that a schema accepted in the preload must still be read defensively
 * in main (an extension can send anything through `updateSessionRules`).
 */

export type ResourceType =
  | 'main_frame'
  | 'sub_frame'
  | 'stylesheet'
  | 'script'
  | 'image'
  | 'font'
  | 'object'
  | 'xmlhttprequest'
  | 'ping'
  | 'csp_report'
  | 'media'
  | 'websocket'
  | 'webtransport'
  | 'webbundle'
  | 'other'

export type RequestMethod =
  | 'connect'
  | 'delete'
  | 'get'
  | 'head'
  | 'options'
  | 'patch'
  | 'post'
  | 'put'
  | 'other'

export interface RuleCondition {
  urlFilter?: string
  regexFilter?: string
  isUrlFilterCaseSensitive?: boolean
  requestDomains?: string[]
  excludedRequestDomains?: string[]
  initiatorDomains?: string[]
  excludedInitiatorDomains?: string[]
  /** Deprecated spellings of initiatorDomains / excludedInitiatorDomains. */
  domains?: string[]
  excludedDomains?: string[]
  resourceTypes?: ResourceType[]
  excludedResourceTypes?: ResourceType[]
  requestMethods?: RequestMethod[]
  excludedRequestMethods?: RequestMethod[]
  domainType?: 'firstParty' | 'thirdParty'
  tabIds?: number[]
  excludedTabIds?: number[]
}

export interface QueryTransform {
  removeParams?: string[]
  addOrReplaceParams?: Array<{ key: string; value: string; replaceOnly?: boolean }>
}

export interface UrlTransform {
  scheme?: string
  host?: string
  port?: string
  path?: string
  query?: string
  queryTransform?: QueryTransform
  fragment?: string
  username?: string
  password?: string
}

export interface Redirect {
  url?: string
  extensionPath?: string
  transform?: UrlTransform
  regexSubstitution?: string
}

export interface HeaderInfo {
  header: string
  operation: 'append' | 'set' | 'remove'
  value?: string
}

export type RuleActionType =
  | 'block'
  | 'redirect'
  | 'allow'
  | 'upgradeScheme'
  | 'modifyHeaders'
  | 'allowAllRequests'

export interface RuleAction {
  type: RuleActionType
  redirect?: Redirect
  requestHeaders?: HeaderInfo[]
  responseHeaders?: HeaderInfo[]
}

export interface Rule {
  id: number
  priority?: number
  condition: RuleCondition
  action: RuleAction
}

/** A request as the matcher sees it. */
export interface RequestInfo {
  url: string
  method: string
  type: ResourceType
  /** The document that made the request (frame or top-level page), when there is one. */
  initiator?: string | undefined
  tabId: number
}

/** What a ruleset change asked for (`updateDynamicRules` / `updateSessionRules`). */
export interface UpdateRules {
  removeRuleIds?: number[]
  addRules?: Rule[]
}

/** The per-rule shapes the engine refuses, as `isRegexSupported` reports them. */
export type UnsupportedRegexReason = 'syntaxError' | 'memoryLimitExceeded'
