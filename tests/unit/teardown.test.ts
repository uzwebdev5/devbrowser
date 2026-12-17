import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// A tab view whose webContents accepts any call; enough for TabManager.create/destroyAll.
vi.mock('electron', () => {
  const fakeWebContents = () =>
    new Proxy(new EventEmitter() as unknown as Record<string, unknown>, {
      get(t, k: string) {
        if (k in t) return t[k];
        if (k === 'isDestroyed') return () => false;
        if (k === 'loadURL') return () => Promise.resolve();
        if (k === 'navigationHistory') return { canGoBack: () => false, canGoForward: () => false };
        return vi.fn(() => '');
      },
    });
  class WebContentsView {
    webContents = fakeWebContents();
    setBounds = vi.fn();
    setVisible = vi.fn();
  }
  return { WebContentsView, session: {}, app: { on: vi.fn() }, shell: {}, Menu: {}, dialog: {} };
});

import { SessionWriter } from '../../electron/main/session/session-service';
import { TabManager, type TabHost } from '../../electron/main/tabs/tab-manager';

function makeHost(destroyed: { value: boolean }) {
  const attach = vi.fn();
  const detach = vi.fn(() => {
    if (destroyed.value) throw new TypeError('Object has been destroyed');
  });
  const host = new Proxy({ attachContentView: attach, detachContentView: detach, isWindowDestroyed: () => destroyed.value, isBookmarked: () => false }, {
    get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : vi.fn()),
  }) as unknown as TabHost;
  return { host, attach, detach };
}

describe('window teardown order', () => {
  const sessionStub = new EventEmitter() as never;

  it('destroyAll detaches views while the window is alive', () => {
    const state = { value: false };
    const { host, detach } = makeHost(state);
    const tabs = new TabManager(sessionStub, host, 'persist:x', 'pages.js');
    tabs.create({ activate: true });
    tabs.destroyAll();
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it("destroyAll never touches the window once the host reports it destroyed ('closed' on Windows)", () => {
    const state = { value: false };
    const { host, detach } = makeHost(state);
    const tabs = new TabManager(sessionStub, host, 'persist:x', 'pages.js');
    tabs.create({ activate: true });
    tabs.create({ activate: false });
    state.value = true;
    expect(() => tabs.destroyAll()).not.toThrow();
    expect(detach).not.toHaveBeenCalled();
  });
});

describe('SessionWriter.closeWith', () => {
  it('writes the final snapshot once and ignores later schedules', () => {
    const save = vi.fn();
    const w = new SessionWriter({ save } as never, 10);
    w.closeWith([], null);
    w.schedule([{ id: 'x' } as never], 'x');
    w.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith([], null);
  });
});
