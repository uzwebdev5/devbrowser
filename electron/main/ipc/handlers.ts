import { ipcMain, type WebContents } from 'electron';
import type { BrowserCore } from '../browser/browser-core';
import type { SettingsStore } from '../browser/settings';
import { IpcHandlerError, IpcRegistry, type IpcEventLike } from './registry';

function originOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

/** Wires every contract channel to the browser core. Thin adapters only: no business logic here. */
export function registerIpcHandlers(core: BrowserCore, settings: SettingsStore, trustedUiOrigin: string): IpcRegistry {
  const chromeWc: WebContents = core.chromeView.webContents;

  const isTrustedSender = (event: IpcEventLike): boolean => {
    if (event.sender !== chromeWc) return false;
    const frame = event.senderFrame as { url?: string; parent?: unknown } | undefined;
    // Main frame of the chrome view only, and it must still be on the UI origin.
    if (!frame || frame !== (chromeWc.mainFrame as unknown)) return false;
    return originOf(frame.url ?? '') === trustedUiOrigin;
  };

  const reg = new IpcRegistry(ipcMain as never, isTrustedSender, (msg, err) => {
    console.error(`[ipc] ${msg}`, err instanceof Error ? err.message : '');
  });
  const t = core.tabs;

  reg.handle('tabs:list', () => t.snapshot());
  reg.handle('tabs:create', (r) => t.create({ ...(r.url !== undefined ? { url: r.url } : {}), activate: r.activate ?? true }));
  reg.handle('tabs:close', (r) => t.close(r.tabId));
  reg.handle('tabs:activate', (r) => t.activate(r.tabId));
  reg.handle('tabs:duplicate', (r) => t.duplicate(r.tabId));
  reg.handle('tabs:pin', (r) => t.setPinned(r.tabId, r.pinned));
  reg.handle('tabs:move', (r) => t.move(r.tabId, r.toIndex));
  reg.handle('tabs:reopenClosed', () => t.reopenClosed());
  reg.handle('nav:navigate', (r) => {
    t.navigate(r.tabId, r.input);
    // Page view takes focus so keyboard goes to the page after Enter.
    t.activeView()?.webContents.focus();
  });
  reg.handle('nav:back', (r) => t.back(r.tabId));
  reg.handle('nav:forward', (r) => t.forward(r.tabId));
  reg.handle('nav:reload', (r) => t.reload(r.tabId));
  reg.handle('nav:stop', (r) => t.stop(r.tabId));
  reg.handle('zoom:in', (r) => t.zoomIn(r.tabId));
  reg.handle('zoom:out', (r) => t.zoomOut(r.tabId));
  reg.handle('zoom:reset', (r) => t.zoomReset(r.tabId));
  reg.handle('find:start', (r) => {
    t.find(r.tabId, r.text, {
      ...(r.forward !== undefined ? { forward: r.forward } : {}),
      ...(r.findNext !== undefined ? { findNext: r.findNext } : {}),
      ...(r.matchCase !== undefined ? { matchCase: r.matchCase } : {}),
    });
  });
  reg.handle('find:stop', (r) => {
    t.stopFind(r.tabId);
    t.activeView()?.webContents.focus();
  });
  reg.handle('layout:setInsets', (r) => core.setTopInset(r.top));
  reg.handle('window:toggleFullscreen', () => core.toggleFullscreen());
  reg.handle('menu:openApp', (r) => core.openAppMenu(r.x, r.y));
  reg.handle('menu:openTab', (r) => {
    if (!t.getTab(r.tabId)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    core.openTabMenu(r.tabId, r.x, r.y);
  });
  reg.handle('settings:get', () => settings.get());
  return reg;
}
