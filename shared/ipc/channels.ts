/**
 * Channel names only (no zod) so the sandboxed preload can import this file
 * without bundling the schema library. The allowlist is the single source of
 * truth for both the preload and the main-process registry.
 */
export const INVOKE_CHANNELS = [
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
] as const;

export const EVENT_CHANNELS = ['tabs:state', 'find:result', 'ui:command', 'window:state', 'settings:changed'] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export type EventChannel = (typeof EVENT_CHANNELS)[number];

export const invokeChannelSet: ReadonlySet<string> = new Set(INVOKE_CHANNELS);
export const eventChannelSet: ReadonlySet<string> = new Set(EVENT_CHANNELS);
