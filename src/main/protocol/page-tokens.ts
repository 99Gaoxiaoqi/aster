/**
 * The palette block every generated page prefixes.
 *
 * Every generated page shares this table - the history page, the bookmarks page, the unknown-address
 * page, the activity and downloads pages - so a page carrying its own `:root` is the drift
 * `inline-theme-parity` reports. The one declaration here that is not a colour is `--font-scale`:
 * the pages are separate documents and cannot see the renderer's value, so `pageTokens(scale)`
 * substitutes this line at render time.
 *
 * Why this file and not `index.ts`: the table is page material, and the pages live under
 * `src/main/protocol/pages/`. `src/main/page-tokens.ts` owns the arithmetic and the checks; this
 * file owns the table itself. The five gates that read the table by name were moved with it.
 */

import { applyFontScale, assertFontScaleAnchor } from '../page-tokens'

export const PAGE_TOKENS = `
  :root {
    color-scheme: light;
    --backboard: #f5f5f5;
    --surface: #ffffff;
    --surface-secondary: #f4f4f4;
    --surface-raised: #ffffff;
    --border: #d6d6d6;
    --border-strong: #c5c5c5;
    --separator: #e0e0e0;
    --ink: #1a1a1a;
    --ink-muted: #4a4a4a;
    --ink-faint: #565656;
    --accent: #0d6ac4;
    --accent-ink: #ffffff;
    --accent-wash: #0d6ac41a;
    --danger: #d32f3f;
    --danger-text: #a82537;
    --danger-line: #d32f3f45;
    --danger-surface: #fdecee;
    --wash: #00000008;
    --hover: #00000012;
    --control-rest: #00000014;
    --control-hover: #0000001f;
    /* Generated pages are separate documents: the renderer's --font-scale cannot reach them, so the
       page's type scale is multiplied by this local 1. Its absence made every reader font-size invalid. */
    --font-scale: 1;
    --radius-sm: 4px;
    --radius-md: 8px;
    --radius-lg: 12px;
    /* Motion: the same five tiers and two curves as the shell, because these pages cannot load the
       shell's stylesheet. tests/motion.test.ts keeps the copy equal to MOTION_MS. */
    --motion-instant: 80ms;
    --motion-fast:    120ms;
    --motion-hover:   150ms;
    --motion-base:    180ms;
    --motion-slow:    260ms;
    --motion-off:     1ms;
    --motion-ease:    cubic-bezier(0.2, 0.8, 0.2, 1);
    --motion-ease-in: cubic-bezier(0.4, 0, 1, 1);
  }

  /* Dark follows the app: main sets nativeTheme.themeSource from the appearance setting, so a page
     that asks prefers-color-scheme gets the theme the user picked, not the one Windows happens to
     be in. Values are the same as [data-theme='dark'] in the renderer's stylesheet. */
  @media (prefers-color-scheme: dark) {
    :root {
      color-scheme: dark;
      --backboard: #0d1420;
      --surface: #16202e;
      --surface-secondary: #1b2431;
      --surface-raised: #24303f;
      --border: #33404f;
      --border-strong: #41505f;
      --separator: #2b3646;
      --ink: #ededed;
      --ink-muted: #b4b4b4;
      --ink-faint: #9a9a9a;
      --accent: #4ba3ff;
      --accent-ink: #08131f;
      --accent-wash: #4ba3ff1f;
      --danger: #ff6b7a;
      --danger-text: #ffa8b0;
      --danger-line: #ff6b7a55;
      --danger-surface: #3a1a20;
      --danger-ink: #ffd0d4;
      --wash: #ffffff08;
      --hover: #ffffff14;
      --control-rest: #ffffff14;
      --control-hover: #ffffff1f;
      --radius-sm: 4px;
      --radius-md: 8px;
      --radius-lg: 12px;
    }
  }

  /* The same floor the shell applies: these pages own their own animations, so the query travels
     with them. 1ms keeps transition/animation end events firing. */
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: var(--motion-off) !important;
      animation-iteration-count: 1 !important;
      transition-duration: var(--motion-off) !important;
    }
  }
`

// Runs at import: an anchor that no longer matches must fail the main process, not the first page.
assertFontScaleAnchor(PAGE_TOKENS)

/** The table with its font scale substituted; every page prefixes this. */
export const pageTokens = (scale: number): string => applyFontScale(PAGE_TOKENS, scale)
