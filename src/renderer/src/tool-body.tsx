import { useState } from 'react';

import { useTranslate } from './use-i18n';

/** A body longer than this collapses to a preview with a "show all" affordance, even expanded. */
export const MAX_TOOL_BODY_LINES = 12;

/**
 * One block of tool output, bounded.
 *
 * A `read_file` result can be hundreds of lines, and a transcript row remembers its expanded state
 * across reloads - together they leave a wall of source sitting in the panel forever. The row's
 * fold decides whether the body is shown at all; this bound decides how much a shown body takes:
 * the first lines carry the shape of the answer (a path, a JSON head, the first statement), and one
 * button reveals the rest in place for the rare case someone really reads it here.
 *
 * The reveal lives in its own component file so `tool-row.tsx` stays presentational (the fold is
 * content, not component state); this state is a view concern with no persistence on purpose.
 */
export function ToolBody({ text, className }: { readonly text: string; readonly className: string }) {
  const t = useTranslate();
  const [full, setFull] = useState(false);
  const lines = text.split('\n');
  if (full || lines.length <= MAX_TOOL_BODY_LINES) {
    return <div className={className}>{text}</div>;
  }
  return (
    <div className={`${className} tool-body-capped`}>
      {lines.slice(0, MAX_TOOL_BODY_LINES).join('\n')}
      <button className="tool-body-more" onClick={() => setFull(true)} type="button">
        {t('tool.showAllLines', { count: lines.length })}
      </button>
    </div>
  );
}
