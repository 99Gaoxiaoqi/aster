// One tool call, described as data.
//
// The agent panel already drew a line per call, but three things about it were the panel's own business
// and could not be tested: what the failure says, whether the line is open, and what an empty result
// means. All three are decided here, so the component is only layout.
//
// Two rules come from the brief and are enforced by tests rather than by care:
//
//   a failed call is distinguishable **in words**. Colour is a second signal, never the only one, because
//   the row has to survive a screenshot, a colour-blind reader and a theme change.
//
//   an empty result is not an empty line. "no output" is a fact; a blank row reads as "still running".

import type { AgentMessage } from '../../shared/types';

export type ToolRowStatus = 'running' | 'failed' | 'done';

/** The prose label the panel shows for a tool. Moved here so the row and the model agree by construction. */
export const toolLabel = (name: string): string => {
  if (name === 'list_tabs') return 'Looking at tabs';
  if (name === 'read_tab') return 'Reading page';
  if (name === 'screenshot_tab') return 'Looking at layout';
  if (name === 'open_tab') return 'Opening a tab';
  if (name === 'navigate_tab') return 'Navigating';
  if (name === 'close_tab') return 'Closing a tab';
  if (name === 'confirm_action') return 'Asking permission';
  if (name === 'fetch_page') return 'Fetching page text';
  if (name === 'list_skills') return 'Checking saved procedures';
  if (name === 'read_skill') return 'Reading a saved procedure';
  return name;
};

/** Images are shown, not printed: a 200 KB data url in a <pre> is not detail, it is noise. */
export const screenshotUrl = (result: unknown): string | null => {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return null;
  const value = (result as Record<string, unknown>).dataUrl;
  return typeof value === 'string' && value.startsWith('data:image/') ? value : null;
};

export const MAX_DETAIL = 700;

/** Pretty JSON, cut at a fixed length. A circular value falls back to `String`, which never throws. */
export const compactJson = (value: unknown): string => {
  try {
    const text = JSON.stringify(value, null, 2);
    if (typeof text !== 'string') return String(value);
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
  } catch {
    return String(value);
  }
};

export interface ToolRowDetail {
  readonly args: string | null;
  readonly text: string | null;
  readonly result: string | null;
  readonly screenshot: string | null;
}

export interface ToolRowView {
  readonly id: string;
  /** The tool's own name, kept for assertions and for the accessible label. */
  readonly name: string;
  readonly heading: string;
  readonly status: ToolRowStatus;
  /** The words on the collapsed line. For a failure this carries the reason, not just "failed". */
  readonly statusLine: string;
  /** Non-null only for a failure: the sentence that says what went wrong. */
  readonly failureLine: string | null;
  readonly durationMs: number | null;
  readonly detail: ToolRowDetail;
  readonly hasDetail: boolean;
}

const hasKeys = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0;

/**
 * The row for one call.
 *
 * `statusLine` is the whole of rule (a): success reads "done", failure reads "failed - <reason>". The
 * reason is the message's own text when there is one, and an explicit sentence when there is not - an
 * empty failure is the case where somebody most needs to know that nothing was reported.
 */
export const rowOf = (message: AgentMessage): ToolRowView => {
  const name = message.toolName ?? 'tool';
  const status: ToolRowStatus =
    message.status === 'running' ? 'running' : message.status === 'error' ? 'failed' : 'done';
  const screenshot = screenshotUrl(message.result);
  const text = message.text.trim() === '' ? null : message.text;
  const failureLine = status === 'failed' ? text ?? 'No reason was reported' : null;

  const detail: ToolRowDetail = {
    args: hasKeys(message.args) ? compactJson(message.args) : null,
    text,
    result: message.result !== undefined && message.result !== null && screenshot === null ? compactJson(message.result) : null,
    screenshot,
  };

  const emptyNote = status === 'running' ? null : text === null && detail.result === null && screenshot === null;

  return {
    id: message.id,
    name,
    heading: toolLabel(name),
    status,
    statusLine:
      status === 'failed'
        ? `failed - ${failureLine ?? ''}`
        : status === 'running'
          ? 'running'
          : emptyNote === true
            ? 'done - no output'
            : 'done',
    failureLine,
    durationMs: message.endedAt !== undefined && message.startedAt > 0 ? message.endedAt - message.startedAt : null,
    detail,
    hasDetail: detail.args !== null || detail.text !== null || detail.result !== null || screenshot !== null,
  };
};
