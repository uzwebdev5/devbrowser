/**
 * Channel names only (no zod) so the sandboxed preloads can import this file without bundling the schema
 * library. These allowlists are the single source of truth for the preloads and the main-process registry.
 */

/** Calls the chrome UI (toolbar, tab strip) may make. */
export const CHROME_INVOKE_CHANNELS = [
  'tabs:list',
  'tabs:create',
  'tabs:close',
  'tabs:activate',
  'tabs:duplicate',
  'tabs:pin',
  'tabs:move',
  'tabs:reopenClosed',
  'nav:navigate',
  'nav:back',
  'nav:forward',
  'nav:reload',
  'nav:stop',
  'zoom:in',
  'zoom:out',
  'zoom:reset',
  'find:start',
  'find:stop',
  'layout:setInsets',
  'window:toggleFullscreen',
  'menu:openApp',
  'menu:openTab',
  'settings:get',
  'app:openPage',
  'bookmarks:toggleCurrent',
  'suggest:query',
  'suggest:move',
  'suggest:accept',
  'suggest:close',
  'downloads:summary',
  'shield:togglePopup',
  'workspaces:chromeGet',
  'workspaces:chromeSwitch',
  'workspaces:chromeManage',
  'workspaces:openMenu',
  'vault:openMenu',
  'ai:toggleSidebar',
  'translate:barAction',
  'vpn:chromeGet',
  'vpn:togglePanel',
  'session:recoveryGet',
  'session:recoveryAction',
] as const;

/** Calls the address-bar suggestion overlay may make. */
export const OVERLAY_INVOKE_CHANNELS = ['suggest:choose'] as const;

/** Calls the DevAI sidebar view may make (it renders only our own UI, never web content). */
export const SIDEBAR_INVOKE_CHANNELS = [
  'ai:state',
  'ai:conversations',
  'ai:open',
  'ai:delete',
  'ai:clear',
  'ai:send',
  'ai:cancel',
  'ai:retry',
  'ai:setProvider',
  'ai:setModel',
  'ai:refreshModels',
  'ai:openLink',
  'ai:openSettings',
  'ai:closeSidebar',
  'ai:pageInfo',
  'ai:copy',
] as const;

/** Calls the shield popup / permission prompt panel may make. */
export const PANEL_INVOKE_CHANNELS = ['panel:action'] as const;

/** Internal pages (devbrowser://<host>); each channel is bound to the hosts that may call it. */
export const PAGE_CHANNEL_HOSTS = {
  'history:search': ['history'],
  'history:delete': ['history'],
  'history:clear': ['history'],
  'bookmarks:list': ['bookmarks'],
  'bookmarks:search': ['bookmarks'],
  'bookmarks:add': ['bookmarks'],
  'bookmarks:update': ['bookmarks'],
  'bookmarks:remove': ['bookmarks'],
  'bookmarks:createFolder': ['bookmarks'],
  'bookmarks:renameFolder': ['bookmarks'],
  'bookmarks:moveFolder': ['bookmarks'],
  'bookmarks:removeFolder': ['bookmarks'],
  'bookmarks:import': ['bookmarks'],
  'bookmarks:export': ['bookmarks'],
  'downloads:list': ['downloads'],
  'downloads:pause': ['downloads'],
  'downloads:resume': ['downloads'],
  'downloads:cancel': ['downloads'],
  'downloads:remove': ['downloads'],
  'downloads:open': ['downloads'],
  'downloads:showInFolder': ['downloads'],
  'downloads:clearFinished': ['downloads'],
  'newtab:get': ['newtab'],
  'newtab:navigate': ['newtab'],
  'newtab:addSite': ['newtab'],
  'newtab:updateSite': ['newtab'],
  'newtab:removeSite': ['newtab'],
  'newtab:chooseBackground': ['newtab'],
  'newtab:clearBackground': ['newtab'],
  'shield:getSettings': ['settings'],
  'shield:setEnabled': ['settings'],
  'shield:setListEnabled': ['settings'],
  'shield:addList': ['settings'],
  'shield:removeList': ['settings'],
  'shield:rollbackList': ['settings'],
  'shield:updateNow': ['settings'],
  'shield:setCustomRules': ['settings'],
  'shield:removeAllowlisted': ['settings'],
  'privacy:get': ['settings'],
  'privacy:set': ['settings'],
  'privacy:clearData': ['settings'],
  'permissions:list': ['settings'],
  'permissions:revoke': ['settings'],
  'permissions:revokeOrigin': ['settings'],
  'permissions:clearAll': ['settings'],
  'workspaces:list': ['settings', 'newtab', 'bookmarks'],
  'workspaces:activate': ['settings', 'newtab'],
  'workspaces:create': ['settings'],
  'workspaces:update': ['settings'],
  'workspaces:setIsolated': ['settings'],
  'workspaces:delete': ['settings'],
  'vault:status': ['vault'],
  'vault:setup': ['vault'],
  'vault:unlock': ['vault'],
  'vault:lock': ['vault'],
  'vault:recover': ['vault'],
  'vault:changePassword': ['vault'],
  'vault:newRecoveryKey': ['vault'],
  'vault:list': ['vault'],
  'vault:reveal': ['vault'],
  'vault:save': ['vault'],
  'vault:delete': ['vault'],
  'vault:copy': ['vault'],
  'vault:generate': ['vault'],
  'vault:touch': ['vault'],
  'vault:setSettings': ['vault'],
  'vault:removeNeverSave': ['vault'],
  'vault:importPick': ['vault'],
  'vault:importCommit': ['vault'],
  'vault:importCancel': ['vault'],
  'vault:exportEncrypted': ['vault'],
  'vault:exportCsv': ['vault'],
  'vault:wipe': ['vault'],
  'aiSettings:get': ['settings'],
  'aiSettings:setKey': ['settings'],
  'aiSettings:removeKey': ['settings'],
  'aiSettings:test': ['settings'],
  'aiSettings:setActive': ['settings'],
  'aiSettings:setModel': ['settings'],
  'aiSettings:revokeConsent': ['settings'],
  'aiSettings:clearConsents': ['settings'],
  'translateSettings:get': ['settings'],
  'translateSettings:set': ['settings'],
  'translateSettings:setProvider': ['settings'],
  'translateSettings:test': ['settings'],
  'translateSettings:history': ['settings'],
  'translateSettings:clearHistory': ['settings'],
  'vpn:get': ['settings'],
  'vpn:listServers': ['settings'],
  'vpn:createProfile': ['settings'],
  'vpn:deleteProfile': ['settings'],
  'vpn:removeOrphan': ['settings'],
  'vpn:connect': ['settings'],
  'vpn:disconnect': ['settings'],
  'vpn:cancel': ['settings'],
  'vpn:reconnect': ['settings'],
  'vpn:setSettings': ['settings'],
  'about:get': ['settings'],
  'updates:check': ['settings'],
  'updates:download': ['settings'],
  'updates:install': ['settings'],
  'updates:setAutoCheck': ['settings'],
  'about:openLicenses': ['settings'],
  'tabsSettings:get': ['settings'],
  'tabsSettings:set': ['settings'],
} as const satisfies Record<string, readonly string[]>;

