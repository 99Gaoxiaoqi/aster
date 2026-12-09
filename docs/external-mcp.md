# External MCP: identity, grant and entry semantics

**Status: proposal for #39. No product code in this lane and no merge.** This document defines the external-caller contract that sits on top of #41. Implementation waits for the #49 ownership-expiry decision and PM review.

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

The id is opaque and must not be logged in full. Audit lines may use a short prefix, as remote session logs already do.

## 3. The grant

An external caller has no access until a grant exists. The grant is not a tool call and cannot be requested by the external client.

### Creation

A grant is created only by the explicit user action that enables Remote Access and selects one Profile in the UI:

```text
grant = {
  caller:  external:<session-id>,
  profile: <selected-profile-id>,
  source:  remote-access,
  live:    true
}
```

It is issued when the session is opened, after the key check. It is bound to that Profile for the whole session. Turning Remote Access on is the user grant; localhost alone is not.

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
type AccessGrant = { caller: string; profile: string; live: boolean }

accessFor(caller, tab, activeId, openedBy, grant?): boolean
```

The function has one branch for agent callers and one branch for external callers:

```text
agent caller:
  owner == caller
  or owner == user and tab is active and openedBy is undefined

external caller:
  grant exists, is live, grant.caller == caller, grant.profile == tab.profile
  and tab.private is not true
  and tab.url is a web URL
  and (tab.owner == caller
       or (tab.owner == user and tab.openedBy is undefined))
```

Notes:

- The second external branch is the explicit Profile grant. A user tab in the selected Profile is visible only when the user opened it (`openedBy` absent); an agent tab the user took over keeps its `openedBy` and is therefore withdrawn from the external caller.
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

- External caller A can use the tab it opened; caller B cannot, even in the same Profile, because B's grant does not match A's owner and the tab is not an unmodified user tab.
- If the user takes over A's tab, `owner` becomes `user` and `openedBy` remains A. A loses access, as in #41.
- A hand-back may restore `owner` to `openedBy` only through the existing user action. The external client cannot hand a tab back to itself.
- External callers do not get an implicit "last tab" or active-tab pointer. `list_tabs` is the discovery mechanism; every content read names a tab.

### #49 dependency

This proposal deliberately does not decide what happens to `owner=external:<session-id>` after the session ends. #49 must define that as part of the single orphan rule, including how a stale external id becomes a user-owned tab and when `openedBy` is cleared or retained. No implementation may add an ad-hoc conversion before #49 freezes that rule.

The same rule must cover:

- `owner=chat:<deleted-chat>`;
- `owner=agent:<stale-pid>`;
- `owner=external:<ended-session>`.

Until #49 lands, external tabs are a known lifecycle gap, not a reason to keep a grant alive.

## 6. Tool surface

The external skeleton has the six tools in `REMOTE_TOOL_SPECS`:

| Tool | External rule |
|---|---|
| `list_tabs` | Only the granted Profile, non-private, web pages; no other Profile and no active-tab widening. |
| `read_tab` | Explicit `tabId`; `accessFor` must pass; content read only after access. |
| `screenshot_tab` | Explicit `tabId`; same check before capture. |
| `open_tab` | Web URLs only; new tab gets the external owner/openedBy above. |
| `navigate_tab` | Explicit `tabId`; grant plus owner/provenance check; web URL only. |
| `close_tab` | Explicit `tabId`; grant plus owner/provenance check; no content is read. |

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
4. **Read:** the opened tab can be read by its caller with an explicit `tabId`; a second external session cannot read it. The same session cannot read a tab from another Profile or a private tab, and the refusal contains no title/URL.
5. **Revoke:** New key, Disconnect all, Profile switch, Remote Access off and idle timeout each end the session; the old session id is dead and cannot list or call again.
6. **No implicit active tab:** `read_tab` without `tabId` is refused even if a user tab is active.

The #49 readings add one more row after its rule is frozen: an ended session's tabs reconcile exactly like deleted-chat and stale-pid owners, with a live-chat control left alone.

## 9. Non-goals

- No "any local process is trusted" mode.
- No pairing code, browser login, OAuth, or auto-approval in this skeleton.
- No second tool table, second target resolver, or second owner predicate.
- No new permissions for clipboard, downloads, local files, skills, `fetch_page`, `confirm_action`, or raw JavaScript.
- No promise that an external tab survives a session; that is #49.

## 10. Implementation order after review

1. Review this document with PM; resolve whether the Profile grant is the only explicit grant or whether a narrower tab picker is required.
2. Land #49's orphan rule first, including the external stale-session fixture.
3. Extend the single access primitive with the grant parameter and make `remote-tools` pass the session identity; do not fork the policy.
4. Add the six-tool wire test and the real local server readings above.
5. Only then expose a client setup snippet in Settings; the transport is already present.

No merge is requested by this document. It is a review artifact for #39.
