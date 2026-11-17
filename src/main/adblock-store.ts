/**
 * Where an ad-blocker's decisions are kept: whether it is on, the user's own rules, and the sites they
 * exempted by hand.
 *
 * The default is **off**, and that is a decision with a reason rather than caution: turning it on by
 * default changes what the browser silently drops on every page, and the owner has not chosen that. A
 * store that ships "on" because on is friendlier would be deciding a product question in a JSON file.
 *
 * Everything is sanitised on read. A rules file is the one file in this app that is meant to be edited by
 * hand, which makes it the one most likely to be broken, and a broken file must cost the user their last
 * edit - not their browser.
 */

import { readJsonFile, writeJsonFileAtomic } from './store-file'

import type { AdblockReport, AdblockState } from '../shared/types'

export type { AdblockReport, AdblockState };

/**
 * A new empty state, not a shared one.
 *
 * The first version exported a single `EMPTY` constant and spread it everywhere, which copies the object
 * but keeps the same two arrays: two stores in one process then share one `rules` list, and a rule added to
 * either appears in both. It went unnoticed until a test asserted on a second store and found a rule it had
 * never added. Spreading a constant is not copying it.
 */
const emptyState = (): AdblockState => ({ enabled: false, rules: [], allowlist: [] });

/** A rule line longer than this is a paste accident, not a rule. */
const MAX_RULE_LENGTH = 2048;
const MAX_RULES = 5000;
const MAX_ALLOWLIST = 2000;

const clampList = (value: unknown, limit: number, each: (entry: string) => string | null): string[] => {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const cleaned = each(entry.trim());
    if (cleaned === null || cleaned === '') continue;
    if (!out.includes(cleaned)) out.push(cleaned);
    if (out.length >= limit) break;
  }
  return out;
};

const cleanRule = (entry: string): string | null => {
  if (entry.length > MAX_RULE_LENGTH) return null;
  // Control characters cannot survive a round trip through a line-based file, so a rule containing one is
  // already corrupt by the time it is here.
  if (/[\u0000-\u001f\u007f]/.test(entry)) return null;
  return entry;
};

const cleanHost = (entry: string): string | null => {
  const host = entry.toLowerCase().replace(/^\.+/, '');
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (!host.includes('.')) return null;
  return host;
};

export const sanitizeAdblockState = (raw: unknown): AdblockState => {
  if (raw === null || typeof raw !== 'object') return emptyState();
  const record = raw as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    rules: clampList(record.rules, MAX_RULES, cleanRule),
    allowlist: clampList(record.allowlist, MAX_ALLOWLIST, cleanHost),
  };
};

/**
 * A file per user, next to settings and bookmarks.
 *
 * `read()` never throws: a missing file, a half-written file and a file full of nonsense all mean the same
 * thing to the caller - start from empty and let the next write repair it.
 */
export class AdblockStore {
  /** Where an unreadable rules file was moved, so a surface can say "your rules were not read". */
  private corruptCopy: string | null = null;

  corruptFile(): string | null {
    return this.corruptCopy;
  }

  private state: AdblockState = emptyState();

  constructor(private readonly file: string) {
    this.load();
  }

  /**
   * The rules file is hand-edited, so it is the one most likely to arrive broken - and the one whose
   * contents are worth keeping. The shared layer copies it aside before this class falls back to defaults.
   */
  private load(): void {
    const read = readJsonFile<AdblockState>(this.file, (raw) => sanitizeAdblockState(raw), emptyState());
    if (read.ok === 'recovered') this.corruptCopy = read.backup ?? read.file;
    this.state = read.value;
  }

  private save(): void {
    // Written through the shared layer so a crash mid-save cannot leave a half file behind - the same
    // failure the read side recovers from, and one this class used to create.
    writeJsonFileAtomic(this.file, this.state);
  }

  get(): AdblockState {
    return { enabled: this.state.enabled, rules: [...this.state.rules], allowlist: [...this.state.allowlist] };
  }

  /** Returns the state that was kept - a caller that shows a count must show this, not what it sent. */
  setEnabled(enabled: boolean): AdblockState {
    const next = enabled === true;
    // Only write on a real change. A file rewritten on every call is a file that can be lost mid-write, and
    // the caller cannot tell "nothing changed" from "nothing happened" if both rewrite the disk.
    if (next !== this.state.enabled) {
      this.state.enabled = next;
      this.save();
    }
    return this.get();
  }

  /** Adds one rule. An exact duplicate is not an error: the list is a set of intentions, not a log. */
  addRule(rule: string): AdblockState {
    const cleaned = cleanRule(rule.trim());
    if (cleaned !== null && cleaned !== '' && !this.state.rules.includes(cleaned) && this.state.rules.length < MAX_RULES) {
      this.state.rules.push(cleaned);
      this.save();
    }
    return this.get();
  }

  removeRule(rule: string): AdblockState {
    const before = this.state.rules.length;
    this.state.rules = this.state.rules.filter((entry) => entry !== rule.trim());
    if (this.state.rules.length !== before) this.save();
    return this.get();
  }

  /**
   * Per-site exemption. `site` goes through the same host sanitiser as a stored allowlist entry, so a
   * caller cannot register `aster://newtab` as an exempt site and quietly disable the rules that protect it.
   */
  setSiteAllowed(site: string, allowed: boolean): AdblockState {
    const host = cleanHost(site.trim());
    if (host === null) return this.get();
    const present = this.state.allowlist.includes(host);
    if (allowed && !present && this.state.allowlist.length < MAX_ALLOWLIST) this.state.allowlist.push(host);
    if (!allowed && present) this.state.allowlist = this.state.allowlist.filter((entry) => entry !== host);
    if (allowed !== present) this.save();
    return this.get();
  }

  isSiteAllowed(host: string): boolean {
    const clean = cleanHost(host.trim());
    if (clean === null) return false;
    return this.state.allowlist.includes(clean);
  }
}
