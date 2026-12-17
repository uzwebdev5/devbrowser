/// <reference types="vite/client" />
import type { DevBrowserApi } from '../../shared/ipc/api';

declare global {
  interface Window {
    /** Exposed by electron/preload/index.ts via contextBridge. */
    devbrowser: DevBrowserApi;
  }
}

export {};
