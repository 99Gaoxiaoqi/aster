/**
 * @kind regression
 *
 * The settings store is a file a person can edit by hand, so every test here is about what happens
 * when the file is not what the app wrote: missing, truncated, half-valid, or carrying a key nothing
 * understands. A store that resets everything on one bad field is worse than no store, because the
 * loss is silent.
 *
 * Landed green on the first run. Promote to `@kind detection` only after a red on the real tree is
 * recorded here with the commit it happened at.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { after } from 'node:test';

/**
 * Scratch directories are tracked and removed when the run ends.
 *
 * This file used to create a directory per test and never delete one: a full suite left hundreds of empty
 * folders in %TEMP%, and nothing went red about it. Litter is not a result, and a cleanup that fails must
 * not turn a green run red - hence the swallowed error.
 */
const createdDirs: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Litter, not a result.
    }
  }
});
import {
  APPEARANCE_DEFAULTS,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  SettingsStore,
  sanitizeAppearance,
} from '../src/main/settings-store';

/** Each case gets its own file so the tests cannot see each other's values. */
const freshStore = (seed?: string): { store: SettingsStore; file: string } => {
  const dir = scratchDir('aster-settings-');
  const file = path.join(dir, 'settings.json');
  if (seed !== undefined) writeFileSync(file, seed, 'utf8');
  return { store: new SettingsStore(file), file };
};

const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

test('a missing file gives the defaults, not an empty object', () => {
  const { store } = freshStore();
  assert.deepEqual(store.getAppearance(), APPEARANCE_DEFAULTS);
});

test('an invalid value falls back per key, and the keys around it survive', () => {
  const { store } = freshStore(
    JSON.stringify({
      appearance: {
        theme: 'chartreuse',
        fontScale: 1.3,
        newTabUrl: 'https://a.example',
        homepageUrl: '',
        agentPanelOpen: false,
      },
    }),
  );
  const appearance = store.getAppearance();
  assert.equal(appearance.theme, APPEARANCE_DEFAULTS.theme, 'an unknown theme must not be adopted');
  assert.equal(appearance.fontScale, 1.3, 'a valid neighbour must not be reset by the invalid one');
  assert.equal(appearance.newTabUrl, 'https://a.example');
  assert.equal(appearance.agentPanelOpen, false);
});

test('a truncated file gives the defaults instead of throwing', () => {
  const { store } = freshStore('{"appearance": {"theme": "dark"');
  assert.deepEqual(store.getAppearance(), APPEARANCE_DEFAULTS);
});

test('the store writes what it will read back, and nothing else', () => {
  const { store, file } = freshStore();
  store.setAppearance({ theme: 'dark', agentPanelOpen: false });

  const onDisk = readJson(file).appearance as Record<string, unknown>;
  assert.equal(onDisk.theme, 'dark');

  const reopened = new SettingsStore(file);
  assert.deepEqual(reopened.getAppearance(), { ...APPEARANCE_DEFAULTS, theme: 'dark', agentPanelOpen: false });
});

test('a key the app does not know is ignored rather than persisted', () => {
  const { store, file } = freshStore();
  store.setAppearance({ theme: 'light', ...({ nonsense: 'yes' } as Record<string, unknown>) });

  const stored = readJson(file).appearance as Record<string, unknown>;
  assert.equal(stored.nonsense, undefined, 'an unknown key must not reach the file');
  assert.equal(stored.theme, 'light');
});

test('an address with a control character is refused, because it is used as a URL', () => {
  const appearance = sanitizeAppearance({
    newTabUrl: 'https://a.example/\nnavigate-to',
    homepageUrl: 'https://ok.example',
  });
  assert.equal(appearance.newTabUrl, APPEARANCE_DEFAULTS.newTabUrl, 'a newline in an address is not an address');
  assert.equal(appearance.homepageUrl, 'https://ok.example');
});

test('a font scale outside the offered range is clamped, not discarded', () => {
  assert.equal(sanitizeAppearance({ fontScale: 2 }).fontScale, FONT_SCALE_MAX);
  assert.equal(sanitizeAppearance({ fontScale: 0.1 }).fontScale, FONT_SCALE_MIN);
  assert.equal(sanitizeAppearance({ fontScale: 'big' }).fontScale, APPEARANCE_DEFAULTS.fontScale);
});

test('saving leaves no temporary file behind', () => {
  const { store, file } = freshStore();
  store.setAppearance({ fontScale: 1.2 });
  const leftovers = readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], `a failed write would leave one of these: ${leftovers.join(', ')}`);
  assert.ok(existsSync(file));
});

test('the provider key never leaves through the public path, and the appearance does', () => {
  const { store } = freshStore();
  store.setProvider({
    baseUrl: 'https://api.example/v1',
    apiKey: 'secret-value',
    model: 'm',
    protocol: 'openai-chat',
    supportsImages: true,
  });

  const publicPath = store.publicPath() as unknown as {
    provider: Record<string, unknown>;
    appearance: Record<string, unknown>;
  };
  assert.equal(publicPath.provider.apiKey, undefined, 'the key must not be readable by the renderer');
  assert.equal(publicPath.provider.hasKey, true);
  assert.deepEqual(publicPath.appearance, APPEARANCE_DEFAULTS, 'the renderer reads these through the call it already makes');
});

