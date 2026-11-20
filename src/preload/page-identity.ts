// The page-side preload: a second entry point, and the reason it exists.
//
// The shell window gets `preload/index.ts`, which exposes a hundred-odd channels. Pages loaded into a tab
// are external sites, and today they get no preload at all - so "a page cannot reach the shell's API" is
// true only because nobody attached one. That is an accident of wiring, not a property of the structure:
// the next person who attaches the shell preload to a page view hands every site in every tab the ability
// to drive the browser.
//
// This file makes the boundary structural. It is small on purpose:
//
//   * it exposes **nothing** to an ordinary site. No bridge object, no channel, no globals.
//   * on `aster://` pages it exposes one frozen object so the browser's own pages can tell they are
//     managed. Internal pages are ours; an external site never sees it.
//
// A preload that exposes nothing is still worth having: it is the named place where page-side capabilities
// will be added one at a time (`page-keys`, adblock, translations), each one argued for separately, instead
// of the shell's whole API arriving in one step.

/** The single global an internal page may see. Nothing else is added. */
export const PAGE_IDENTITY_GLOBAL = '__asterPage';

/**
 * Whether this document should be told it is managed.
 *
 * Only the browser's own schemes. `https:`, `http:`, `file:` and everything else get nothing - the rule is
 * an allow-list, because a deny-list would hand the object to whatever scheme nobody thought of.
 */
export const shouldExposePageIdentity = (protocol: string): boolean =>
  protocol === 'aster:' || protocol === 'devtools:';

/**
 * The object an internal page sees.
 *
 * Frozen and flat: there is no method to call and nothing to configure, so this cannot become a capability
 * by accident. It exists so an internal page can check "am I running inside Aster" without guessing from
 * the url, which a redirect could change.
 */
export const pageIdentity = (): { readonly entry: 'page-identity' } => ({ entry: 'page-identity' });

/**
 * What this slice needs: one bridge and the protocol of the document it is being installed into.
 */
export interface IdentityEnv {
  readonly bridge: { exposeInMainWorld: (key: string, api: unknown) => void };
  readonly protocol: string;
}

/**
 * Installs the identity object, once per page.
 *
 * Takes its environment as an argument: how the bridge is obtained is the entry point's business (and it is
 * the part that was wrong once - a sandboxed preload has no contextBridge global). Keeping it out of here is
 * why this slice can be tested without Electron at all.
 */
export const installPageIdentity = (env: IdentityEnv): void => {
  if (!shouldExposePageIdentity(env.protocol)) return;
  env.bridge.exposeInMainWorld(PAGE_IDENTITY_GLOBAL, Object.freeze(pageIdentity()));
};