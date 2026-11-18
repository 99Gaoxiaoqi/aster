/**
 * @kind regression
 *
 * Thumbnails: which pages may be captured, how big, how many, and what leaves the cache.
 *
 * The two rules worth defending are both about not showing something wrong: an empty capture is dropped rather
 * than stored as a blank thumbnail, and an internal page is never captured at all. The cap is checked against the
 * exported constant rather than a second number, so a change to the limit cannot leave the eviction rule behind.
 *
 * Not covered: the capture itself (`webContents.capturePage`) and the hover card that shows the result.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_PREVIEWS,
  PREVIEW_WIDTH,
  canPreview,
  previewFor,
  previewTheme,
  toPreviewEntry,
  upsertPreview,
  type PreviewEntry
} from '../src/main/page-previews';

const entry = (url: string, capturedAt: number): PreviewEntry => ({
  url,
  dataUrl: 'data:image/png;base64,AAAA',
  capturedAt,
  width: PREVIEW_WIDTH
});

test('only http(s) pages are previewable, and internal pages never are', () => {
  assert.equal(canPreview('https://example.com/'), true);
  assert.equal(canPreview('http://example.com/'), true);
  // A url that merely contains "aster://" is still a normal page.
  assert.equal(canPreview('https://example.com/?next=aster://settings'), true);
  assert.equal(canPreview('aster://settings/'), false);
  assert.equal(canPreview('file:///C:/private.txt'), false);
  assert.equal(canPreview(''), false);
});

test('the capture width and cache cap come from the exported constants', () => {
  assert.equal(PREVIEW_WIDTH, 640);
  assert.equal(MAX_PREVIEWS, 24);
  const full = Array.from({ length: MAX_PREVIEWS }, (_, index) => entry(`https://example.com/${index}`, index));
  const afterOneMore = upsertPreview(full, entry('https://example.com/new', MAX_PREVIEWS));
  assert.equal(afterOneMore.length, MAX_PREVIEWS);
  // The oldest left; the newest stayed.
  assert.equal(previewFor(afterOneMore, 'https://example.com/0'), undefined);
  assert.notEqual(previewFor(afterOneMore, 'https://example.com/new'), undefined);
});

test('re-capturing the same page replaces its entry instead of adding a second one', () => {
  const first = upsertPreview([entry('https://example.com/a', 1), entry('https://example.com/b', 2)], entry('https://example.com/a', 3));
  assert.equal(first.length, 2);
  assert.equal(previewFor(first, 'https://example.com/a')?.capturedAt, 3);
});

test('dark mode captures on dark, so the thumbnail matches the window it appears in', () => {
  assert.equal(previewTheme(true), 'dark');
  assert.equal(previewTheme(false), 'light');
});

test('a capture that produced no image is dropped instead of shown as a blank page', () => {
  // capturePage can resolve with an empty image before a page paints. Storing it would look like a broken page
  // with no way to tell the two apart later.
  assert.equal(toPreviewEntry('https://example.com/', '', 1), undefined);
  assert.equal(toPreviewEntry('https://example.com/', 'data:,', 1), undefined);
  assert.notEqual(toPreviewEntry('https://example.com/', 'data:image/png;base64,AAAA', 1), undefined);
});

test('a page that cannot be previewed is not stored even if a capture arrived', () => {
  assert.equal(toPreviewEntry('aster://settings/', 'data:image/png;base64,AAAA', 1), undefined);
  assert.equal(toPreviewEntry('chrome://gpu', 'data:image/png;base64,AAAA', 1), undefined);
});
