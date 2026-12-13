/**
 * The address bar's suggestion list, on its own.
 *
 * It was the last 23 lines of a 159-line block inside `Topbar`, which made the one part with keyboard state
 * (`data-active`) the hardest to find. The strip owns nothing here: it draws the rows it is handed and reports
 * the one a pointer picked.
 *
 * `data-active` rather than `aria-selected` is carried over unchanged - the list has never announced its
 * selection to a screen reader, and fixing that is a behaviour change that would show up in the pixel diff of a
 * move that is only supposed to move code.
 */
import type { SuggestionRow } from './address-suggest'
import { useTranslate } from './use-i18n'

export function AddressSuggestions({
  open,
  rows,
  activeIndex,
  onChoose
}: {
  open: boolean
  rows: readonly SuggestionRow[]
  activeIndex: number | null
  onChoose: (value: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!open) return null
  return (
    <ul className="address-suggest" role="listbox">
      {rows.map((row, index) => (
        <li key={row.key}>
          {/* onMouseDown, not onClick: the input loses focus first and the list unmounts before a click can
              land, which is the classic "the dropdown disappears when I click it". */}
          <button
            className="palette-row"
            data-active={index === activeIndex}
            onMouseDown={(event) => {
              event.preventDefault()
              onChoose(row.value)
            }}
            role="option"
            type="button"
          >
            <span className="palette-label">{row.text}</span>
            {row.kind === 'search' ? <span className="palette-detail">{t('chrome.searchKind')}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  )
}
