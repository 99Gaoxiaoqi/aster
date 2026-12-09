# External MCP: identity, grant and entry semantics

**Status: implementation for #39. Code and this document land together.** This document defines the external-caller contract that sits on top of #41 and #49. The transport is the existing `remote-server.ts`; the implementation adds the session identity, grant, and owner path described here.

## 1. What already exists

Aster already has an MCP server for outside clients. `src/main/remote-server.ts` implements the Streamable HTTP surface on `127.0.0.1:<port>/mcp`: `initialize`, `ping`, `tools/list`, `tools/call` and `logging/setLevel`. It issues an `mcp-session-id`, requires `Authorization: Bearer <key>`, refuses browser `Origin`s, and closes sessions when the key, Profile or Remote Access lifecycle changes. `src/main/remote-tools.ts` confines a session to one Profile and exposes the `REMOTE_TOOL_SPECS` allowlist.

That means #39 must not add a second MCP transport or a second tool allowlist. The missing work is the external-caller identity and the explicit grant that makes an `external:` caller legal under #41.

The existing Remote Access path is useful evidence, not a substitute for the authorization decision: its key proves *a client was admitted to Remote Access*, not *which caller owns a newly opened tab*.

## 2. Caller identity

The only identity for an external MCP caller is:

```text
external:<mcp-session-id>
```

- The server-issued session id is the identity. A client-supplied `clientInfo.name`, IP address, Profile name or URL is never an identity.
- The id is created only after a successful `initialize` with the current key. It is not reused after the session ends.
- One MCP session is one caller. Two simultaneous Codex/Claude sessions are two caller ids, even when they use the same key and Profile.
- The built-in agent keeps its existing owner: `chat:<id>` or `agent:<pid>`. It never uses an `external:` identity.

The id is opaque and must not be logged in full. Audit lines may use a short prefix, as remote session logs already do. It is a bearer credential, not a display identifier: it must be cryptographically random and issued only while creating a session with the current key. Rotating the key ends every session and invalidates every such id.

## 3. The grant

An external caller has no access until a live session grant exists. The grant is not a tool call and cannot be requested by the external client.

### Creation

A grant is created only by the explicit user action that enables Remote Access and selects one Profile in the UI:

```text
grant = {
  caller:  external:<session-id>,
  profile: <selected-profile-id>,
  source:  remote-access
}
```

It is issued when the session is opened, after the key check. It is bound to that Profile for the whole session. Turning Remote Access on is the user grant; localhost alone is not. There is no separate `live` boolean: the live session itself is the only source of truth, so revoking a session cannot leave a stale grant looking active.

### Revocation

Every existing Remote Access revoke path ends the session and its grant at the same time:

- New key;
- Disconnect all;
- Remote Access off;
- switch to another Profile;
- idle timeout;
- server shutdown or Aster quit.

A grant is never persisted and is never restored by itself after a restart. A new session gets a new grant only while Remote Access is still on; it never inherits the previous session's grant. A revoked grant cannot be revived by a tab that happens to become active.

### Why this is not a prompt-only approval

The grant is a main-process value attached to the session. The model cannot create, widen or renew it by writing a message, naming a Profile, or calling `open_tab`. There is no "allow once" button in the skeleton; adding one later would be a separate permission UI and a separate review.

## 4. One access decision

The external path must not answer "who may touch this tab?" independently from #41. Define one main-process access function and make every external tool call use it:

```ts
type AccessGrant = { caller: string; profile: string }

foregroundActiveId(profile): number | null
accessFor(caller, tab, activeId, openedBy, grant?): boolean
```

The function has one branch for agent callers and one branch for external callers. The branches have the same shape; only the source of the caller identity differs:

```text
agent caller:
  owner == caller
  or owner == user and tab is active and openedBy is undefined

external caller:
  a live session named by grant.caller exists and grant.caller == caller
  and grant.profile == tab.profile
  and tab.private is not true
  and tab.url is an allowed web address
  and (tab.owner == caller
       or (tab.owner == user and tab.openedBy is undefined and tab.id == activeId))
```

`activeId` in the external branch is not a global "some window's active tab". It is the active tab of the **foreground window for `grant.profile`**, resolved once as `foregroundActiveId(grant.profile)`. BrowserManager keeps one active id per window, so a background window's active tab is not the page the user is pointing at. If there is no foreground manager for that Profile, the user-tab branch is false; it must not fall back to an arbitrary manager's active id.