test('existing provider settings and options survive an appearance write', () => {
  const { store, file } = freshStore();
  store.setProvider({
    baseUrl: 'https://api.example/v1',
    apiKey: 'k',
    model: 'm',
    protocol: 'anthropic-messages',
    supportsImages: false,
  });
  store.patch({ agentTabLimit: 4 });
  store.setAppearance({ theme: 'dark' });

  const reopened = new SettingsStore(file);
  assert.equal(reopened.get().agentTabLimit, 4);
  assert.equal(reopened.get().provider.protocol, 'anthropic-messages');
  assert.equal(reopened.get().provider.apiKey, 'k', 'an appearance write must not drop the key');
  assert.equal(reopened.get().provider.supportsImages, false, 'the image switch survives a restart');
  assert.equal(reopened.getAppearance().theme, 'dark');
});

/**
 * The completion criterion for this batch is "change one value, and it is still there after a restart".
 * A restart is a new process, which is exactly a new store over the same file - so this walks the five
 * keys the surface offers, one at a time, and reads each back from a freshly constructed store. One key
 * per line, because "five keys" is a count somebody will check.
 */
test('each of the five offered keys survives a restart on its own', () => {
  const cases: Array<{ key: keyof typeof APPEARANCE_DEFAULTS; value: unknown }> = [
    { key: 'theme', value: 'dark' },
    { key: 'fontScale', value: 1.2 },
    { key: 'newTabUrl', value: 'https://start.example' },
    { key: 'homepageUrl', value: 'https://home.example' },
    { key: 'agentPanelOpen', value: false },
  ];

  for (const { key, value } of cases) {
    const { store, file } = freshStore();
    store.setAppearance({ [key]: value } as Partial<typeof APPEARANCE_DEFAULTS>);

    const afterRestart = new SettingsStore(file).getAppearance();
    assert.deepEqual(afterRestart[key], value, key + ' did not survive a restart');
    assert.notDeepEqual(afterRestart[key], APPEARANCE_DEFAULTS[key], key + ' was already at that value, so the case proves nothing');
  }
});

test('a fresh profile is unanswered and an upgraded one is not', () => {
  // The two cases this key has to tell apart, and the reason it is not simply a default: a wizard over an
  // established profile reads as a bug, and a profile that never sees the wizard never imports anything.
  const fresh = freshStore()
  const freshView = fresh.store.publicPath() as unknown as { firstRunDone: boolean; language: string }
  assert.equal(freshView.firstRunDone, false, 'a profile with no settings file has not been asked')
  assert.equal(freshView.language, 'system', 'the language travels on the same call')

  // An existing file written before this key existed: that is an upgrade, and an upgrade is not a first run.
  const upgrade = freshStore(JSON.stringify({ restoreSession: true, agentTabLimit: 20 }))
  assert.equal(
    (upgrade.store.publicPath() as unknown as { firstRunDone: boolean }).firstRunDone,
    true,
    'a settings file without the key predates the wizard'
  )

  assert.equal(fresh.store.markFirstRunDone(), true)
  assert.equal((fresh.store.publicPath() as unknown as { firstRunDone: boolean }).firstRunDone, true)
  // And there is no way back: a channel that took a boolean would let a renderer un-answer a question.
  assert.equal((fresh.store as unknown as Record<string, unknown>)['unmarkFirstRunDone'], undefined)
})

test('a base URL saved without a version segment is normalized, not left to break one feature', () => {
  // The migration, in the shape the owner's profile already has: he typed `/api` to keep the agent
  // working while the translator was 404ing. After the fix every path hangs off one normalized base,
  // so the stored value has to become the address both features can use - and it has to be written,
  // not only shown.
  const seeded = freshStore(
    JSON.stringify({
      provider: {
        baseUrl: 'https://claude.jlcops.com/api',
        apiKey: 'k',
        model: 'm',
        protocol: 'anthropic-messages',
        supportsImages: false
      }
    })
  )
  const read = seeded.store.publicPath() as unknown as { provider: { baseUrl: string } }
  assert.equal(read.provider.baseUrl, 'https://claude.jlcops.com/api/v1', 'the stored profile is read as the versioned address')

  const saved = freshStore()
  saved.store.setProvider({
    baseUrl: 'https://gateway.example/api/',
    apiKey: 'k',
    model: 'm',
    protocol: 'openai-chat',
    supportsImages: false
  })
  const view = saved.store.publicPath() as unknown as { provider: { baseUrl: string } }
  assert.equal(view.provider.baseUrl, 'https://gateway.example/api/v1', 'a typed address is normalized the same way')
  const onDisk = readJson(saved.file) as { provider: { baseUrl: string } }
  assert.equal(onDisk.provider.baseUrl, 'https://gateway.example/api/v1', 'the normalized value is what gets written')
})
