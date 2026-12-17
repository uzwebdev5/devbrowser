/** Types shared by main, preload and renderer. No runtime dependencies. */

export type SecurityKind = 'secure' | 'insecure' | 'internal' | 'error';

export interface TabDto {
  id: string;
  url: string;
  title: string;
  faviconUrl: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  pinned: boolean;
  /** Zoom factor, 1 = 100%. */
  zoom: number;
  security: SecurityKind;
  /** The tab's http(s) URL is bookmarked (toolbar star). */
  bookmarked: boolean;
}

export interface TabsSnapshot {
  tabs: TabDto[];
  activeId: string | null;
  canReopenClosed: boolean;
}

export interface FindResult {
  tabId: string;
  activeMatchOrdinal: number;
  matches: number;
}

/** Commands the main process asks the chrome UI to perform (UI-owned actions). */
export type UiCommand = 'focus-address' | 'open-find';

export interface WindowState {
  fullscreen: boolean;
}
