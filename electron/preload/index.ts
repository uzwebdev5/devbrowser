import { contextBridge } from 'electron';
import type { DevBrowserApi, EventPayloads } from '../../shared/ipc/api';
import { eventChannelSet } from '../../shared/ipc/channels';
import { call, subscribe } from './call';

/**
 * Chrome UI bridge. There is no generic invoke/send exported to the page: every method maps to one fixed
 * channel from the shared allowlist. Main re-validates sender and payload; this file never trusts either side.
 */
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
  app: { openPage: (page) => call('app:openPage', { page }) },
  workspaces: {
    get: () => call('workspaces:chromeGet'),
    switch: (id) => call('workspaces:chromeSwitch', { id }),
    manage: () => call('workspaces:chromeManage'),
    openMenu: (x, y) => call('workspaces:openMenu', { x: Math.round(x), y: Math.round(y) }),
  },
  ai: { toggleSidebar: () => call('ai:toggleSidebar') },
  translate: { barAction: (tabId, action) => call('translate:barAction', { tabId, action }) },
  vpn: { get: () => call('vpn:chromeGet'), togglePanel: (x, y) => call('vpn:togglePanel', { x: Math.round(x), y: Math.round(y) }) },
  session: { recoveryGet: () => call('session:recoveryGet'), recoveryAction: (action) => call('session:recoveryAction', { action }) },
  vault: { openMenu: (x, y) => call('vault:openMenu', { x: Math.round(x), y: Math.round(y) }) },
  bookmarks: { toggleCurrent: (tabId) => call('bookmarks:toggleCurrent', { tabId }) },
  suggest: {
    query: (text, a) => call('suggest:query', { text, anchor: { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(a.width) } }),
    move: (delta) => call('suggest:move', { delta }),
    accept: () => call('suggest:accept'),
    close: () => call('suggest:close'),
  },
  downloads: { summary: () => call('downloads:summary') },
  shield: { togglePopup: (x, y) => call('shield:togglePopup', { x: Math.round(x), y: Math.round(y) }) },
  on<E extends keyof EventPayloads>(event: E, callback: (payload: EventPayloads[E]) => void): () => void {
    return subscribe(eventChannelSet, event, callback);
  },
};

contextBridge.exposeInMainWorld('devbrowser', api);
