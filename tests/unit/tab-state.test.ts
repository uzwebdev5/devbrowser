import { describe, expect, it } from 'vitest';
import { CLOSED_TAB_STACK_LIMIT, TabState } from '../../electron/main/tabs/tab-state';

const urls = (s: TabState) => s.snapshot().tabs.map((t) => t.url);

describe('TabState', () => {
  it('creates and activates tabs; the first tab becomes active', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a.com' });
    const b = s.create({ url: 'https://b.com', activate: false });
    expect(s.active).toBe(a);
    expect(s.snapshot().tabs).toHaveLength(2);
    expect(s.activate(b)).toBe(true);
    expect(s.active).toBe(b);
    expect(s.activate('nope')).toBe(false);
  });

  it('defaults to the new tab page with internal security', () => {
    const s = new TabState();
    const id = s.create();
    expect(s.get(id)).toMatchObject({ url: 'devbrowser://newtab', security: 'internal', zoom: 1, pinned: false });
  });

  it('closing the active tab selects opener, then right neighbour, then left', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    const b = s.create({ url: 'https://b' });
    const c = s.create({ url: 'https://c' });
    s.activate(b);
    expect(s.close(b)?.nextActiveId).toBe(c); // right neighbour
    expect(s.close(c)?.nextActiveId).toBe(a); // left (no right)
    const d = s.create({ url: 'https://d', openerTabId: a, activate: true });
    expect(s.close(d)?.nextActiveId).toBe(a); // opener
  });

  it('closing an inactive tab keeps the active tab', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    const b = s.create({ url: 'https://b', activate: false });
    expect(s.close(b)?.nextActiveId).toBeNull();
    expect(s.active).toBe(a);
  });

  it('restores closed tabs in LIFO order, skipping blank new tabs, capped at the limit', () => {
    const s = new TabState();
    s.create({ url: 'https://keep' });
    const x = s.create({ url: 'https://x' });
    const blank = s.create();
    s.close(x);
    s.close(blank);
    expect(s.canReopenClosed()).toBe(true);
    expect(s.popClosed()).toMatchObject({ url: 'https://x' });
    expect(s.popClosed()).toBeUndefined();

    for (let i = 0; i < CLOSED_TAB_STACK_LIMIT + 5; i++) {
      const id = s.create({ url: `https://t${i}` });
      s.close(id);
    }
    let n = 0;
    while (s.popClosed()) n++;
    expect(n).toBe(CLOSED_TAB_STACK_LIMIT);
  });

  it('cycles next/previous with wrap-around', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    const b = s.create({ url: 'https://b' });
    s.activate(a);
    expect(s.neighbourOfActive(1)).toBe(b);
    expect(s.neighbourOfActive(-1)).toBe(b);
    s.activate(b);
    expect(s.neighbourOfActive(1)).toBe(a);
  });

  it('keeps pinned tabs first (pin, unpin, create, move)', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    const b = s.create({ url: 'https://b' });
    const c = s.create({ url: 'https://c' });
    s.setPinned(c, true);
    expect(urls(s)).toEqual(['https://c', 'https://a', 'https://b']);
    s.setPinned(b, true);
    expect(urls(s)).toEqual(['https://c', 'https://b', 'https://a']);
    const d = s.create({ url: 'https://d', afterTabId: c }); // cannot slip into the pinned block
    expect(s.indexOf(d)).toBe(2);
    expect(s.move(a, 0)).toBe(true); // clamped to the unpinned block
    expect(s.indexOf(a)).toBe(2);
    s.setPinned(c, false);
    expect(s.snapshot().tabs.map((t) => t.pinned)).toEqual([true, false, false, false]);
  });

  it('reorders tabs (drag and drop)', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    s.create({ url: 'https://b' });
    s.create({ url: 'https://c' });
    expect(s.move(a, 2)).toBe(true);
    expect(urls(s)).toEqual(['https://b', 'https://c', 'https://a']);
    expect(s.move(a, 99)).toBe(false); // already last: clamped, no change
    expect(s.move('nope', 0)).toBe(false);
  });

  it('updates fields and reports changes only when something changed', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    expect(s.update(a, { title: 'A', loading: true, canGoBack: true, zoom: 1.25, faviconUrl: 'https://a/f.ico' })).toBe(true);
    expect(s.update(a, { title: 'A' })).toBe(false);
    expect(s.get(a)).toMatchObject({ title: 'A', loading: true, canGoBack: true, zoom: 1.25, faviconUrl: 'https://a/f.ico' });
    expect(s.update('nope', { title: 'x' })).toBe(false);
  });

  it('closing the last tab leaves an empty state', () => {
    const s = new TabState();
    const a = s.create({ url: 'https://a' });
    expect(s.close(a)?.nextActiveId).toBeNull();
    expect(s.size).toBe(0);
    expect(s.active).toBeNull();
  });
});
