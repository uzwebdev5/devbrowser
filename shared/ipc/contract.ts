import { z } from 'zod';
import { PERMISSION_KINDS } from '../privacy/permissions';
import { MAX_URL_LENGTH } from '../address-bar/url-policy';
import type { InvokeChannel } from './channels';
import { AI_ACTIONS, AI_KINDS, TRANSLATE_LANGUAGES } from '../ai/types';
import { WORKSPACE_COLORS, WORKSPACE_ICONS, WORKSPACE_NAME_MAX } from '../workspaces/types';

const TabId = z.string().min(1).max(64);

const Id = z.string().min(1).max(64);
const Url = z.string().min(1).max(MAX_URL_LENGTH);
const Empty = z.object({}).strict();
/** Passwords are never trimmed or normalised here; length-bounded only. */
const Secret = z.string().min(1).max(1024);
const TabRef = z.object({ tabId: TabId }).strict();

/** Request schemas for every invoke channel. Strict objects: unknown keys are rejected. */
export const invokeSchemas = {
  'tabs:list': Empty,
  'tabs:create': z.object({ url: z.string().max(MAX_URL_LENGTH).optional(), activate: z.boolean().optional() }).strict(),
  'tabs:close': TabRef,
  'tabs:activate': TabRef,
  'tabs:duplicate': TabRef,
  'tabs:pin': z.object({ tabId: TabId, pinned: z.boolean() }).strict(),
  'tabs:move': z.object({ tabId: TabId, toIndex: z.number().int().min(0).max(10_000) }).strict(),
  'tabs:reopenClosed': Empty,
  'nav:navigate': z.object({ tabId: TabId, input: z.string().max(MAX_URL_LENGTH) }).strict(),
  'nav:back': TabRef,
  'nav:forward': TabRef,
  'nav:reload': TabRef,
  'nav:stop': TabRef,
  'zoom:in': TabRef,
  'zoom:out': TabRef,
  'zoom:reset': TabRef,
  'find:start': z
    .object({
      tabId: TabId,
      text: z.string().min(1).max(512),
      forward: z.boolean().optional(),
      findNext: z.boolean().optional(),
      matchCase: z.boolean().optional(),
    })
    .strict(),
  'find:stop': TabRef,
  // Height in CSS px of the chrome UI above the page content (tab strip + toolbar + find bar).
  'layout:setInsets': z.object({ top: z.number().int().min(0).max(400) }).strict(),
  'window:toggleFullscreen': Empty,
  'menu:openApp': z.object({ x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) }).strict(),
  'menu:openTab': z
    .object({ tabId: TabId, x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) })
    .strict(),
  'settings:get': Empty,
  'app:openPage': z.object({ page: z.enum(['newtab', 'history', 'bookmarks', 'downloads', 'settings', 'vault']) }).strict(),
  'vpn:chromeGet': Empty,
  'vpn:togglePanel': z.object({ x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) }).strict(),
  'bookmarks:toggleCurrent': TabRef,
  'suggest:query': z
    .object({ text: z.string().max(512), anchor: z.object({ x: z.number().min(0).max(20_000), y: z.number().min(0).max(20_000), width: z.number().min(50).max(4000) }).strict() })
    .strict(),
  'suggest:move': z.object({ delta: z.union([z.literal(1), z.literal(-1)]) }).strict(),
  'suggest:accept': Empty,
  'suggest:close': Empty,
  'downloads:summary': Empty,
  'shield:togglePopup': z.object({ x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) }).strict(),
  'suggest:choose': z.object({ index: z.number().int().min(0).max(50) }).strict(),

  'history:search': z
    .object({
      text: z.string().max(256).optional(),
      from: z.number().int().min(0).optional(),
      to: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).max(1_000_000).optional(),
    })
    .strict(),
  'history:delete': z.object({ id: Id }).strict(),
  'history:clear': z.object({ range: z.enum(['hour', 'day', 'week', 'all']) }).strict(),

  'bookmarks:list': Empty,
  'bookmarks:search': z.object({ text: z.string().max(256) }).strict(),
  'bookmarks:add': z.object({ url: Url, title: z.string().max(1024).optional(), folderId: Id.nullable().optional(), scope: z.enum(['all', 'workspace']).optional() }).strict(),
  'bookmarks:update': z.object({ id: Id, title: z.string().max(1024).optional(), url: Url.optional(), folderId: Id.nullable().optional(), scope: z.enum(['all', 'workspace']).optional() }).strict(),
  'bookmarks:remove': z.object({ id: Id }).strict(),
  'bookmarks:createFolder': z.object({ name: z.string().min(1).max(256), parentId: Id.nullable().optional() }).strict(),
  'bookmarks:renameFolder': z.object({ id: Id, name: z.string().min(1).max(256) }).strict(),
  'bookmarks:moveFolder': z.object({ id: Id, parentId: Id.nullable() }).strict(),
  'bookmarks:removeFolder': z.object({ id: Id }).strict(),
  'bookmarks:import': z.object({ format: z.enum(['json', 'html']) }).strict(),
  'bookmarks:export': z.object({ format: z.enum(['json', 'html']) }).strict(),

  'downloads:list': Empty,
  'downloads:pause': z.object({ id: Id }).strict(),
  'downloads:resume': z.object({ id: Id }).strict(),
  'downloads:cancel': z.object({ id: Id }).strict(),
  'downloads:remove': z.object({ id: Id }).strict(),
  'downloads:open': z.object({ id: Id }).strict(),
  'downloads:showInFolder': z.object({ id: Id }).strict(),
  'downloads:clearFinished': Empty,

  'newtab:get': Empty,
  'newtab:navigate': z.object({ input: z.string().max(MAX_URL_LENGTH) }).strict(),
  'newtab:addSite': z.object({ title: z.string().max(100), url: Url }).strict(),
  'newtab:updateSite': z.object({ id: Id, title: z.string().max(100), url: Url }).strict(),
  'newtab:removeSite': z.object({ id: Id }).strict(),
  'newtab:chooseBackground': Empty,
  'newtab:clearBackground': Empty,

  'panel:action': z.discriminatedUnion('type', [
    z.object({ type: z.literal('shield-set-site'), enabled: z.boolean() }).strict(),
    z.object({ type: z.literal('shield-open-settings') }).strict(),
    z.object({ type: z.literal('shield-allow-popups') }).strict(),
    z.object({ type: z.literal('permission-answer'), id: z.string().min(1).max(32), decision: z.enum(['allow', 'deny']), remember: z.boolean() }).strict(),
    z.object({ type: z.literal('login-save'), id: z.string().min(1).max(32), masterPassword: z.string().max(1024).optional() }).strict(),
    z.object({ type: z.literal('login-never'), id: z.string().min(1).max(32) }).strict(),
    z.object({ type: z.literal('login-dismiss'), id: z.string().min(1).max(32) }).strict(),
    z.object({ type: z.literal('ai-consent-answer'), id: z.string().min(1).max(64), answer: z.enum(['once', 'always', 'cancel']) }).strict(),
    z.object({ type: z.literal('translate-popup-close') }).strict(),
    z.object({ type: z.literal('translate-popup-copy') }).strict(),
    z.object({ type: z.literal('vpn-connect'), profileId: Id }).strict(),
    z.object({ type: z.literal('vpn-disconnect') }).strict(),
    z.object({ type: z.literal('vpn-cancel') }).strict(),
    z.object({ type: z.literal('vpn-reconnect') }).strict(),
    z.object({ type: z.literal('vpn-open-settings') }).strict(),
    z.object({ type: z.literal('close') }).strict(),
  ]),

  'shield:getSettings': Empty,
  'shield:setEnabled': z.object({ enabled: z.boolean() }).strict(),
  'shield:setListEnabled': z.object({ id: Id, enabled: z.boolean() }).strict(),
  'shield:addList': z.object({ url: z.string().min(1).max(2048), name: z.string().max(100).optional() }).strict(),
  'shield:removeList': z.object({ id: Id }).strict(),
  'shield:rollbackList': z.object({ id: Id }).strict(),
  'shield:updateNow': Empty,
  'shield:setCustomRules': z.object({ text: z.string().max(262_144) }).strict(),
  'shield:removeAllowlisted': z.object({ host: z.string().min(1).max(253) }).strict(),
  'privacy:get': Empty,
  'privacy:set': z.object({ sendGpc: z.boolean().optional(), askDownloadLocation: z.boolean().optional() }).strict(),
  'privacy:clearData': z
    .object({
      range: z.enum(['hour', 'day', 'week', 'month', 'all']),
      history: z.boolean(),
      cookies: z.boolean(),
      cache: z.boolean(),
      downloads: z.boolean(),
    })
    .strict(),
  'permissions:list': Empty,
  'permissions:revoke': z.object({ origin: z.string().min(1).max(300), permission: z.enum(PERMISSION_KINDS) }).strict(),
  'permissions:revokeOrigin': z.object({ origin: z.string().min(1).max(300) }).strict(),
  'permissions:clearAll': Empty,

  'workspaces:chromeGet': Empty,
  'workspaces:chromeSwitch': z.object({ id: Id }).strict(),
  'workspaces:chromeManage': Empty,
  'workspaces:openMenu': z.object({ x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) }).strict(),
  'vault:openMenu': z.object({ x: z.number().int().min(0).max(20_000), y: z.number().int().min(0).max(20_000) }).strict(),

  'workspaces:list': Empty,
  'workspaces:activate': z.object({ id: Id }).strict(),
  'workspaces:create': z
    .object({
      name: z.string().min(1).max(WORKSPACE_NAME_MAX * 2),
      icon: z.enum(WORKSPACE_ICONS),
      color: z.enum(WORKSPACE_COLORS),
      isolated: z.boolean().optional(),
      searchEngineId: Id.nullable().optional(),
    })
    .strict(),
  'workspaces:update': z
    .object({
      id: Id,
      name: z.string().min(1).max(WORKSPACE_NAME_MAX * 2).optional(),
      icon: z.enum(WORKSPACE_ICONS).optional(),
      color: z.enum(WORKSPACE_COLORS).optional(),
      searchEngineId: Id.nullable().optional(),
    })
    .strict(),
  'workspaces:setIsolated': z.object({ id: Id, isolated: z.boolean(), confirmed: z.boolean().optional() }).strict(),
  'workspaces:delete': z
    .object({ id: Id, confirmed: z.literal(true), mode: z.enum(['move', 'delete']), targetId: Id.optional() })
    .strict()
    .refine((v) => v.mode === 'delete' || !!v.targetId, { message: 'Choose where to move the data' }),

  'ai:toggleSidebar': Empty,
  'translate:barAction': z.object({ tabId: TabId, action: z.enum(['translate', 'toggle-original', 'dismiss', 'never-language', 'never-site', 'settings', 'retry']) }).strict(),

  'ai:state': Empty,
  'ai:conversations': Empty,
  'ai:open': z.object({ id: Id }).strict(),
  'ai:delete': z.object({ id: Id }).strict(),
  'ai:clear': z.object({ id: Id }).strict(),
  'ai:send': z
    .object({
      conversationId: Id.optional(),
      action: z.enum(AI_ACTIONS as unknown as [string, ...string[]]),
      text: z.string().max(20_000).optional(),
      includePage: z.boolean().optional(),
    })
    .strict(),
  'ai:cancel': z.object({ requestId: z.string().min(1).max(200) }).strict(),
  'ai:retry': z.object({ conversationId: Id }).strict(),
  'ai:setProvider': z.object({ kind: z.enum(AI_KINDS) }).strict(),
  'ai:setModel': z.object({ kind: z.enum(AI_KINDS), model: z.string().min(1).max(200) }).strict(),
  'ai:refreshModels': z.object({ kind: z.enum(AI_KINDS) }).strict(),
  'ai:openLink': z.object({ url: z.string().min(1).max(MAX_URL_LENGTH) }).strict(),
  'ai:openSettings': Empty,
  'ai:closeSidebar': Empty,
  'ai:pageInfo': Empty,
  'ai:copy': z.object({ text: z.string().min(1).max(200_000) }).strict(),

  'aiSettings:get': Empty,
  'aiSettings:setKey': z.object({ kind: z.enum(AI_KINDS), key: z.string().min(1).max(1024) }).strict(),
  'aiSettings:removeKey': z.object({ kind: z.enum(AI_KINDS) }).strict(),
  'aiSettings:test': z.object({ kind: z.enum(AI_KINDS) }).strict(),
  'aiSettings:setActive': z.object({ kind: z.enum(AI_KINDS).nullable() }).strict(),
  'aiSettings:setModel': z.object({ kind: z.enum(AI_KINDS), model: z.string().min(1).max(200) }).strict(),
  'aiSettings:revokeConsent': z.object({ origin: z.string().min(1).max(300), provider: z.string().min(1).max(64) }).strict(),
  'aiSettings:clearConsents': Empty,
  'vpn:get': Empty,
  'vpn:listServers': z.object({ refresh: z.boolean().optional() }).strict(),
  'vpn:createProfile': z.discriminatedUnion('source', [
    z.object({ source: z.literal('vpngate'), serverId: z.string().min(7).max(15), protocol: z.enum(['l2tp', 'sstp']) }).strict(),
    z
      .object({
        source: z.literal('custom'),
        label: z.string().min(1).max(60),
        server: z.string().min(1).max(253),
        protocol: z.enum(['l2tp', 'sstp', 'ikev2']),
        auth: z.enum(['mschapv2', 'chap', 'pap', 'eap']),
        username: z.string().min(1).max(128),
        password: Secret,
        psk: z.string().max(256).optional(),
      })
      .strict(),
  ]),
  'vpn:deleteProfile': z.object({ id: Id }).strict(),
  'vpn:removeOrphan': z.object({ name: z.string().min(1).max(64) }).strict(),
  'vpn:connect': z.object({ id: Id }).strict(),
  'vpn:disconnect': Empty,
  'session:recoveryGet': Empty,
  'session:recoveryAction': z.object({ action: z.enum(['restore', 'dismiss']) }).strict(),
  'vpn:cancel': Empty,
  'vpn:reconnect': Empty,
  'vpn:setSettings': z.object({ verifyIp: z.boolean().optional(), ipEchoUrl: z.string().max(300).optional(), autoReconnect: z.boolean().optional() }).strict(),

  'about:get': Empty,
  'about:openLicenses': Empty,
  'updates:check': Empty,
  'updates:download': Empty,
  'updates:install': Empty,
  'updates:setAutoCheck': z.object({ enabled: z.boolean() }).strict(),
  'tabsSettings:get': Empty,
  'tabsSettings:set': z.object({ discardEnabled: z.boolean().optional(), discardMinutes: z.number().int().min(1).max(1440).optional() }).strict(),

  'translateSettings:get': Empty,
  'translateSettings:set': z
    .object({
      provider: z.enum(['google', 'libretranslate', 'ai']).nullable().optional(),
      target: z.enum(TRANSLATE_LANGUAGES).optional(),
      autoDetect: z.boolean().optional(),
      neverLanguages: z.array(z.string().min(1).max(16)).max(100).optional(),
      neverSites: z.array(z.string().min(1).max(253)).max(1000).optional(),
      storeExcerpts: z.boolean().optional(),
    })
    .strict(),
  'translateSettings:setProvider': z
    .object({ id: z.enum(['google', 'libretranslate']), key: z.string().max(1024).optional(), endpoint: z.string().max(2048).optional(), clearKey: z.boolean().optional() })
    .strict(),
  'translateSettings:test': z.object({ id: z.enum(['google', 'libretranslate', 'ai']) }).strict(),
  'translateSettings:history': Empty,
  'translateSettings:clearHistory': Empty,

  'vault:status': Empty,
  'vault:setup': z.object({ masterPassword: Secret }).strict(),
  'vault:unlock': z.object({ masterPassword: Secret }).strict(),
  'vault:lock': Empty,
  'vault:recover': z.object({ recoveryKey: z.string().min(1).max(128), newMasterPassword: Secret }).strict(),
  'vault:changePassword': z.object({ oldPassword: Secret, newPassword: Secret }).strict(),
  'vault:newRecoveryKey': z.object({ masterPassword: Secret }).strict(),
  'vault:list': z.object({ query: z.string().max(256).optional() }).strict(),
  'vault:reveal': z.object({ id: Id }).strict(),
  'vault:save': z
    .object({
      id: Id.optional(),
      origin: z.string().min(1).max(2048),
      title: z.string().max(200),
      username: z.string().max(320),
      password: z.string().min(1).max(1024),
      notes: z.string().max(10_000),
    })
    .strict(),
  'vault:delete': z.object({ id: Id }).strict(),
  'vault:copy': z.object({ id: Id, field: z.enum(['password', 'username']) }).strict(),
  'vault:generate': z
    .object({
      length: z.number().int().min(8).max(128),
      lower: z.boolean(),
      upper: z.boolean(),
      digits: z.boolean(),
      symbols: z.boolean(),
      avoidAmbiguous: z.boolean(),
    })
    .strict(),
  'vault:touch': Empty,
  'vault:setSettings': z.object({ autoLockMinutes: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(15), z.literal(30), z.literal(60)]) }).strict(),
  'vault:removeNeverSave': z.object({ origin: z.string().min(1).max(300) }).strict(),
  'vault:importPick': z.object({ kind: z.enum(['csv', 'dvvault']), passphrase: Secret.optional() }).strict(),
  'vault:importCommit': z.object({ token: z.string().min(1).max(64) }).strict(),
  'vault:importCancel': z.object({ token: z.string().min(1).max(64) }).strict(),
  'vault:exportEncrypted': z.object({ masterPassword: Secret, passphrase: Secret }).strict(),
  'vault:exportCsv': z.object({ masterPassword: Secret }).strict(),
  'vault:wipe': z.object({ confirm: z.literal('DELETE') }).strict(),
} as const satisfies Record<InvokeChannel, z.ZodType>;

export type InvokeRequest<C extends InvokeChannel> = z.infer<(typeof invokeSchemas)[C]>;

export { THEMES, type Theme } from './theme';
import type { Theme } from './theme';

export interface BrowserSettings {
  theme: Theme;
  searchEngineId: string;
}

export interface IpcError {
  code: 'INVALID_ARGUMENT' | 'NOT_FOUND' | 'FORBIDDEN' | 'INTERNAL';
  message: string;
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };
