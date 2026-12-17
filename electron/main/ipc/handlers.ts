import { dialog, ipcMain, type WebContents } from 'electron';
import { accessFor } from '../../../shared/ipc/channels';
import type { BrowserCore } from '../browser/browser-core';
import type { SettingsStore } from '../browser/settings';
import { exportBookmarks, importBookmarks } from '../bookmarks/bookmark-files';
import { roleOf } from '../security/guards';
import type { AppServices } from '../services';
import { IpcHandlerError, IpcRegistry, type IpcEventLike } from './registry';

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function originOf(url: string): string {
  const u = parse(url);
  return u ? `${u.protocol}//${u.host}` : '';
}

/**
 * Wires every contract channel to the browser core and the services. Thin adapters only: no business logic here.
 * Authorization is per channel: chrome-UI channels accept only the chrome view, the suggestion channel only the
 * overlay view, and page channels only a tab's TOP frame that is currently showing the matching
 * devbrowser://<host> page (so web content in a tab can never call them, even if it had a preload).
 */
export function registerIpcHandlers(core: BrowserCore, settings: SettingsStore, services: AppServices, trustedUiOrigin: string): IpcRegistry {
  const chromeWc: WebContents = core.chromeView.webContents;

  const isTrustedSender = (event: IpcEventLike, channel: string): boolean => {
    const access = accessFor(channel);
    if (!access) return false;
    const sender = event.sender as WebContents;
    const frame = event.senderFrame as { url?: string } | undefined;
    if (!frame) return false;
    if (access.kind === 'chrome') {
      return sender === chromeWc && frame === (chromeWc.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (access.kind === 'overlay') {
      const o = core.overlay.webContents;
      return !!o && sender === o && frame === (o.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (roleOf(sender) !== 'tab' || frame !== (sender.mainFrame as unknown)) return false;
    const u = parse(frame.url ?? '');
    return !!u && u.protocol === 'devbrowser:' && access.hosts.includes(u.hostname);
  };

  const reg = new IpcRegistry(ipcMain as never, isTrustedSender, (msg, err) => {
    console.error(`[ipc] ${msg}`, err instanceof Error ? err.message : '');
  });
  const t = core.tabs;
  const { bookmarks, history, downloads, newtab } = services;

  // ----- chrome UI -----
  reg.handle('tabs:list', () => t.snapshot());
  reg.handle('tabs:create', (r) => t.create({ ...(r.url !== undefined ? { url: r.url } : {}), activate: r.activate ?? true }));
  reg.handle('tabs:close', (r) => t.close(r.tabId));
  reg.handle('tabs:activate', (r) => {
    core.overlay.close();
    t.activate(r.tabId);
  });
  reg.handle('tabs:duplicate', (r) => t.duplicate(r.tabId));
  reg.handle('tabs:pin', (r) => t.setPinned(r.tabId, r.pinned));
  reg.handle('tabs:move', (r) => t.move(r.tabId, r.toIndex));
  reg.handle('tabs:reopenClosed', () => t.reopenClosed());
  reg.handle('nav:navigate', (r) => {
    core.overlay.close();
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
  reg.handle('app:openPage', (r) => t.openInternal(r.page));
  reg.handle('bookmarks:toggleCurrent', (r) => {
    if (!t.getTab(r.tabId)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    return core.toggleBookmark(r.tabId);
  });
  reg.handle('suggest:query', (r) => core.overlay.query(r.text, r.anchor));
  reg.handle('suggest:move', (r) => core.overlay.move(r.delta));
  reg.handle('suggest:accept', () => core.overlay.accept());
  reg.handle('suggest:close', () => core.overlay.close());
  reg.handle('downloads:summary', () => downloads.summary());

  // ----- suggestion overlay -----
  reg.handle('suggest:choose', (r) => core.overlay.choose(r.index));

  // ----- history page -----
  reg.handle('history:search', (r) => history.search(r));
  reg.handle('history:delete', (r) => {
    history.delete(r.id);
  });
  reg.handle('history:clear', (r) => {
    history.clear(r.range);
  });

  // ----- bookmarks page -----
  reg.handle('bookmarks:list', () => bookmarks.list());
  reg.handle('bookmarks:search', (r) => bookmarks.search(r.text));
  reg.handle('bookmarks:add', (r) => bookmarks.add({ url: r.url, ...(r.title !== undefined ? { title: r.title } : {}), ...(r.folderId !== undefined ? { folderId: r.folderId } : {}) }));
  reg.handle('bookmarks:update', (r) =>
    bookmarks.update(r.id, {
      ...(r.title !== undefined ? { title: r.title } : {}),
      ...(r.url !== undefined ? { url: r.url } : {}),
      ...(r.folderId !== undefined ? { folderId: r.folderId } : {}),
    }),
  );
  reg.handle('bookmarks:remove', (r) => bookmarks.remove(r.id));
  reg.handle('bookmarks:createFolder', (r) => bookmarks.createFolder(r.name, r.parentId ?? null));
  reg.handle('bookmarks:renameFolder', (r) => bookmarks.renameFolder(r.id, r.name));
  reg.handle('bookmarks:moveFolder', (r) => bookmarks.moveFolder(r.id, r.parentId));
  reg.handle('bookmarks:removeFolder', (r) => bookmarks.removeFolder(r.id));
  reg.handle('bookmarks:import', (r) => importBookmarks(core.window, bookmarks, r.format));
  reg.handle('bookmarks:export', (r) => exportBookmarks(core.window, bookmarks, r.format));

  // ----- downloads page -----
  reg.handle('downloads:list', () => {
    downloads.markSeen();
    return downloads.list();
  });
  reg.handle('downloads:pause', (r) => downloads.pause(r.id));
  reg.handle('downloads:resume', (r) => downloads.resume(r.id));
  reg.handle('downloads:cancel', (r) => downloads.cancel(r.id));
  reg.handle('downloads:remove', (r) => downloads.remove(r.id));
  reg.handle('downloads:open', (r) => downloads.openFile(r.id));
  reg.handle('downloads:showInFolder', (r) => downloads.showInFolder(r.id));
  reg.handle('downloads:clearFinished', () => downloads.clearFinished());

  // ----- new tab page -----
  reg.handle('newtab:get', () => newtab.getData());
  reg.handle('newtab:navigate', (r, event) => {
    const tabId = t.tabIdForWebContents(event.sender as WebContents);
    if (!tabId) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    t.navigate(tabId, r.input);
  });
  reg.handle('newtab:addSite', (r) => newtab.addSite(r));
  reg.handle('newtab:updateSite', (r) => newtab.updateSite(r.id, { title: r.title, url: r.url }));
  reg.handle('newtab:removeSite', (r) => newtab.removeSite(r.id));
  reg.handle('newtab:chooseBackground', async () => {
    const picked = await dialog.showOpenDialog(core.window, {
      title: 'Choose a background image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return { changed: false };
    newtab.setBackgroundFrom(file);
    t.sendToInternalPages(['newtab'], 'data:changed', 'newtab');
    return { changed: true };
  });
  reg.handle('newtab:clearBackground', () => {
    newtab.clearBackground();
    t.sendToInternalPages(['newtab'], 'data:changed', 'newtab');
  });
  return reg;
}
