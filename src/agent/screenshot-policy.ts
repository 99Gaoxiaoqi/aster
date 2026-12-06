/**
 * What happens to a screenshot: does the model actually see it, or only the user?
 *
 * Today the answer is "only the user", and the model is not told. `screenshot_tab` returns a data URL,
 * `index.ts` replaces it with the string `[screenshot shown to the user in Aster]` before the result goes
 * into the wire history, and the tool description says "screenshot_tab for visual layout". A model that
 * reads the description and calls the tool gets a sentence saying a picture exists; it cannot see the
 * picture, and nothing in the result says so. That is the same defect as a handler returning success
 * without writing the file: **the caller cannot tell "it worked" from "it did nothing"**.
 *
 * This module is the decision, and nothing else: given what was captured, say whether the model gets the
 * image, or only a notice - and always give **a sentence the model can act on**. The notice is not a
 * courtesy. A model told "you did not see it" will ask the user; a model told nothing will describe a
 * layout it never saw, in confident prose, and the user has no way to know.
 */

import { OMITTED_IMAGE_NOTICE } from '../shared/engines'

export type ScreenshotVerdictKind = 'model' | 'user-only'

export interface ScreenshotVerdict {
  kind: ScreenshotVerdictKind
  /** Machine-readable cause, for a log or a test name. */
  code: 'ok' | 'unsupported-type' | 'too-large' | 'too-many-pixels' | 'model-no-images'
  /**
   * What the model is told, in every case. For `model` it is a short description of what it is looking
   * at; for `user-only` it must say that the picture was **not** delivered - the model may not infer
   * otherwise from a result that otherwise looks successful.
   */
  notice: string
}

export interface CaptureMeta {
  /** As reported by the capture, e.g. `image/png`. */
  mimeType: string
  /** Size of the encoded image, not of the base64 string that carries it. */
  byteLength: number
  width: number
  height: number
}

/** The image types the providers this app talks to accept as an image part. */
export const ACCEPTED_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp']

/**
 * 4 MiB of encoded bytes.
 *
 * The providers' own limit is around 5 MB of the *base64* payload, which is about 3.7 MiB of image; 4 MiB
 * is deliberately below the ceiling rather than at it, because a request that is rejected for size costs a
 * whole turn and returns an error the model cannot fix.
 */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024

/** Beyond this, detail is lost anyway once the provider resizes; sending more is cost without information. */
export const MAX_IMAGE_EDGE = 4096

export const MAX_IMAGE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE

/**
 * A description that never claims more than it knows.
 *
 * The capture path in `index.ts` builds this from the data URL, and the capture itself does not report
 * dimensions - so `width` and `height` arrive as 0 today. Printing "0×0" would be a false statement to the
 * model about a picture it is about to look at; saying "dimensions unknown" is true and tells a reader that
 * the pixel rule below cannot have run.
 */
const describe = (meta: CaptureMeta): string => {
  const size = meta.width > 0 && meta.height > 0 ? meta.width + '×' + meta.height : 'dimensions unknown'
  return size + ' ' + meta.mimeType + ', ' + Math.round(meta.byteLength / 1024) + ' KB'
}

/**
 * Decide, and say why.
 *
 * Order matters: an unsupported type is reported before size, because "too large" would suggest retrying
 * with a smaller capture when the type is the reason no size would ever work.
 */
export const decideScreenshot = (
  meta: CaptureMeta,
  options: { supportsImages?: boolean } = {}
): ScreenshotVerdict => {
  if (options.supportsImages === false) {
    // The first question, not the last: a text-only model cannot take any size or type, so a size
    // rule would send the reader looking for a smaller capture that can never help.
    return {
      kind: 'user-only',
      code: 'model-no-images',
      notice:
        'The screenshot was shown to the user but NOT to you: the configured model does not accept ' +
        'image input (' +
        OMITTED_IMAGE_NOTICE +
        '). Read the page text instead, or switch to a model that supports images.'
    }
  }

  if (!ACCEPTED_IMAGE_TYPES.includes(meta.mimeType)) {
    return {
      kind: 'user-only',
      code: 'unsupported-type',
      notice:
        'The screenshot was shown to the user but NOT to you: the image type ' +
        meta.mimeType +
        ' is not one the model API accepts, so no retry with a different size would help. ' +
        'If you need the layout, ask the user what it looks like or read the page text instead.',
    }
  }

  if (meta.byteLength > MAX_IMAGE_BYTES) {
    return {
      kind: 'user-only',
      code: 'too-large',
      notice:
        'The screenshot was shown to the user but NOT to you: it is ' +
        describe(meta) +
        ', above the ' +
        Math.round(MAX_IMAGE_BYTES / 1024 / 1024) +
        ' MB limit. Do not describe this page\u2019s layout from memory; take a capture of a smaller region, ' +
        'or read the page text instead.',
    }
  }

  if (meta.width * meta.height > MAX_IMAGE_PIXELS) {
    return {
      kind: 'user-only',
      code: 'too-many-pixels',
      notice:
        'The screenshot was shown to the user but NOT to you: it is ' +
        describe(meta) +
        ', above the ' +
        MAX_IMAGE_EDGE +
        '-pixel edge limit. Ask for a smaller region, or read the page text instead.',
    }
  }

  return {
    kind: 'model',
    code: 'ok',
    notice: 'You are looking at a screenshot of the tab: ' + describe(meta) + '.',
  }
}

/**
 * Whether a result should carry the image itself.
 *
 * Kept as a separate, tiny function because the two questions get confused: "should the model see it" is a
 * policy; "does the payload include it" is plumbing. A caller that inlines the image and then decides the
 * model should not see it has already paid the cost of carrying it.
 */
export const shouldSendImage = (verdict: ScreenshotVerdict): boolean => verdict.kind === 'model'

export interface CaptureForModel {
  notice: string
  image?: { mediaType: string; data: string }
}

/**
 * What the model is told about a `screenshot_tab` result, and whether the bytes go with it.
 *
 * Here rather than at the call site because the shape knowledge (data URL, dimensions) and the policy
 * are the same decision: split across two files, the parse kept working while the policy learned a
 * new reason to withhold. `supportsImages` is the provider setting; `false` means the picture stays
 * with the user whatever its size or type.
 */
export function captureForModel(result: unknown, supportsImages: boolean): CaptureForModel | null {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return null
  const record = result as Record<string, unknown>
  const dataUrl = typeof record.dataUrl === 'string' ? record.dataUrl : ''
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  const meta: CaptureMeta = {
    mimeType: match?.[1] ?? 'unknown',
    byteLength: match?.[2] === undefined ? 0 : Math.floor((match[2].length * 3) / 4),
    width: typeof record.width === 'number' ? record.width : 0,
    height: typeof record.height === 'number' ? record.height : 0
  }
  const verdict = decideScreenshot(meta, { supportsImages })
  if (!shouldSendImage(verdict) || match === null) return { notice: verdict.notice }
  return { notice: verdict.notice, image: { mediaType: match[1] ?? 'image/png', data: match[2] ?? '' } }
}
