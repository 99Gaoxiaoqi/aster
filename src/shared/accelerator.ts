/**
 * How a key combination is written for the person reading it.
 *
 * The action table spells its keys the way Electron does - `CmdOrCtrl+Shift+T` - because that is the form the
 * main process matches against. It is not a form anybody reads: on Windows the menu showed `CmdOrCtrl+W`, which
 * is both wrong for the platform and wider than `Ctrl+W` by the width of "CmdOrCtrl" - and in the tab menu that
 * width comes straight out of the label column.
 *
 * So the mapping is one table over the two platforms that matter, applied to every surface. A per-surface
 * `replace('CmdOrCtrl', 'Ctrl')` is how the palette came to say Ctrl on a Mac while the tab menu said
 * CmdOrCtrl: two spellings of the same fact, disagreeing.
 */

/** The platform names the table is keyed by: macOS writes symbols, everything else writes words. */
export type AcceleratorPlatform = 'mac' | 'other'

const MODIFIERS: Record<AcceleratorPlatform, Record<string, string>> = {
  // No `+` between the symbols: that is how macOS writes a shortcut in a menu, and the three glyphs read as
  // one key. The arrow keys keep their names, since there is no glyph for them.
  mac: { CmdOrCtrl: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' },
  other: { CmdOrCtrl: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift' }
}

const PLATFORM_STYLE: Record<AcceleratorPlatform, { join: string }> = {
  mac: { join: '' },
  other: { join: '+' }
}

/**
 * The platform the renderer is running on.
 *
 * `navigator.platform` rather than the user agent: both are deprecated on paper, both are still filled in by
 * Chromium, and the platform string is the one that does not also describe the engine.
 */
export const currentAcceleratorPlatform = (): AcceleratorPlatform =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '') ? 'mac' : 'other'

/**
 * One accelerator in the reader's words, or null when the action has no key of its own.
 *
 * Unknown tokens are passed through: a key this table has never heard of is better shown as written than
 * silently dropped from a menu.
 */
export const acceleratorText = (
  accelerator: string | null | undefined,
  platform: AcceleratorPlatform = currentAcceleratorPlatform()
): string | null => {
  if (accelerator === null || accelerator === undefined || accelerator === '') return null
  const style = PLATFORM_STYLE[platform]
  const words = MODIFIERS[platform]
  const parts = accelerator.split('+')
  if (platform === 'mac') {
    // macOS writes modifiers in a fixed order: Control, Option, Shift, Command.
    const order = ['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl']
    const modifiers = parts.filter((part) => order.includes(part)).sort((a, b) => order.indexOf(a) - order.indexOf(b))
    const rest = parts.filter((part) => !order.includes(part))
    return [...modifiers, ...rest].map((part) => words[part] ?? part).join(style.join)
  }
  return parts.map((part) => words[part] ?? part).join(style.join)
}
