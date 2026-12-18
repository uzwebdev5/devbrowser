import { describe, expect, it, vi } from 'vitest';
import { INVOKE_CHANNELS, PAGE_CHANNEL_HOSTS } from '../../shared/ipc/channels';
import { invokeSchemas } from '../../shared/ipc/contract';
import { IpcHandlerError, IpcRegistry, type IpcEventLike } from '../../electron/main/ipc/registry';

describe('IPC contract schemas', () => {
  it('has a schema for every allowlisted channel and nothing else', () => {
    expect(Object.keys(invokeSchemas).sort()).toEqual([...INVOKE_CHANNELS].sort());
  });
  it('accepts valid payloads', () => {
    expect(invokeSchemas['tabs:create'].safeParse({ url: 'https://a.com', activate: true }).success).toBe(true);
    expect(invokeSchemas['tabs:move'].safeParse({ tabId: 'tab-1', toIndex: 2 }).success).toBe(true);
    expect(invokeSchemas['find:start'].safeParse({ tabId: 't', text: 'x', matchCase: true }).success).toBe(true);
    expect(invokeSchemas['tabs:list'].safeParse({}).success).toBe(true);
  });
  it('rejects wrong types, unknown keys, out-of-range and oversized values', () => {
    expect(invokeSchemas['tabs:close'].safeParse({}).success).toBe(false);
    expect(invokeSchemas['tabs:close'].safeParse({ tabId: 5 }).success).toBe(false);
    expect(invokeSchemas['tabs:close'].safeParse({ tabId: 'a', extra: 1 }).success).toBe(false);
    expect(invokeSchemas['tabs:list'].safeParse({ x: 1 }).success).toBe(false);
    expect(invokeSchemas['tabs:move'].safeParse({ tabId: 'a', toIndex: -1 }).success).toBe(false);
    expect(invokeSchemas['tabs:move'].safeParse({ tabId: 'a', toIndex: 1.5 }).success).toBe(false);
    expect(invokeSchemas['nav:navigate'].safeParse({ tabId: 'a', input: 'x'.repeat(9000) }).success).toBe(false);
    expect(invokeSchemas['find:start'].safeParse({ tabId: 'a', text: '' }).success).toBe(false);
    expect(invokeSchemas['layout:setInsets'].safeParse({ top: 100000 }).success).toBe(false);
    expect(invokeSchemas['layout:setInsets'].safeParse({ top: '80' }).success).toBe(false);
  });
});

type Listener = (event: IpcEventLike, payload: unknown) => unknown;
function setup(trusted = true) {
  const listeners = new Map<string, Listener>();
  const ipc = { handle: (c: string, l: Listener) => void listeners.set(c, l) };
  const reg = new IpcRegistry(ipc, () => trusted);
  const call = (channel: string, payload: unknown) => {
    const l = listeners.get(channel);
    if (!l) throw new Error('not registered');
    return l({ sender: {} }, payload) as Promise<unknown>;
  };
  return { reg, call, listeners };
}

describe('IpcRegistry', () => {
  it('validates payloads before running the handler', async () => {
    const { reg, call } = setup();
    const handler = vi.fn();
    reg.handle('tabs:close', handler);
    const bad = (await call('tabs:close', { tabId: 1 })) as { ok: boolean; error?: { code: string } };
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe('INVALID_ARGUMENT');
    expect(handler).not.toHaveBeenCalled();
    expect(await call('tabs:close', { tabId: 'tab-1' })).toEqual({ ok: true, data: null });
    expect(handler).toHaveBeenCalledWith({ tabId: 'tab-1' }, expect.anything());
  });
  it('rejects untrusted senders without invoking the handler', async () => {
    const { reg, call } = setup(false);
    const handler = vi.fn();
    reg.handle('tabs:list', handler);
    expect(await call('tabs:list', {})).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(handler).not.toHaveBeenCalled();
  });
  it('maps handler errors without leaking internals', async () => {
    const { reg, call } = setup();
    reg.handle('tabs:close', () => {
      throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    });
    reg.handle('tabs:activate', () => {
      throw new Error('secret stack detail');
    });
    expect(await call('tabs:close', { tabId: 'x' })).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Tab not found' } });
    expect(await call('tabs:activate', { tabId: 'x' })).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Internal error' } });
  });
  it('refuses channels outside the allowlist and duplicate registration', () => {
    const { reg } = setup();
    expect(() => reg.handle('evil:channel' as never, () => {})).toThrow();
    reg.handle('tabs:list', () => {});
    expect(() => reg.handle('tabs:list', () => {})).toThrow();
  });
});

describe('Phase 3 channels', () => {
  it('workspace delete needs the literal confirmation and an explicit mode', () => {
    const s = invokeSchemas['workspaces:delete'];
    expect(s.safeParse({ id: 'w', confirmed: true, mode: 'delete' }).success).toBe(true);
    expect(s.safeParse({ id: 'w', confirmed: true, mode: 'move', targetId: 't' }).success).toBe(true);
    expect(s.safeParse({ id: 'w', mode: 'delete' }).success).toBe(false);
    expect(s.safeParse({ id: 'w', confirmed: false, mode: 'delete' }).success).toBe(false);
    expect(s.safeParse({ id: 'w', confirmed: true, mode: 'move' }).success).toBe(false);
    expect(s.safeParse({ id: 'w', confirmed: true }).success).toBe(false);
  });
  it('vault channels are bound to the vault page only and reject unknown keys', () => {
    for (const c of Object.keys(PAGE_CHANNEL_HOSTS).filter((k) => k.startsWith('vault:'))) {
      expect((PAGE_CHANNEL_HOSTS as Record<string, readonly string[]>)[c]).toEqual(['vault']);
    }
    expect(invokeSchemas['vault:unlock'].safeParse({ masterPassword: 'x', extra: 1 }).success).toBe(false);
  });
});
