import { z } from 'zod';
import { PERMISSION_KINDS } from '../privacy/permissions';
import { MAX_URL_LENGTH } from '../address-bar/url-policy';
import type { InvokeChannel } from './channels';

const TabId = z.string().min(1).max(64);

const Id = z.string().min(1).max(64);
const Url = z.string().min(1).max(MAX_URL_LENGTH);
const Empty = z.object({}).strict();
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
  'app:openPage': z.object({ page: z.enum(['newtab', 'history', 'bookmarks', 'downloads', 'settings']) }).strict(),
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
  'bookmarks:add': z.object({ url: Url, title: z.string().max(1024).optional(), folderId: Id.nullable().optional() }).strict(),
  'bookmarks:update': z.object({ id: Id, title: z.string().max(1024).optional(), url: Url.optional(), folderId: Id.nullable().optional() }).strict(),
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
