/**
 * The private-tab rule for every browser tool that resolves a tab.
 *
 * The rule lives outside AgentHost so it can be exercised without Electron, and the access table it
 * reads is the same one the static gate checks against the switch. `byArg` tools resolve an omitted
 * id to the active tab before the check: "no id" must not be a way around the rule. The resolved id
 * is returned once and passed to the operation, so the guard cannot inspect A while the call acts
 * on B.
 */
import type { TabInfo } from '../shared/types'
import { TOOL_TAB_ACCESS, type ToolTabAccess } from './tool-tab-access'

class ToolTargetRefusal extends Error {
  constructor(
    message: string,
    readonly kind: 'private' | 'no-target' | 'access'
  ) {
    super(message)
  }
}

export class PrivateTabRefusal extends ToolTargetRefusal {
  constructor() {
    super('那个标签是隐私标签页，agent 不能操作它。', 'private')
  }
}

export function isToolTargetRefusal(error: unknown): error is ToolTargetRefusal {
  return error instanceof ToolTargetRefusal
}

export class AccessRefusal extends ToolTargetRefusal {
  constructor() {
    super('这个标签不在本会话的 agent 作用范围内。', 'access')
  }
}

/**
 * The tab is in scope but not the caller's own: reading it is allowed, changing it is not.
 *
 * The words must differ from `AccessRefusal`. "Not in scope" sends the model to list_tabs; "that is
 * the user's tab" tells it the truth, which is that this is not a permission it can obtain by
 * looking harder. The mode is `access` so the existing refusal paths keep one vocabulary.
 */
export class WriteRefusal extends ToolTargetRefusal {
  constructor() {
    super('那个标签是用户自己的标签：agent 可以读它，但不能在它上面替你点击或输入。', 'access')
  }
}

export class NoTargetTabRefusal extends ToolTargetRefusal {
  constructor(required: boolean) {
    super(
      required
        ? '这个工具需要一个 tabId；请先用 list_tabs 获取 id。'
        : '你现在没有可用的活动标签；请先用 list_tabs 获取 tabId，或先打开一个标签。',
      'no-target'
    )
  }
}

export function assertCallerAllowed(caller: string): void {
  if (caller.startsWith('external:')) throw new AccessRefusal()
}

export interface TabTargetBrowser {
  activeTab(): TabInfo | null
  listTabs(): TabInfo[]
  /**
   * True when the id exists, but only in a window the browser refuses to enumerate.
   *
   * It is required rather than optional: a fake that forgot to answer would let the private-window
   * branch below silently disappear from the test suite.
   */
  privateTab(id: number): boolean
  /** Whether this caller may reach the tab: its own agent tabs or any user tab. External callers are denied here. */
  accessibleToCaller(caller: string, id: number): boolean
  /**
   * Whether this caller is the tab's owner, as opposed to merely being allowed to look at it.
   *
   * Optional so that a fake written before the write rule existed still compiles; a row whose
   * `writes` is true refuses when this is missing, so "the fake forgot" cannot become "the write
   * was allowed". Fail-closed is the only safe default for an absent answer.
   */
  ownsTab?(caller: string, id: number): boolean
}

/**
 * Resolve exactly one target for a browser tool.
 *
 * Order is part of the rule: resolve, refuse a missing target, then refuse a private one. The owner
 * check (#41) belongs after this function, never before it.
 */
export function resolveToolTarget(
  method: string,
  args: Record<string, unknown>,
  browser: TabTargetBrowser,
  caller: string
): number | null {
  const access = TOOL_TAB_ACCESS[method]
  if (access === undefined || access.touchesTab === 'none') return null
  const requested = optionalNumber(args.tabId)
  const target = targetOf(access, requested, args, browser)
  if (target === null && requested !== undefined && browser.privateTab(requested)) {
    // The id is real, it is just in a window this browser never enumerates - a private window's tab,
    // which is `private` for the same reason a private tab in a regular window is. It is the same
    // promise, so it is refused with the same words; "There is no tab 7." would tell the person their
    // browser is broken when the truth is that the page is private.
    //
    // This check deliberately does not look at `readsContent`, unlike the private-tab rule below. The
    // difference is reach, not content: a private tab inside a regular window is inside the agent's
    // reach, so navigate and close stay legal and only reading is refused. A private window is not in
    // the router at all - the agent has no handle on it - so "cannot operate it" is true of close and
    // navigate too. Do not "align" this with the line below; that would put "There is no tab N." back
    // on read_tab for exactly the tabs this exists to explain.
    throw new PrivateTabRefusal()
  }
  if (target === null && requested !== undefined && access.touchesTab === 'byArg') {
    // An explicit id that is not present is the operation's "no such tab" error, not a second
    // target guess. The caller still gets the id it named.
    return requested
  }
  if (target === null && allowsUrlWithoutTab(access, requested, args)) return null
  if (target === null) throw new NoTargetTabRefusal(access.touchesTab === 'byArg' && access.required)
  // A default-resolved target is the active tab and is necessarily in scope. This check has teeth
  // only for an explicit id: it must be the caller's agent tab or a user tab (#239: across Profiles).
  if (!browser.accessibleToCaller(caller, target.id)) throw new AccessRefusal()
  // Private before write: on a private tab the useful sentence is "that page is private", not "that is
  // someone else's tab". Both are true, and only one tells the model what it can do next (nothing).
  if (access.readsContent && target.private === true) throw new PrivateTabRefusal()
  if (access.writes) {
    // Two questions, two answers. The line above asks "may this caller touch this tab", and the active
    // tab answers yes for the built-in agent - right for reading, wrong for acting, because a click
    // there lands on the page the person is using. This one asks "is it the caller's own tab".
    //
    // Order matters for the message, not just the outcome: a tab outside the scope must say so, and
    // only a tab inside the scope reaches the ownership sentence.
    if (browser.ownsTab === undefined || !browser.ownsTab(caller, target.id)) throw new WriteRefusal()
  }
  return target.id
}

function targetOf(
  access: ToolTabAccess,
  requested: number | undefined,
  args: Record<string, unknown>,
  browser: TabTargetBrowser
): TabInfo | null {
  if (access.touchesTab === 'none') return null
  if (access.touchesTab === 'byDefault') return browser.activeTab()
  if (requested === undefined) return access.required ? null : browser.activeTab()
  return browser.listTabs().find((tab) => tab.id === requested) ?? null
}

function allowsUrlWithoutTab(
  access: ToolTabAccess,
  requested: number | undefined,
  args: Record<string, unknown>
): boolean {
  return (
    access.touchesTab === 'byArg' &&
    !access.required &&
    access.urlOnly &&
    requested === undefined &&
    typeof args.url === 'string' &&
    args.url.trim() !== ''
  )
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}
