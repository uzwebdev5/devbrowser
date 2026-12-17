import { describe, expect, it } from 'vitest';
import { INVOKE_CHANNELS, PAGE_CHANNEL_HOSTS, PAGE_HOSTS, accessFor } from '../../shared/ipc/channels';
import { invokeSchemas } from '../../shared/ipc/contract';

describe('channel access table', () => {
  it('every channel has exactly one access class and unknown channels have none', () => {
    for (const c of INVOKE_CHANNELS) expect(accessFor(c), c).not.toBeNull();
    expect(accessFor('evil:channel')).toBeNull();
    expect(accessFor('__proto__')).toBeNull();
    expect(accessFor('constructor')).toBeNull();
  });
  it('page channels are bound to their own page host only', () => {
    expect(accessFor('history:search')).toEqual({ kind: 'page', hosts: ['history'] });
    expect(accessFor('downloads:open')).toEqual({ kind: 'page', hosts: ['downloads'] });
    expect(accessFor('newtab:navigate')).toEqual({ kind: 'page', hosts: ['newtab'] });
    for (const hosts of Object.values(PAGE_CHANNEL_HOSTS)) for (const h of hosts) expect(PAGE_HOSTS as readonly string[]).toContain(h);
  });
  it('chrome-only and overlay-only channels are not reachable as page channels', () => {
    expect(accessFor('tabs:create')).toEqual({ kind: 'chrome' });
    expect(accessFor('suggest:choose')).toEqual({ kind: 'overlay' });
    expect(accessFor('suggest:query')).toEqual({ kind: 'chrome' });
  });
});

describe('new channel schemas', () => {
  it('download actions take an id only (no paths from renderers)', () => {
    for (const c of ['downloads:open', 'downloads:showInFolder', 'downloads:pause', 'downloads:resume', 'downloads:cancel', 'downloads:remove'] as const) {
      expect(invokeSchemas[c].safeParse({ id: 'abc' }).success).toBe(true);
      expect(invokeSchemas[c].safeParse({ id: 'abc', path: '/etc/passwd' }).success).toBe(false);
      expect(invokeSchemas[c].safeParse({ path: '/etc/passwd' }).success).toBe(false);
    }
  });
  it('validates history, bookmark and suggestion payloads', () => {
    expect(invokeSchemas['history:search'].safeParse({ text: 'a', limit: 50, from: 1 }).success).toBe(true);
    expect(invokeSchemas['history:search'].safeParse({ limit: 100000 }).success).toBe(false);
    expect(invokeSchemas['history:clear'].safeParse({ range: 'year' }).success).toBe(false);
    expect(invokeSchemas['bookmarks:import'].safeParse({ format: 'json' }).success).toBe(true);
    expect(invokeSchemas['bookmarks:import'].safeParse({ format: 'json', path: '/x' }).success).toBe(false);
    expect(invokeSchemas['bookmarks:add'].safeParse({ url: 'https://a.test', folderId: null }).success).toBe(true);
    expect(invokeSchemas['suggest:move'].safeParse({ delta: 2 }).success).toBe(false);
    expect(invokeSchemas['suggest:query'].safeParse({ text: 'x', anchor: { x: 1, y: 2, width: 300 } }).success).toBe(true);
    expect(invokeSchemas['suggest:query'].safeParse({ text: 'x', anchor: { x: -5, y: 2, width: 300 } }).success).toBe(false);
    expect(invokeSchemas['app:openPage'].safeParse({ page: 'nonexistent' }).success).toBe(false);
    expect(invokeSchemas['newtab:chooseBackground'].safeParse({ path: '/etc/passwd' }).success).toBe(false);
  });
});
