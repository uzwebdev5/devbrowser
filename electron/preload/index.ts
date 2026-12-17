import { contextBridge, ipcRenderer } from 'electron';
import type { DevBrowserApi, EventPayloads } from '../../shared/ipc/api';
import { eventChannelSet, type InvokeChannel } from '../../shared/ipc/channels';
import type { IpcResult } from '../../shared/ipc/contract';

/**
 * Minimal typed bridge. There is no generic invoke/send exported to the page:
 * every method maps to one fixed channel from the shared allowlist. Main
 * re-validates sender and payload; this file never trusts either side.
 */
async function call<T>(channel: InvokeChannel, payload: object = {}): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}

const api: DevBrowserApi = {
  tabs: {
    list: () => call('tabs:list'),
    create: (opts) => call('tabs:create', opts ?? {}),
    close: (tabId) => call('tabs:close', { tabId }),
    activate: (tabId) => call('tabs:activate', { tabId }),
    duplicate: (tabId) => call('tabs:duplicate', { tabId }),
    pin: (tabId, pinned) => call('tabs:pin', { tabId, pinned }),
    move: (tabId, toIndex) => call('tabs:move', { tabId, toIndex }),
    reopenClosed: () => call('tabs:reopenClosed'),
  },
  nav: {
    navigate: (tabId, input) => call('nav:navigate', { tabId, input }),
    back: (tabId) => call('nav:back', { tabId }),
    forward: (tabId) => call('nav:forward', { tabId }),
    reload: (tabId) => call('nav:reload', { tabId }),
    stop: (tabId) => call('nav:stop', { tabId }),
  },
  zoom: {
    zoomIn: (tabId) => call('zoom:in', { tabId }),
    zoomOut: (tabId) => call('zoom:out', { tabId }),
    reset: (tabId) => call('zoom:reset', { tabId }),
  },
  find: {
    start: (opts) => call('find:start', opts),
    stop: (tabId) => call('find:stop', { tabId }),
  },
  layout: { setInsets: (top) => call('layout:setInsets', { top }) },
  window: { toggleFullscreen: () => call('window:toggleFullscreen') },
  menu: {
    openApp: (x, y) => call('menu:openApp', { x: Math.round(x), y: Math.round(y) }),
    openTab: (tabId, x, y) => call('menu:openTab', { tabId, x: Math.round(x), y: Math.round(y) }),
  },
  settings: { get: () => call('settings:get') },
  on<E extends keyof EventPayloads>(event: E, callback: (payload: EventPayloads[E]) => void): () => void {
    if (!eventChannelSet.has(event)) throw new Error(`Unknown event channel: ${String(event)}`);
    // The IpcRendererEvent (which exposes the sender) is dropped; only the payload reaches the page.
    const listener = (_e: unknown, payload: EventPayloads[E]): void => callback(payload);
    ipcRenderer.on(event, listener);
    return () => {
      ipcRenderer.removeListener(event, listener);
    };
  },
};

contextBridge.exposeInMainWorld('devbrowser', api);
