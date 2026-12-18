import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, clipboard, dialog, ipcMain, shell, type WebContents } from 'electron';
import type { AboutInfoDto, TabsSettingsDto, UpdateStateDto } from '../../../shared/updates/types';
import { accessFor } from '../../../shared/ipc/channels';
import { exactOrigin } from '../../../shared/privacy/origin';
import type { PrivacySettingsDto, ShieldSettingsDto } from '../../../shared/privacy/types';
import type { BrowserCore } from '../browser/browser-core';
import type { ClearDataService } from '../privacy/clear-data-service';
import type { CoreRegistry } from '../windows/core-registry';
import type { SettingsStore } from '../browser/settings';
import { generatePassword } from '../vault/generator';
import { VaultError } from '../vault/vault-service';
import { vaultCall, type VaultController } from '../vault/vault-controller';
import { WORKSPACE_COLORS, WORKSPACE_ICONS } from '../../../shared/workspaces/types';
import { exportBookmarks, importBookmarks } from '../bookmarks/bookmark-files';
import { roleOf } from '../security/guards';
import { AiError } from '../ai/errors';
import { KeyStoreUnavailableError } from '../ai/key-store';
import type { AiAction } from '../../../shared/ai/types';
import type { AppServices } from '../services';
import { VpnBusyError } from '../vpn/connection-manager';
import { VpnUserError } from '../vpn/vpn-service';
import { IpcHandlerError, IpcRegistry, type IpcEventLike } from './registry';

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function aboutInfo(updates: UpdateStateDto): AboutInfoDto {
  return {
    name: 'DevBrowser',
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chromium: process.versions.chrome ?? '',
    node: process.versions.node,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    licensesAvailable: app.isPackaged && existsSync(join(process.resourcesPath, 'LICENSES.chromium.html')),
    updates,
  };
}

