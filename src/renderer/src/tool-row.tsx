import { memo, useCallback, useMemo, useState } from 'react';

import type { AgentMessage } from '../../shared/types';
import { ToolBody } from './tool-body';
import { rowOf } from './tool-row-model';
import { browserStorage, expandedFor, setExpandedFor, type StorageLike } from './tool-row-state';
import { subagentsOf } from '../../shared/agent-subagents';
import { useTranslate } from './use-i18n';

/**
 * One tool call, as a line.
 *
 * Layout only: `rowOf` decides the words, `tool-row-state` remembers whether the line is open, and this
 * file draws. The `<details>` element is **controlled** (`open` comes from a prop), which is what makes
 * the folded state survive a reload instead of resetting whenever the message list is replaced.
 *
 * The classes are the ones the panel already styles (`.tool-details`, `.tool-head`, `.tool-name`,
 * `.tool-status`, `.tool-time`, `.tool-body`, `.tool-screenshot`), so no new CSS comes with this file.
 *
 * `ToolRow` is memoised: a folded row only renders its summary, and `rowOf` is asked for detail only
 * while the row is open (collapsed rows never pretty-print their arguments or result).
 */
const ToolRowImpl = ({
  message,
  expanded,
  enter = false,
  onToggle,
}: {
  readonly message: AgentMessage;
  readonly expanded: boolean;
  /** True only for a row appended to a transcript already on screen; history restores do not move. */
  readonly enter?: boolean;
  readonly onToggle: (open: boolean) => void;
}): React.ReactElement => {
  const t = useTranslate();
  const row = rowOf(message, t, expanded);
  const helpers = subagentsOf(message.details);
  return (
    <article className={`message tool ${message.status ?? 'done'}${enter ? ' message-enter' : ''}`}>
      <details
        className="tool-details"
        onToggle={(event) => onToggle(event.currentTarget.open)}
        open={expanded}
      >
        <summary aria-label={`${row.heading} (${row.name}, ${row.statusLine})`} className="tool-head">
          <span aria-hidden="true" className="tool-caret" />
          <span className="tool-name">{row.heading}</span>
          {/* The status is words, not colour: a failed row says "failed - <reason>" even in a
              screenshot, and the reason is on the collapsed line rather than hidden behind the caret. */}
          <span className="tool-status">{row.statusLine}</span>
          {row.durationMs === null ? null : <span className="tool-time">{row.durationMs} ms</span>}
        </summary>
        {helpers === null ? null : (
          <div className="subagent-rows">
            {helpers.subagents.map((helper, index) => (
              <div className={`subagent-row ${helper.status}`} key={`${helpers.callId}-${index}`}>
                <span className="subagent-name">{helper.name}</span>
                <span className="subagent-status">{t(`subagent.${helper.status}`)}</span>
                {helper.step === undefined ? null : (
                  <span className="subagent-step">
                    {t('subagent.step', { tool: helper.step, target: helper.stepTarget ?? '' })}
                  </span>
                )}
                <span className="subagent-count">{t('subagent.steps', { count: helper.steps })}</span>
                {helper.status === 'running' || helper.status === 'queued' ? (
                  <button
                    className="subagent-stop"
                    onClick={() => {
                      void window.aster.agent.stopSubagent({ callId: helpers.callId, index }).catch(() => undefined);
                    }}
                    type="button"
                  >
                    {t('subagent.stop')}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {row.detail.args === null ? null : <ToolBody className="tool-body" text={row.detail.args} />}
        {row.detail.text === null ? null : <ToolBody className="tool-body" text={row.detail.text} />}
        {row.detail.result === null ? null : <ToolBody className="tool-body" text={row.detail.result} />}
        {row.detail.screenshot === null ? null : (
          <img alt={t('tool.screenshotAlt')} className="tool-screenshot" src={row.detail.screenshot} />
        )}
      </details>
    </article>
  );
};

/**
 * The same row, wired to a storage.
 *
 * The storage is a prop rather than a module-level `localStorage` read so that a test can hand in a fake
 * one, and so that a page without storage degrades to "collapsed" instead of throwing during render.
 * Memoised: an unchanged message (same reference after `stabilizeMessages`) and the same fold state
 * skip the whole row.
 */
const PersistedToolRowImpl = ({
  message,
  storage,
  enter = false,
}: {
  readonly message: AgentMessage;
  /** Defaults to the browser's storage. Tests pass a map-backed stand-in. */
  readonly storage?: StorageLike | null;
  /** True only for a row appended after the transcript was on screen; a restore stays still. */
  readonly enter?: boolean;
}): React.ReactElement => {
  const resolved = useMemo(() => (storage === undefined ? browserStorage() : storage), [storage]);
  const [expanded, setExpanded] = useState(() => expandedFor(resolved, message.id));
  const onToggle = useCallback(
    (open: boolean) => {
      setExpanded(open);
      setExpandedFor(resolved, message.id, open);
    },
    [resolved, message.id]
  );
  return (
    <ToolRow
      expanded={expanded}
      enter={enter}
      message={message}
      onToggle={onToggle}
    />
  );
};

export const ToolRow = memo(ToolRowImpl);
export const PersistedToolRow = memo(PersistedToolRowImpl);
