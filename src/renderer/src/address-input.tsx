/**
 * The address field and the offer card that hangs off it.
 *
 * This is the high-coupling half of `Topbar`'s old 128-line address block: eleven pieces of Topbar state and six
 * callbacks, all of them describing a field the person is typing in. They stay Topbar's - moving `address` or
 * `suggestRows` into the store would change where the state lives, which is a different change from moving code.
 *
 * `enterTarget` and `nextIndex` come along because they are the rules for the keys, and rules belong with the
 * thing they govern.
 */
import { SkillSchedulePicker } from './skill-schedule-picker'
import { enterTarget, nextIndex, type SuggestionRow } from './address-suggest'
import { useTranslate } from './use-i18n'
import type { offerForSite } from '../../shared/skill-suggestions'
import type { SchedulePick } from '../../shared/skill-schedule'

type SiteOffer = ReturnType<typeof offerForSite>

export function AddressInput({
  address,
  onAddress,
  suggestOpen,
  suggestRows,
  suggestIndex,
  onSuggestIndex,
  closeSuggestions,
  chooseRow,
  navigate,
  inputRef,
  siteHost,
  siteOffer,
  offerOpen,
  onOfferOpen,
  offerBusy,
  offerPick,
  onOfferPick,
  takeSiteOffer,
  dismissSiteOffer
}: {
  address: string
  onAddress: (value: string) => void
  suggestOpen: boolean
  suggestRows: readonly SuggestionRow[]
  suggestIndex: number
  onSuggestIndex: (index: number) => void
  closeSuggestions: () => void
  chooseRow: (value: string) => void
  navigate: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
  siteHost: string
  siteOffer: SiteOffer
  offerOpen: boolean
  onOfferOpen: (next: (open: boolean) => boolean) => void
  offerBusy: boolean
  offerPick: SchedulePick
  onOfferPick: (pick: SchedulePick) => void
  takeSiteOffer: (tryIt: boolean) => void
  dismissSiteOffer: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      <label className="address">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="4" y="10" width="16" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
        <input
          aria-autocomplete="list"
          aria-expanded={suggestOpen}
          autoComplete="off"
          onChange={(event) => onAddress(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              onSuggestIndex(nextIndex(suggestIndex, suggestRows.length, 1))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              onSuggestIndex(nextIndex(suggestIndex, suggestRows.length, -1))
              return
            }
            if (event.key === 'Escape') {
              closeSuggestions()
              return
            }
            if (event.key === 'Enter') {
              // A highlighted row wins; with no highlight the address bar's own rule decides, which is
              // why enterTarget returns null instead of repeating the typed text.
              const target = enterTarget(suggestRows, suggestIndex)
              if (target !== null) chooseRow(target)
              else navigate()
            }
          }}
          placeholder={t('chrome.addressPlaceholder')}
          ref={inputRef}
          spellCheck={false}
          value={address}
        />
      </label>
      {siteOffer !== undefined ? (
        <div className="address-offer">
          <button
            aria-expanded={offerOpen}
            aria-label={t('sidebar.skillSuggestions')}
            className="nav-button sparkle"
            disabled={offerBusy}
            onClick={() => onOfferOpen((open) => !open)}
            title={t('suggestions.whySite', { count: siteOffer.recentCount, site: siteOffer.site ?? siteHost })}
            type="button"
          >
            <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
          </button>
          {offerOpen ? (
            <div className="address-offer-card" role="dialog">
              <p>{t('suggestions.whySite', { count: siteOffer.recentCount, site: siteOffer.site ?? siteHost })}</p>
              <p className="address-offer-text">{siteOffer.text}</p>
              {/* Same sentence the skills page puts on its card, and the same key: a wait that says
                  nothing but "disabled" is the "grey and unexplained" shape this round is about. */}
              {offerBusy ? <p className="address-offer-status" role="status">{t('skills.noticed.writing')}</p> : null}
              <div className="address-offer-actions">
                <SkillSchedulePicker disabled={offerBusy} onChange={onOfferPick} pick={offerPick} />
                <button className="skills-button" disabled={offerBusy} onClick={() => takeSiteOffer(true)} type="button">
                  {t('skills.offer.tryIt')}
                </button>
                <button className="skills-action" disabled={offerBusy} onClick={() => takeSiteOffer(false)} type="button">
                  {t('skills.offer.save')}
                </button>
                <button className="skills-action" onClick={dismissSiteOffer} type="button">
                  {t('skills.offer.dismiss')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
