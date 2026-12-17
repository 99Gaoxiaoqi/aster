import type { PromptRequest } from '../shared/types'

/** The attributes of a page reference, escaped so a title with a quote cannot break the block. */
const attribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * What the model receives for a user turn.
 *
 * The display keeps the user's words alone; this adds the facts the model needs and the panel shows
 * as chips: which tab they were looking at, which pages they quoted, which local skill was chosen.
 */
export function wireTextFor(request: PromptRequest): string {
  const blocks: string[] = [request.text]
  if (request.activeTabId != null) blocks.push(`<active-tab id="${request.activeTabId}" />`)
  if (request.references && request.references.length > 0) {
    blocks.push(
      request.references
        .map(
          (reference) =>
            `<tab${reference.tabId == null ? '' : ` id="${reference.tabId}"`} title="${attribute(reference.title)}" url="${attribute(reference.url)}" />`
        )
        .join('\n')
    )
  }
  if (request.skill) {
    blocks.push(
      `<skill name="${attribute(request.skill)}" instruction="Read this skill with read_skill before answering." />`
    )
  }
  return blocks.join('\n\n')
}
