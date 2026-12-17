import type { FindResult, TabDto, TabsSnapshot, UiCommand, WindowState } from '../browser/types';
import type { BrowserSettings } from './contract';

/** Payload type for each main -> chrome UI event channel. */
export interface EventPayloads {
  'tabs:state': TabsSnapshot;
  'find:result': FindResult;
  'ui:command': UiCommand;
  'window:state': WindowState;
  'settings:changed': BrowserSettings;
}

/** The only API the chrome UI gets: `window.devbrowser` (exposed by the preload via contextBridge). */
export interface DevBrowserApi {
  tabs: {
    list(): Promise<TabsSnapshot>;
    create(opts?: { url?: string; activate?: boolean }): Promise<TabDto>;
    close(tabId: string): Promise<void>;
    activate(tabId: string): Promise<void>;
    duplicate(tabId: string): Promise<TabDto>;
    pin(tabId: string, pinned: boolean): Promise<void>;
    move(tabId: string, toIndex: number): Promise<void>;
    reopenClosed(): Promise<TabDto | null>;
  };
  nav: {
    navigate(tabId: string, input: string): Promise<void>;
    back(tabId: string): Promise<void>;
    forward(tabId: string): Promise<void>;
    reload(tabId: string): Promise<void>;
    stop(tabId: string): Promise<void>;
  };
  zoom: {
    zoomIn(tabId: string): Promise<void>;
    zoomOut(tabId: string): Promise<void>;
    reset(tabId: string): Promise<void>;
  };
  find: {
    start(opts: { tabId: string; text: string; forward?: boolean; findNext?: boolean; matchCase?: boolean }): Promise<void>;
    stop(tabId: string): Promise<void>;
  };
  layout: {
    setInsets(top: number): Promise<void>;
  };
  window: {
    toggleFullscreen(): Promise<void>;
  };
  menu: {
    openApp(x: number, y: number): Promise<void>;
    openTab(tabId: string, x: number, y: number): Promise<void>;
  };
  settings: {
    get(): Promise<BrowserSettings>;
  };
  on<E extends keyof EventPayloads>(event: E, callback: (payload: EventPayloads[E]) => void): () => void;
}