Foreground here means **Aster's window-level foreground**: the most recently activated Aster window for that Profile. It is not the operating system's application focus. The main use is: the user points at a page, switches to a terminal, and asks Codex/Claude to look at it; Aster is not the OS-focused app at that moment. Do not tighten this to OS focus. If a future design wants "readable only while the user is looking", it needs its own explicit permission UI and its own readings, not a silent change inside `foregroundActiveId`.

This is deliberately the opposite of the agent's default target: an agent's missing target may use its own manager's active id for inspection, while the external "user is pointing at this page" permission is focus-scoped. When the foreground window changes, the external readable user tab changes with it.

Notes:

- The external branch deliberately matches the built-in agent's reach: an external caller may read the tab it opened, or the user's current active tab when the user opened it. It may not read a non-active user tab merely because the tab is in the granted Profile. This keeps the external process from being a wider bypass than the in-app agent. In the external branch, "active" always means the foreground window's active tab for that Profile, never a background window's active tab.
- The Profile grant is still the authorization surface; it does not widen the readable set. The scope is the same `owner == caller` / active-user-tab predicate that #41 already uses.
- The second external branch is read-only. `navigate_tab` and `close_tab` on a user tab are refused in the skeleton: the built-in agent's write has `confirm_action` as a human check, while an external caller has no confirmation UI. A read is "look at the page the user is pointing at"; a write would change that page. The external caller may write only a tab it owns (`tab.owner == caller`).
- `list_tabs` must list only rows that `accessFor` would accept. There must never be a row that is listed but cannot be read, or a row that is readable but omitted. It lists the caller's own tabs plus the current user-opened active tab, using the same `foregroundActiveId(grant.profile)`, and nothing else. With two windows on the same Profile, only the foreground window's active tab is listed; the background window's active tab is not.
- `callerCanAccessTab()` in `src/main/tab-ownership.ts` remains the only ownership primitive. If it needs a grant parameter, that parameter is passed through rather than wrapped by a second "remote ownership" decision.
- `TOOL_TAB_ACCESS` stays the browser-tool table. It is not duplicated for external clients. The six `REMOTE_TOOL_SPECS` names must each have a matching row, while `TOOL_TAB_ACCESS` continues to describe the full agent tool surface.
- `resolveToolTarget()` remains the one target resolver. External `read_tab`, `screenshot_tab`, `navigate_tab` and `close_tab` require an explicit `tabId`; they never read `activeId` as a default.
- A refusal happens before the operation and before any title, URL or media name is read. Refusal text must not contain the target id, title, URL or media name.

## 5. Ownership of tabs opened by an external caller

`owner` is current access. `openedBy` is provenance and survives takeover.

When an external caller opens a tab:

```text
owner    = external:<session-id>
openedBy = external:<session-id>
profile  = grant.profile
agent    = true
```

Consequences:

- External caller A can use the tab it opened, including `navigate_tab`/`close_tab`; caller B cannot read or drive it, even in the same Profile, because B's grant does not match A's owner and the tab is not a user-opened active tab.
- A user-opened active tab is readable by an external caller, but not writable; switching the active tab immediately withdraws the old one. The external caller never turns an active user tab into an owned tab.
- If the user takes over A's tab, `owner` becomes `user` and `openedBy` remains A. A loses access, as in #41; the tab does not become readable merely because the user later activates it.
- A hand-back may restore `owner` to `openedBy` only through the existing user action. The external client cannot hand a tab back to itself.
- External callers do not get an implicit "last tab" or active-tab pointer. `list_tabs` is the discovery mechanism; every content read names a tab.

### Lifecycle rule (#49)

Session end calls `BrowserRouter.releaseOwner(caller)`, which removes the caller from that manager's live set and reuses `reconcileTabOwner`/`reconcileOwners`; it does not write a second owner rule. The same transition covers:

- `owner=chat:<deleted-chat>`;
- `owner=agent:<stale-pid>`;
- `owner=external:<ended-session>`.

At startup the external set is necessarily empty because an MCP session cannot survive the process; a restored `external:` owner is therefore an orphan. A runtime session end converts its own tabs to user immediately. The invariant is enforced at `handBackTab`, the single hand-back write point, so a dead `openedBy` cannot become a new owner.

## 6. Tool surface

The external skeleton has the six tools in `REMOTE_TOOL_SPECS`:

| Tool | External rule |
|---|---|
| `list_tabs` | Only rows that pass `accessFor`: the caller's own tabs plus the current user-opened active tab; no non-active user tabs, other Profiles, private tabs or active-tab widening. |
| `read_tab` | Explicit `tabId`; `accessFor` must pass; content read only after access. |
| `screenshot_tab` | Explicit `tabId`; same check before capture. |
| `open_tab` | Web URLs only; new tab gets the external owner/openedBy above. |
| `navigate_tab` | Explicit `tabId`; only a tab owned by this caller; user tabs are refused, even when active. |
| `close_tab` | Explicit `tabId`; only a tab owned by this caller; user tabs are refused, even when active. |

