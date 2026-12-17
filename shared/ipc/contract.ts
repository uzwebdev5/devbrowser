import { z } from 'zod';
import { MAX_URL_LENGTH } from '../address-bar/url-policy';
import type { InvokeChannel } from './channels';

const TabId = z.string().min(1).max(64);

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
} as const satisfies Record<InvokeChannel, z.ZodType>;

export type InvokeRequest<C extends InvokeChannel> = z.infer<(typeof invokeSchemas)[C]>;

export const THEMES = ['dark', 'light', 'system'] as const;
export type Theme = (typeof THEMES)[number];

export interface BrowserSettings {
  theme: Theme;
  searchEngineId: string;
}

export interface IpcError {
  code: 'INVALID_ARGUMENT' | 'NOT_FOUND' | 'FORBIDDEN' | 'INTERNAL';
  message: string;
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError };
