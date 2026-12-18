import { describe, expect, it } from 'vitest';
import { DIRTY_INPUT_PROBE, discardVerdict, type DiscardFacts } from '../../shared/browser/discard';
import { TabState } from '../../electron/main/tabs/tab-state';

const MIN = 60_000;
const base: DiscardFacts = {
  active: false,
  pinned: false,
  audible: false,
  loading: false,
  url: 'https://example.test/a',
  lastActiveAt: 0,
  hasLivePage: true,
  showingError: false,
  dirtyInput: false,
};
const v = (o: Partial<DiscardFacts>, now = 40 * MIN, idle = 30 * MIN) => discardVerdict({ ...base, ...o }, now, idle);

describe('discardVerdict', () => {
  it('discards an idle, quiet background http(s) tab', () => {
    expect(v({})).toEqual({ discard: true });
  });
  it('never discards the active tab, pinned tabs or tabs playing sound', () => {
    expect(v({ active: true })).toEqual({ discard: false, reason: 'active' });
    expect(v({ pinned: true })).toEqual({ discard: false, reason: 'pinned' });
    expect(v({ audible: true })).toEqual({ discard: false, reason: 'audible' });
  });
  it('leaves loading tabs, error pages, internal pages and never-loaded tabs alone', () => {
    expect(v({ loading: true }).discard).toBe(false);
    expect(v({ showingError: true }).discard).toBe(false);
    expect(v({ url: 'devbrowser://settings/vpn' }).discard).toBe(false);
    expect(v({ url: 'devbrowser://newtab' }).discard).toBe(false);
    expect(v({ url: 'file:///etc/hosts' }).discard).toBe(false);
    expect(v({ hasLivePage: false }).discard).toBe(false);
  });
  it('respects the idle threshold exactly', () => {
    expect(v({ lastActiveAt: 11 * MIN }, 40 * MIN, 30 * MIN).discard).toBe(false);
    expect(v({ lastActiveAt: 10 * MIN }, 40 * MIN, 30 * MIN).discard).toBe(true);
  });
  it('keeps tabs with typed text, and tabs whose probe failed (never silently lose input)', () => {
    expect(v({ dirtyInput: true })).toEqual({ discard: false, reason: 'unsaved-input' });
    expect(v({ dirtyInput: 'unknown' })).toEqual({ discard: false, reason: 'input-unknown' });
  });
});

describe('dirty input probe', () => {
  it('is read-only page code: no network, storage writes or navigation', () => {
    expect(DIRTY_INPUT_PROBE).not.toMatch(/fetch|XMLHttpRequest|localStorage|sessionStorage|location\s*=|\.submit\(|\.click\(|\.value\s*=[^=]/);
  });
  it('treats a thrown error as dirty (conservative)', () => {
    expect(DIRTY_INPUT_PROBE).toMatch(/catch \(e\) \{\s+return true;/);
  });
});

describe('TabState idle bookkeeping', () => {
  it('stamps the tab being left, so idle time counts from when the user left it', () => {
    let t = 1000;
    const s = new TabState(() => t);
    const a = s.create({ url: 'https://a.test' });
    t = 2000;
    const b = s.create({ url: 'https://b.test', activate: true });
    expect(s.active).toBe(b);
    expect(s.lastActiveAtOf(a)).toBe(2000);
    t = 9000;
    s.activate(a);
    expect(s.lastActiveAtOf(b)).toBe(9000);
  });
});