function tabsSettingsDto(services: AppServices): TabsSettingsDto {
  return { discardEnabled: services.settings.get('tabs.discard_enabled'), discardMinutes: services.settings.get('tabs.discard_minutes') };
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
export function registerIpcHandlers(
  cores: CoreRegistry<BrowserCore>,
  settings: SettingsStore,
  services: AppServices,
  trustedUiOrigin: string,
  clearData: ClearDataService,
  vaultCtl: VaultController,
): IpcRegistry {
  const isTrustedSender = (event: IpcEventLike, channel: string): boolean => {
    const access = accessFor(channel);
    if (!access) return false;
    const sender = event.sender as WebContents;
    const frame = event.senderFrame as { url?: string } | undefined;
    if (!frame) return false;
    const core = cores.forWebContents(sender);
    if (!core) return false;
    if (access.kind === 'chrome') {
      return sender === core.chromeView.webContents && frame === (sender.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (access.kind === 'overlay') {
      const o = core.overlay.webContents;
      return !!o && sender === o && frame === (o.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (access.kind === 'sidebar') {
      const o = core.sidebar.webContents;
      return !!o && sender === o && frame === (o.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (access.kind === 'panel') {
      const o = core.panel.webContents;
      return !!o && sender === o && frame === (o.mainFrame as unknown) && originOf(frame.url ?? '') === trustedUiOrigin;
    }
    if (roleOf(sender) !== 'tab' || frame !== (sender.mainFrame as unknown)) return false;
    const u = parse(frame.url ?? '');
    return !!u && u.protocol === 'devbrowser:' && access.hosts.includes(u.hostname);
  };

  const reg = new IpcRegistry(ipcMain as never, isTrustedSender, (msg, err) => {
    console.error(`[ipc] ${msg}`, err instanceof Error ? err.message : '');
  });
  /** The window a call came from (authorisation already guaranteed it exists). */
  const win = (e: IpcEventLike): BrowserCore => {
    const core = cores.forWebContents(e.sender as WebContents);
    if (!core) throw new IpcHandlerError('FORBIDDEN', 'Unknown window');
    return core;
  };
  const { bookmarks } = services;
  const { privacy } = services;
  const notifySettingsPages = (what: 'shield' | 'permissions'): void => {
    for (const c of cores.all()) c.tabs.sendToInternalPages(['settings'], 'data:changed', what);
  };
  const refreshAllTabs = (): void => {
    for (const c of cores.all()) c.tabs.refresh();
  };

  // ----- chrome UI -----
  reg.handle('tabs:list', (_r, e) => win(e).tabs.snapshot());
  reg.handle('tabs:create', (r, e) => win(e).tabs.create({ ...(r.url !== undefined ? { url: r.url } : {}), activate: r.activate ?? true }));
  reg.handle('tabs:close', (r, e) => win(e).tabs.close(r.tabId));
  reg.handle('tabs:activate', (r, e) => {
    const c = win(e);
    c.overlay.close();
    c.tabs.activate(r.tabId);
  });
  reg.handle('tabs:duplicate', (r, e) => win(e).tabs.duplicate(r.tabId));
  reg.handle('tabs:pin', (r, e) => win(e).tabs.setPinned(r.tabId, r.pinned));
  reg.handle('tabs:move', (r, e) => win(e).tabs.move(r.tabId, r.toIndex));
  reg.handle('tabs:reopenClosed', (_r, e) => win(e).tabs.reopenClosed());
  reg.handle('nav:navigate', (r, e) => {
    const c = win(e);
    c.overlay.close();
    c.tabs.navigate(r.tabId, r.input);
    // Page view takes focus so keyboard goes to the page after Enter.
    c.tabs.activeView()?.webContents.focus();
  });
  reg.handle('nav:back', (r, e) => win(e).tabs.back(r.tabId));
  reg.handle('nav:forward', (r, e) => win(e).tabs.forward(r.tabId));
  reg.handle('nav:reload', (r, e) => win(e).tabs.reload(r.tabId));
  reg.handle('nav:stop', (r, e) => win(e).tabs.stop(r.tabId));
  reg.handle('zoom:in', (r, e) => win(e).tabs.zoomIn(r.tabId));
  reg.handle('zoom:out', (r, e) => win(e).tabs.zoomOut(r.tabId));
  reg.handle('zoom:reset', (r, e) => win(e).tabs.zoomReset(r.tabId));
  reg.handle('find:start', (r, e) => {
    win(e).tabs.find(r.tabId, r.text, {
      ...(r.forward !== undefined ? { forward: r.forward } : {}),
      ...(r.findNext !== undefined ? { findNext: r.findNext } : {}),
      ...(r.matchCase !== undefined ? { matchCase: r.matchCase } : {}),
    });
  });
  reg.handle('find:stop', (r, e) => {
    const c = win(e);
    c.tabs.stopFind(r.tabId);
    c.tabs.activeView()?.webContents.focus();
  });
  reg.handle('layout:setInsets', (r, e) => win(e).setTopInset(r.top));
  reg.handle('window:toggleFullscreen', (_r, e) => win(e).toggleFullscreen());
  reg.handle('menu:openApp', (r, e) => win(e).openAppMenu(r.x, r.y));
  reg.handle('menu:openTab', (r, e) => {
    const c = win(e);
    if (!c.tabs.getTab(r.tabId)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    c.openTabMenu(r.tabId, r.x, r.y);
  });
  reg.handle('settings:get', () => settings.get());
  reg.handle('app:openPage', (r, e) => (r.page === 'settings' ? win(e).tabs.openInternal('settings', '/privacy') : win(e).tabs.openInternal(r.page)));
  reg.handle('workspaces:chromeGet', (_r, e) => win(e).workspacesState());
  reg.handle('workspaces:chromeSwitch', (r, e) => win(e).switchWorkspace(r.id));
  reg.handle('workspaces:openMenu', (r, e) => win(e).openWorkspaceMenu(r.x, r.y));
  reg.handle('workspaces:chromeManage', (_r, e) => win(e).tabs.openInternal('settings', '/workspaces'));
  reg.handle('vpn:chromeGet', () => services.vpn.panelState());
  reg.handle('vpn:togglePanel', (r, e) => win(e).toggleVpnPanel(r.x, r.y));
  reg.handle('vault:openMenu', (r, e) => vaultCtl.openMenu(win(e), r.x, r.y));
  reg.handle('bookmarks:toggleCurrent', (r, e) => {
    const c = win(e);
    if (!c.tabs.getTab(r.tabId)) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    return c.toggleBookmark(r.tabId);
  });
  reg.handle('suggest:query', (r, e) => win(e).overlay.query(r.text, r.anchor));
  reg.handle('suggest:move', (r, e) => win(e).overlay.move(r.delta));
  reg.handle('suggest:accept', (_r, e) => win(e).overlay.accept());
  reg.handle('suggest:close', (_r, e) => win(e).overlay.close());
  reg.handle('downloads:summary', (_r, e) => win(e).services.downloads.summary());
  reg.handle('shield:togglePopup', (r, e) => win(e).toggleShieldPopup(r.x, r.y));

  // ----- suggestion overlay -----
  reg.handle('suggest:choose', (r, e) => win(e).overlay.choose(r.index));

  // ----- shield popup / permission prompt -----
  reg.handle('panel:action', (r, e) => win(e).handlePanelAction(r));

  // ----- history page (a private window shows no history and cannot change it) -----
  reg.handle('history:search', (r, e) => (win(e).incognito ? { entries: [], hasMore: false } : services.history.search(r)));
  reg.handle('history:delete', (r, e) => {
    if (!win(e).incognito) services.history.delete(r.id);
  });
  reg.handle('history:clear', (r, e) => {
    if (!win(e).incognito) services.history.clear(r.range);
  });

  // ----- bookmarks page -----
  reg.handle('bookmarks:list', () => bookmarks.list());
  reg.handle('bookmarks:search', (r) => bookmarks.search(r.text));
  reg.handle('bookmarks:add', (r) => bookmarks.add({ url: r.url, ...(r.title !== undefined ? { title: r.title } : {}), ...(r.folderId !== undefined ? { folderId: r.folderId } : {}), ...(r.scope !== undefined ? { scope: r.scope } : {}) }));
  reg.handle('bookmarks:update', (r) =>
    bookmarks.update(r.id, {
      ...(r.title !== undefined ? { title: r.title } : {}),
      ...(r.url !== undefined ? { url: r.url } : {}),
      ...(r.folderId !== undefined ? { folderId: r.folderId } : {}),
      ...(r.scope !== undefined ? { scope: r.scope } : {}),
    }),
  );
  reg.handle('bookmarks:remove', (r) => bookmarks.remove(r.id));
  reg.handle('bookmarks:createFolder', (r) => bookmarks.createFolder(r.name, r.parentId ?? null));
  reg.handle('bookmarks:renameFolder', (r) => bookmarks.renameFolder(r.id, r.name));
  reg.handle('bookmarks:moveFolder', (r) => bookmarks.moveFolder(r.id, r.parentId));
  reg.handle('bookmarks:removeFolder', (r) => bookmarks.removeFolder(r.id));
  reg.handle('bookmarks:import', (r, e) => importBookmarks(win(e).window, bookmarks, r.format));
  reg.handle('bookmarks:export', (r, e) => exportBookmarks(win(e).window, bookmarks, r.format));

  // ----- downloads page (each window sees its own list: a private window's downloads stay in that window) -----
  reg.handle('downloads:list', (_r, e) => {
    const d = win(e).services.downloads;
    d.markSeen();
    return d.list();
  });
  reg.handle('downloads:pause', (r, e) => win(e).services.downloads.pause(r.id));
  reg.handle('downloads:resume', (r, e) => win(e).services.downloads.resume(r.id));
  reg.handle('downloads:cancel', (r, e) => win(e).services.downloads.cancel(r.id));
  reg.handle('downloads:remove', (r, e) => win(e).services.downloads.remove(r.id));
  reg.handle('downloads:open', (r, e) => win(e).services.downloads.openFile(r.id));
  reg.handle('downloads:showInFolder', (r, e) => win(e).services.downloads.showInFolder(r.id));
  reg.handle('downloads:clearFinished', (_r, e) => win(e).services.downloads.clearFinished());

  // ----- new tab page -----
  reg.handle('newtab:get', (_r, e) => services.newtab.getData({ privateMode: win(e).incognito }));
  reg.handle('newtab:navigate', (r, e) => {
    const c = win(e);
    const tabId = c.tabs.tabIdForWebContents(e.sender as WebContents);
    if (!tabId) throw new IpcHandlerError('NOT_FOUND', 'Tab not found');
    c.tabs.navigate(tabId, r.input);
  });
  const newtab = services.newtab;
  reg.handle('newtab:addSite', (r) => newtab.addSite(r));
  reg.handle('newtab:updateSite', (r) => newtab.updateSite(r.id, { title: r.title, url: r.url }));
  reg.handle('newtab:removeSite', (r) => newtab.removeSite(r.id));
  reg.handle('newtab:chooseBackground', async (_r, e) => {
    const c = win(e);
    const picked = await dialog.showOpenDialog(c.window, {
      title: 'Choose a background image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return { changed: false };
    newtab.setBackgroundFrom(file);
    for (const w of cores.all()) w.tabs.sendToInternalPages(['newtab'], 'data:changed', 'newtab');
    return { changed: true };
  });
  reg.handle('newtab:clearBackground', () => {
    newtab.clearBackground();
    for (const w of cores.all()) w.tabs.sendToInternalPages(['newtab'], 'data:changed', 'newtab');
  });

  // ----- settings: DevShield -----
  const shieldDto = (): ShieldSettingsDto => {
    const since = Date.now() - 7 * 86_400_000;
    const sum = (cat: string): number => services.repos.shield.summarySince(since).find((r) => r.category === cat)?.count ?? 0;
    return {
      enabled: privacy.shieldSettings.globalEnabled(),
      customRules: services.repos.shield.getGlobal().customRules,
      lists: privacy.lists.dtos(),
      allowlist: privacy.shieldSettings.allowlist(),
      activeRules: privacy.matcher.activeRules,
      updating: privacy.lists.isUpdating(),
      blockedLast7Days: { ads: sum('ad'), trackers: sum('tracker'), other: sum('malicious') + sum('custom'), total: 0 },
    };
  };
  reg.handle('shield:getSettings', () => {
    privacy.recorder.flush();
    const d = shieldDto();
    d.blockedLast7Days.total = d.blockedLast7Days.ads + d.blockedLast7Days.trackers + d.blockedLast7Days.other;
    return d;
  });
  reg.handle('shield:setEnabled', (r) => {
    privacy.shieldSettings.setGlobalEnabled(r.enabled);
    refreshAllTabs();
    notifySettingsPages('shield');
  });
  reg.handle('shield:setListEnabled', (r) => {
    privacy.lists.setEnabled(r.id, r.enabled);
    notifySettingsPages('shield');
  });
  reg.handle('shield:addList', async (r) => {
    const { list, update } = await privacy.lists.addCustom(r.url, r.name);
    notifySettingsPages('shield');
    return { list, error: update.outcome === 'failed' ? (update.error ?? 'The list could not be loaded') : null };
  });
  reg.handle('shield:removeList', async (r) => {
    await privacy.lists.removeCustom(r.id);
    notifySettingsPages('shield');
  });
  reg.handle('shield:rollbackList', async (r) => {
    await privacy.lists.rollback(r.id);
    notifySettingsPages('shield');
  });
  reg.handle('shield:updateNow', async () => {
    const res = await privacy.lists.updateAll();
    notifySettingsPages('shield');
    return res;
  });
  reg.handle('shield:setCustomRules', (r) => {
    const { rules, invalid } = privacy.lists.setCustomRules(r.text);
    notifySettingsPages('shield');
    return { rules, invalid };
  });
  reg.handle('shield:removeAllowlisted', (r) => {
    privacy.shieldSettings.setSiteEnabled(r.host, true);
    refreshAllTabs();
    notifySettingsPages('shield');
  });

  // ----- settings: privacy -----
  const privacyDto = (): PrivacySettingsDto => ({
    sendGpc: services.settings.get('privacy.send_gpc'),
    askDownloadLocation: services.settings.get('downloads.ask_where'),
  });
  reg.handle('privacy:get', () => privacyDto());
  reg.handle('privacy:set', (r) => {
    if (r.sendGpc !== undefined) services.settings.set('privacy.send_gpc', r.sendGpc);
    if (r.askDownloadLocation !== undefined) services.settings.set('downloads.ask_where', r.askDownloadLocation);
    return privacyDto();
  });
  reg.handle('privacy:clearData', async (r) => {
    const out = await clearData.clear(r);
    for (const c of cores.all()) c.tabs.sendToInternalPages(['history', 'downloads', 'newtab'], 'data:changed', 'history');
    return out;
  });

  // ----- settings: site permissions (persistent decisions only; private windows keep theirs in memory) -----
  reg.handle('permissions:list', () => privacy.permissions.list());
  reg.handle('permissions:revoke', (r) => {
    const origin = exactOrigin(r.origin);
    if (!origin) throw new IpcHandlerError('INVALID_ARGUMENT', 'Not a valid website address');
    privacy.permissions.revoke(origin, r.permission);
    notifySettingsPages('permissions');
  });
  reg.handle('permissions:revokeOrigin', (r) => {
    const origin = exactOrigin(r.origin);
    if (!origin) throw new IpcHandlerError('INVALID_ARGUMENT', 'Not a valid website address');
    privacy.permissions.revokeOrigin(origin);
    notifySettingsPages('permissions');
  });
  reg.handle('permissions:clearAll', () => {
    privacy.permissions.clearAll();
    notifySettingsPages('permissions');
  });

  // ----- workspaces (settings/newtab/bookmarks pages) -----
  const wsSvc = services.workspaces;
  reg.handle('workspaces:list', (_r, e) => ({
    ...win(e).workspacesState(),
    options: { icons: WORKSPACE_ICONS, colors: WORKSPACE_COLORS },
    engines: services.engines.list().map((en) => ({ id: en.id, name: en.name })),
  }));
  reg.handle('workspaces:activate', (r, e) => win(e).switchWorkspace(r.id));
  reg.handle('workspaces:create', (r, e) => {
    const ws = wsSvc.create({ name: r.name, icon: r.icon, color: r.color, ...(r.isolated !== undefined ? { isolated: r.isolated } : {}), ...(r.searchEngineId !== undefined ? { searchEngineId: r.searchEngineId } : {}) });
    win(e).emitWorkspaces();
    return ws;
  });
  reg.handle('workspaces:update', (r, e) => {
    const ws = wsSvc.update(r.id, { ...(r.name !== undefined ? { name: r.name } : {}), ...(r.icon !== undefined ? { icon: r.icon } : {}), ...(r.color !== undefined ? { color: r.color } : {}), ...(r.searchEngineId !== undefined ? { searchEngineId: r.searchEngineId } : {}) });
    const c = win(e);
    if (wsSvc.activeId() === r.id) services.engines.setOverride(ws.searchEngineId);
    c.emitWorkspaces();
    return ws;
  });
  reg.handle('workspaces:setIsolated', (r, e) => win(e).setWorkspaceIsolated(r.id, r.isolated, r.confirmed === true));
  reg.handle('workspaces:delete', (r, e) => win(e).deleteWorkspace(r.id, r.mode === 'move' ? { mode: 'move', targetId: r.targetId as string } : { mode: 'delete' }));

  // ----- DevVault page: every handler is main-only, keys never leave main, errors become user messages -----
  const vault = services.vault;
  const touch = (): void => vault.touch();
  const status = () => vaultCtl.statusDto();
  reg.handle('vault:status', () => status());
  reg.handle('vault:setup', (r) => vaultCall(async () => (await vault.setup(r.masterPassword))));
  reg.handle('vault:unlock', (r) => vaultCall(() => vault.unlock(r.masterPassword)));
  reg.handle('vault:lock', () => vault.lock());
  reg.handle('vault:recover', (r) => vaultCall(() => vault.unlockWithRecovery(r.recoveryKey, r.newMasterPassword)));
  reg.handle('vault:changePassword', (r) => vaultCall(() => vault.changeMasterPassword(r.oldPassword, r.newPassword)));
  reg.handle('vault:newRecoveryKey', (r) => vaultCall(() => vault.regenerateRecoveryKey(r.masterPassword)));
  reg.handle('vault:list', (r) => vaultCall(() => vault.search(r.query ?? '')));
  reg.handle('vault:reveal', (r) => vaultCall(() => ({ id: r.id, ...vault.reveal(r.id) })));
  reg.handle('vault:save', (r) =>
    vaultCall(() => {
      const f = { origin: r.origin, title: r.title, username: r.username, password: r.password, notes: r.notes };
      return r.id ? vault.update(r.id, f) : vault.create(f);
    }),
  );
  reg.handle('vault:delete', (r) => vaultCall(() => vault.delete(r.id)));
  reg.handle('vault:copy', (r) =>
    vaultCall(async () => {
      const v = r.field === 'password' ? vault.secretForFill(r.id).password : vault.reveal(r.id).username;
      await vaultCtl.copyToClipboard(v);
    }),
  );
  reg.handle('vault:generate', (r) => {
    touch();
    try {
      return generatePassword(r);
    } catch (err) {
      throw new VaultError('INVALID', err instanceof Error ? err.message : 'Invalid options');
    }
  });
  reg.handle('vault:touch', () => touch());
  reg.handle('vault:setSettings', (r) => {
    services.settings.set('vault.autolock_minutes', r.autoLockMinutes);
    vault.rearm();
  });
  reg.handle('vault:removeNeverSave', (r) => {
    services.settings.set('vault.never_save', services.settings.get('vault.never_save').filter((o) => o !== r.origin));
  });
  reg.handle('vault:importPick', (r, e) => vaultCall(() => vaultCtl.importPick(win(e), r.kind, r.passphrase)));
  reg.handle('vault:importCommit', (r) => vaultCall(() => vaultCtl.importCommit(r.token)));
  reg.handle('vault:importCancel', (r) => vaultCtl.importCancel(r.token));
  reg.handle('vault:exportEncrypted', (r, e) =>
    vaultCall(async () => {
      const data = await vault.exportEncrypted(r.masterPassword, r.passphrase);
      const path = await vaultCtl.saveFile(win(e), 'Save encrypted vault export', 'devvault-backup.dvvault', '.dvvault', data);
      if (!path) return { done: false };
      services.settings.set('vault.last_backup_at', Date.now());
      return { done: true, path };
    }),
  );
  reg.handle('vault:exportCsv', (r, e) =>
    vaultCall(async () => {
      const csv = await vault.exportCsv(r.masterPassword);
      const path = await vaultCtl.saveFile(win(e), 'Save UNENCRYPTED passwords (CSV)', 'devvault-passwords.csv', '.csv', csv);
      return path ? { done: true, path } : { done: false };
    }),
  );
  reg.handle('vault:wipe', () => vault.wipe());

  // ----- DevAI / DevTranslate -----
  const { ai, translate } = services;
  /** Provider/key errors carry user-safe text written in our code; other errors stay opaque. */
  const aiCall = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AiError) throw new IpcHandlerError(err.kind === 'bad_request' ? 'INVALID_ARGUMENT' : 'FORBIDDEN', err.message);
      if (err instanceof KeyStoreUnavailableError) throw new IpcHandlerError('FORBIDDEN', err.message);
      throw err;
    }
  };
  ai.onChange(() => {
    for (const c of cores.all()) c.sidebar.send('ai:event', { type: 'state' });
  });
  reg.handle('ai:toggleSidebar', (_r, e) => win(e).toggleSidebar());
  reg.handle('session:recoveryGet', (_r, e) => win(e).recoveryState());
  reg.handle('session:recoveryAction', (r, e) => win(e).recoveryAction(r.action));
  reg.handle('translate:barAction', (r, e) => win(e).translator.action(r.tabId, r.action));

  reg.handle('ai:state', (_r, e) => {
    const c = win(e);
    const st = ai.state(c.incognito);
    for (const p of st.providers) if (p.hasKey && p.models.length === 0) ai.warmModels(p.kind);
    return st;
  });
  reg.handle('ai:conversations', (_r, e) => ai.listConversations(win(e).aiContext()));
  reg.handle('ai:open', (r, e) => ai.openConversation(win(e).aiContext(), r.id));
  reg.handle('ai:delete', (r, e) => ai.deleteConversation(win(e).aiContext(), r.id));
  reg.handle('ai:clear', (r, e) => ai.clearConversation(win(e).aiContext(), r.id));
  reg.handle('ai:send', (r, e) => aiCall(() => ai.send(win(e).aiContext(), { ...r, action: r.action as AiAction }, 'w')));
  reg.handle('ai:cancel', (r) => {
    ai.cancel(r.requestId);
  });
  reg.handle('ai:retry', (r, e) => aiCall(() => ai.retry(win(e).aiContext(), r.conversationId, 'w')));
  reg.handle('ai:setProvider', (r) => aiCall(() => ai.setActive(r.kind)));
  reg.handle('ai:setModel', (r) => ai.setModel(r.kind, r.model));
  reg.handle('ai:refreshModels', (r) => ai.testConnection(r.kind));
  reg.handle('ai:openLink', (r, e) => win(e).openAiLink(r.url));
  reg.handle('ai:openSettings', (_r, e) => win(e).tabs.openInternal('settings', '/ai'));
  reg.handle('ai:closeSidebar', (_r, e) => win(e).toggleSidebar(false));
  reg.handle('ai:copy', (r) => clipboard.writeText(r.text));
  reg.handle('ai:pageInfo', (_r, e) => win(e).aiPageInfo());

  reg.handle('aiSettings:get', () => ({ state: ai.state(false), consents: services.repos.ai.listConsents() }));
  reg.handle('aiSettings:setKey', (r) => aiCall(() => ai.setKey(r.kind, r.key)));
  reg.handle('aiSettings:removeKey', (r) => ai.removeKey(r.kind));
  reg.handle('aiSettings:test', async (r) => {
    const out = await ai.testConnection(r.kind);
    return { ...out, state: ai.state(false) };
  });
  reg.handle('aiSettings:setActive', (r) =>
    aiCall(() => {
      ai.setActive(r.kind);
      return ai.state(false);
    }),
  );
  reg.handle('aiSettings:setModel', (r) => {
    ai.setModel(r.kind, r.model);
    return ai.state(false);
  });
  reg.handle('aiSettings:revokeConsent', (r) => services.repos.ai.removeConsent(r.origin, r.provider));
  reg.handle('aiSettings:clearConsents', () => services.repos.ai.clearConsents());
  reg.handle('translateSettings:get', () => translate.settingsDto());
  reg.handle('translateSettings:set', (r) => {
    translate.setSettings({
      ...(r.provider !== undefined ? { provider: r.provider } : {}),
      ...(r.target !== undefined ? { target: r.target } : {}),
      ...(r.autoDetect !== undefined ? { autoDetect: r.autoDetect } : {}),
      ...(r.neverLanguages !== undefined ? { neverLanguages: r.neverLanguages } : {}),
      ...(r.neverSites !== undefined ? { neverSites: r.neverSites } : {}),
      ...(r.storeExcerpts !== undefined ? { storeExcerpts: r.storeExcerpts } : {}),
    });
    return translate.settingsDto();
  });
  reg.handle('translateSettings:setProvider', (r) =>
    aiCall(async () => {
      await translate.setProviderConfig({ id: r.id, ...(r.key !== undefined ? { apiKey: r.key } : {}), ...(r.endpoint !== undefined ? { endpoint: r.endpoint } : {}), ...(r.clearKey !== undefined ? { clearKey: r.clearKey } : {}) });
      return translate.settingsDto();
    }),
  );
  reg.handle('translateSettings:test', (r) => translate.testProvider(r.id));
  reg.handle('translateSettings:history', () => translate.history());
  reg.handle('translateSettings:clearHistory', () => translate.clearHistory());
  // ----- DevVPN (settings page). Errors with user-safe text become INVALID_ARGUMENT / FORBIDDEN, never stack traces. -----
  const { vpn } = services;
  const vpnCall = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof VpnUserError) throw new IpcHandlerError(err.code === 'not_found' ? 'NOT_FOUND' : err.code === 'unsupported' || err.code === 'confirmation' ? 'FORBIDDEN' : 'INVALID_ARGUMENT', err.message);
      if (err instanceof VpnBusyError) throw new IpcHandlerError('INVALID_ARGUMENT', err.message);
      if (err instanceof KeyStoreUnavailableError) throw new IpcHandlerError('FORBIDDEN', err.message);
      throw err;
    }
  };
  vpn.onChange(() => {
    for (const c of cores.all()) {
      c.refreshVpn();
      c.tabs.sendToInternalPages(['settings'], 'data:changed', 'vpn');
    }
  });
  // ----- About and updates (settings page). The updater never installs by itself; download needs the explicit call. -----
  const { updates } = services;
  updates.onChange(() => {
    for (const c of cores.all()) c.tabs.sendToInternalPages(['settings'], 'data:changed', 'updates');
  });
  reg.handle('about:get', () => aboutInfo(updates.state()));
  reg.handle('about:openLicenses', () => {
    const file = join(process.resourcesPath, 'LICENSES.chromium.html');
    if (app.isPackaged && existsSync(file)) shell.showItemInFolder(file);
  });
  reg.handle('updates:check', () => updates.check(true));
  reg.handle('updates:download', () => updates.download());
  reg.handle('updates:install', () => ({ installing: updates.install() }));
  reg.handle('updates:setAutoCheck', (r) => {
    services.settings.set('updates.auto_check', r.enabled);
    return updates.state();
  });
  reg.handle('tabsSettings:get', () => tabsSettingsDto(services));
  reg.handle('tabsSettings:set', (r) => {
    if (r.discardEnabled !== undefined) services.settings.set('tabs.discard_enabled', r.discardEnabled);
    if (r.discardMinutes !== undefined) services.settings.set('tabs.discard_minutes', r.discardMinutes);
    return tabsSettingsDto(services);
  });
  reg.handle('vpn:get', () => vpn.overview());
  reg.handle('vpn:listServers', (r) => vpnCall(() => vpn.listServers(r.refresh === true)));
  reg.handle('vpn:createProfile', (r, e) =>
    vpnCall(async () => {
      if (!vpn.supported) throw new VpnUserError('DevVPN requires Windows.', 'unsupported');
      // The first profile changes the user's system: ask in a native dialog the page cannot answer for the user.
      let confirmed = vpn.systemConfirmed();
      if (!confirmed) {
        const { response } = await dialog.showMessageBox(win(e).window, {
          type: 'question',
          buttons: ['Create profile', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'DevVPN',
          message: 'Create a Windows VPN profile?',
          detail:
            'DevBrowser will add a VPN profile named "DevBrowser - ..." to Windows (Settings > Network > VPN) for your user account. ' +
            'When connected, the VPN applies to ALL programs on this PC, not only DevBrowser. ' +
            'DevBrowser only ever removes profiles it created itself, and removes them when you delete the profile in DevBrowser.',
        });
        if (response !== 0) throw new VpnUserError('Profile creation was cancelled.', 'confirmation');
        confirmed = true;
      }
      return vpn.createProfile(r, confirmed);
    }),
  );
  reg.handle('vpn:deleteProfile', (r) => vpnCall(() => vpn.deleteProfile(r.id)));
  reg.handle('vpn:removeOrphan', (r) => vpnCall(() => vpn.removeOrphan(r.name)));
  reg.handle('vpn:connect', (r) => vpnCall(() => vpn.connect(r.id)));
  reg.handle('vpn:disconnect', () => vpnCall(() => vpn.disconnect()));
  reg.handle('vpn:cancel', () => vpn.cancel());
  reg.handle('vpn:reconnect', () => vpnCall(() => vpn.reconnect()));
  reg.handle('vpn:setSettings', (r) => vpnCall(() => vpn.setSettings({ ...(r.verifyIp !== undefined ? { verifyIp: r.verifyIp } : {}), ...(r.ipEchoUrl !== undefined ? { ipEchoUrl: r.ipEchoUrl } : {}), ...(r.autoReconnect !== undefined ? { autoReconnect: r.autoReconnect } : {}) })));
  return reg;
}
