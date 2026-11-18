import { useEffect, useRef } from 'react';

import type { PanelTrust } from './site-panel-model';
import { panelModel } from './site-panel-model';
import { useTranslate } from './use-i18n';

/**
 * The certificate panel behind the address bar's lock icon.
 *
 * Every sentence comes from the catalog and every value comes from the main process; this component
 * decides nothing about trust. A field the certificate did not carry is drawn as "unknown" rather than
 * as an empty cell, because an empty cell reads as "nothing to report" and that is a claim.
 *
 * Styling reuses the address dropdown's surface (`.address-suggest`), which is already the absolutely
 * positioned panel anchored to `.address-wrap`. No new CSS: the layout belongs to whoever owns it.
 */
export const SitePanel = ({
  trust,
  onClose,
}: {
  readonly trust: PanelTrust | null;
  readonly onClose: () => void;
}): React.ReactElement => {
  const t = useTranslate();
  const model = panelModel(trust);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    const onPointer = (event: PointerEvent): void => {
      const node = root.current;
      if (node !== null && !node.contains(event.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [onClose]);

  const value = (cell: ReturnType<typeof panelModel>['rows'][number]['value']): string => {
    if (cell.kind === 'text') return cell.text;
    if (cell.kind === 'date') return new Date(cell.at).toLocaleString();
    return t('site.value.unknown');
  };

  return (
    <div aria-label={t('site.panel.label')} className="address-suggest" ref={root} role="dialog">
      <div className="peek-title">{t(model.headingKey)}</div>
      {model.detailKey === null ? null : <div className="peek-url">{t(model.detailKey)}</div>}
      <dl className="permission-rows">
        {model.rows.map((row) => (
          <div key={row.labelKey}>
            <dt>{t(row.labelKey)}</dt>
            <dd>{value(row.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
};