Everything else is denied by the allowlist, including `list_skills`, `read_skill`, `fetch_page`, `confirm_action`, `mcp__*`, JavaScript/site tools, clipboard and filesystem access. The external caller cannot widen the list by naming a tool in its request.

`list_tabs` must remove a tab as a whole row, not display a title with a hidden id. `read_tab` must re-check the same row fields on every call; a guessed tab id must not become valid because it was not listed.

## 7. Minimal connection skeleton

The skeleton uses the existing Streamable HTTP server. It does not add a stdio bridge in this lane. A bridge would be a protocol adapter only; if added later it must forward to this server and must not implement its own policy.

Example client configuration (replace the port and key with the values shown in Settings > Remote access):

```json
{
  "mcpServers": {
    "aster": {
      "type": "http",
      "url": "http://127.0.0.1:PORT/mcp",
      "headers": {
        "Authorization": "Bearer <key>"
      }
    }
  }
}
```

The first request is `initialize`; the server returns an `mcp-session-id`. Every later request for that session carries the same `mcp-session-id`. The client then sends `notifications/initialized`, `tools/list`, and `tools/call`.

This is for clients that support Streamable HTTP headers. A client that has only stdio must wait for the separate bridge decision; pointing it at a "just run this and allow everything" proxy would bypass this grant and is out of scope.

## 8. Minimal acceptance readings

These are the readings #39 must produce against a real local server before it can be called a skeleton:

1. **Connect:** `initialize` returns `serverInfo.name = aster-remote`; a second request without the session id is refused; the key never appears in the response or audit line.
2. **List:** `tools/list` returns exactly the six `REMOTE_TOOL_SPECS` names; no skills, fetch, confirm, clipboard or filesystem tool appears.
3. **Open:** `tools/call open_tab` with `https://example.com` creates one tab in the granted Profile and records `owner=openedBy=external:<session>`. The same call with `file:` is refused before a tab is created.
4. **Read:** the opened tab can be read by its caller with an explicit `tabId`; a second external session opened with the same key cannot read or drive it. The same session cannot read a non-active user tab, a tab from another Profile or a private tab, and the refusal contains no title/URL. It can read the user's active tab only while that tab remains active.
5. **Revoke:** New key, Disconnect all, Profile switch, Remote Access off and idle timeout each end the session; the old session id is dead and cannot list or call again.
6. **No implicit active tab:** `read_tab` without `tabId` is refused even if a user tab is active. `list_tabs` changes when the active user tab changes, but never exposes a non-active user tab.
7. **Session identity:** two sessions created with the same key have different `external:` ids; session A's tab is invisible and unreadable to session B.
8. **User-tab write:** the user-opened active tab is readable; `navigate_tab` and `close_tab` on that same tab are refused. After the user switches to another tab, the old tab is no longer readable and the new active tab is listed instead.
9. **Foreground window:** with two windows on the same Profile, each with a different active tab, the external caller can read only the foreground window's active tab. Switching focus to the other window changes the readable/listed tab. With no foreground window for that Profile, the user-tab branch is refused rather than falling back to a background manager.

The #49 readings add one more row after its rule is frozen: an ended session's tabs reconcile exactly like deleted-chat and stale-pid owners, in the same fixture, with a live-chat control left alone. The three orphan cells (deleted-chat / stale-pid / ended-session) must be read and compared together; a single green row is not evidence that the shared rule works.

## 9. Non-goals

- No "any local process is trusted" mode.
- No pairing code, browser login, OAuth, or auto-approval in this skeleton.
- No second tool table, second target resolver, or second owner predicate.
- No new permissions for clipboard, downloads, local files, skills, `fetch_page`, `confirm_action`, or raw JavaScript.
- No promise that an external tab survives a session; that is #49.

## 10. Implementation order

1. #49's ownership rule is merged; external stale tabs are part of its same reconciliation.
2. `RemoteServer` passes the server-issued session id to `RemoteAccess`; the caller is `external:<session-id>`.
3. `accessFor` is the only access predicate; `remote-tools` passes the Profile grant and requires an explicit `tabId`.
4. `open_tab` writes `owner/openedBy=caller`; navigate/close require `ownsTab`.
5. The six-tool wire test exercises initialize, list, open, read, and refusal; no second transport or tool table exists.

The implementation keeps the transport, tool allowlist, and target rule in their existing homes; only the caller identity and grant reach the access predicate.
