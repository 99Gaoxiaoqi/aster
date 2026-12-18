/** The prompt shown when a proxy or site asks for a username and password. */
export interface AuthPrompt {
  /** Opaque id main uses to settle this prompt; no credentials travel in the event. */
  id: string
  kind: 'proxy' | 'site'
  /** 407 Proxy Authentication Required or 401 Unauthorized. */
  status: 407 | 401
  url: string
  host: string
  port: number
  realm: string
  scheme: string
  /** False after Chromium refused the previous answer; the prompt can say so. */
  retry: boolean
}