export type PageInvokeChannel = keyof typeof PAGE_CHANNEL_HOSTS;
export const PAGE_INVOKE_CHANNELS = Object.keys(PAGE_CHANNEL_HOSTS) as PageInvokeChannel[];
export const PAGE_HOSTS = ['history', 'bookmarks', 'downloads', 'newtab', 'settings', 'vault'] as const;
export type PageHost = (typeof PAGE_HOSTS)[number];

export const INVOKE_CHANNELS = [...CHROME_INVOKE_CHANNELS, ...OVERLAY_INVOKE_CHANNELS, ...SIDEBAR_INVOKE_CHANNELS, ...PANEL_INVOKE_CHANNELS, ...PAGE_INVOKE_CHANNELS] as const;

export const EVENT_CHANNELS = ['tabs:state', 'find:result', 'ui:command', 'window:state', 'settings:changed', 'downloads:summary', 'workspaces:state', 'translate:bar', 'ai:sidebarOpen', 'vpn:state', 'session:recovery'] as const;
export const OVERLAY_EVENT_CHANNELS = ['suggest:state'] as const;
export const SIDEBAR_EVENT_CHANNELS = ['ai:event'] as const;
export const PANEL_EVENT_CHANNELS = ['panel:state'] as const;
export const PAGE_EVENT_CHANNELS = ['downloads:updated', 'data:changed'] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export type EventChannel = (typeof EVENT_CHANNELS)[number];
export type OverlayEventChannel = (typeof OVERLAY_EVENT_CHANNELS)[number];
export type PageEventChannel = (typeof PAGE_EVENT_CHANNELS)[number];

export const invokeChannelSet: ReadonlySet<string> = new Set<string>(INVOKE_CHANNELS);
export const eventChannelSet: ReadonlySet<string> = new Set<string>(EVENT_CHANNELS);
export const overlayEventChannelSet: ReadonlySet<string> = new Set<string>(OVERLAY_EVENT_CHANNELS);
export const sidebarEventChannelSet: ReadonlySet<string> = new Set<string>(SIDEBAR_EVENT_CHANNELS);
export const panelEventChannelSet: ReadonlySet<string> = new Set<string>(PANEL_EVENT_CHANNELS);
export const pageEventChannelSet: ReadonlySet<string> = new Set<string>(PAGE_EVENT_CHANNELS);

export type ChannelAccess = { kind: 'chrome' } | { kind: 'overlay' } | { kind: 'sidebar' } | { kind: 'panel' } | { kind: 'page'; hosts: readonly string[] };

const chromeSet: ReadonlySet<string> = new Set<string>(CHROME_INVOKE_CHANNELS);
const overlaySet: ReadonlySet<string> = new Set<string>(OVERLAY_INVOKE_CHANNELS);
const sidebarSet: ReadonlySet<string> = new Set<string>(SIDEBAR_INVOKE_CHANNELS);
const panelSet: ReadonlySet<string> = new Set<string>(PANEL_INVOKE_CHANNELS);

/** Who may call a channel. Enforced in main on every call (sender identity + page host), not in the preload. */
export function accessFor(channel: string): ChannelAccess | null {
  if (chromeSet.has(channel)) return { kind: 'chrome' };
  if (overlaySet.has(channel)) return { kind: 'overlay' };
  if (panelSet.has(channel)) return { kind: 'panel' };
  if (sidebarSet.has(channel)) return { kind: 'sidebar' };
  // Own-property check: inherited names such as `__proto__` or `constructor` must never resolve.
  if (!Object.hasOwn(PAGE_CHANNEL_HOSTS, channel)) return null;
  return { kind: 'page', hosts: (PAGE_CHANNEL_HOSTS as Record<string, readonly string[]>)[channel] ?? [] };
}
