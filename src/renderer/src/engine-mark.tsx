/**
 * The 16px monochrome mark that sits before an engine's name.
 *
 * Not a logo: Aster ships one monochrome glyph set, and the four runners' official marks are neither
 * licensed for this use nor drawable in a single stroke. These are shapes that tell the rows apart at
 * a glance while the name next to them carries the meaning - which is why every mark is
 * `aria-hidden` and removing all four leaves the menu readable.
 *
 * The two in-app runners share one mark on purpose: `pi` and `direct` are two ways to run the same
 * product, not two products. A mark per runner would say they were different things.
 */
import type { ReactNode } from 'react'

import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE } from '../../shared/engines'

/** 8-spoke asterisk: the in-app runners. */
const ASTER = 'M12 3v18M3 12h18M5.64 5.64l12.72 12.72M18.36 5.64 5.64 18.36'
/** A chevron pointing into a corner: Claude Code. */
const CLAUDE = 'M5 5h9a5 5 0 0 1 0 10H9l-4 4'
/** A hexagon: Codex. */
const CODEX = 'M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6Z'
/** A ring: an engine this build has no mark for. Never pretends to be one of the four. */
const UNKNOWN = 'M12 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z'

const MARK_OF: Readonly<Record<string, string>> = {
  [PI_ENGINE]: ASTER,
  [DIRECT_ENGINE]: ASTER,
  [CLAUDE_ENGINE]: CLAUDE,
  [CODEX_ENGINE]: CODEX
}

export function EngineMark({ engineId }: { engineId: string | undefined }): ReactNode {
  return (
    <svg
      aria-hidden="true"
      className="engine-mark"
      fill="none"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 24 24"
      width="16"
    >
      <path d={engineId === undefined ? UNKNOWN : (MARK_OF[engineId] ?? UNKNOWN)} />
    </svg>
  )
}
