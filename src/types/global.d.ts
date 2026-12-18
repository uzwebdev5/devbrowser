/// <reference types="vite/client" />
import type { DevBrowserApi, OverlayApi, PageApi, PanelApi, SidebarApi } from '../../shared/ipc/api';

declare global {
  interface Window {
    /** Exposed by electron/preload/index.ts via contextBridge (chrome UI only). */
    devbrowser: DevBrowserApi;
    /** Exposed by electron/preload/overlay.ts (suggestion popup only). */
    devbrowserOverlay: OverlayApi;
    /** Exposed by electron/preload/panel.ts (shield popup / permission prompt only). */
    devbrowserPanel: PanelApi;
    /** Exposed by electron/preload/pages.ts, only on devbrowser://history|bookmarks|downloads|newtab|settings. */
    devbrowserPage: PageApi;
    /** Exposed by electron/preload/sidebar.ts (DevAI sidebar only). */
    devbrowserAi: SidebarApi;
  }
}

export {};
