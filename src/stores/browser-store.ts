import { create } from 'zustand';
import type { FindResult, RecoveryBarState, TabDto } from '../../shared/browser/types';
import type { DownloadsSummary } from '../../shared/downloads/types';
import type { BrowserSettings } from '../../shared/ipc/contract';
import type { TranslateBarState } from '../../shared/ai/types';
import type { WorkspacesState } from '../../shared/workspaces/types';
import type { VpnPanelState } from '../../shared/vpn/types';

/**
 * Renderer-side cache of main-owned state (main is the source of truth).
 * Only ephemeral UI state (find bar, focus requests) lives here by itself.
 */
interface BrowserState {
  tabs: TabDto[];
  activeId: string | null;
  canReopenClosed: boolean;
  fullscreen: boolean;
  settings: BrowserSettings | null;
  downloads: DownloadsSummary;
  workspaces: WorkspacesState;
  translateBar: TranslateBarState;
  recovery: RecoveryBarState | null;
  sidebarOpen: boolean;
  vpn: VpnPanelState | null;
  findOpen: boolean;
  findResult: FindResult | null;
  /** Incremented to ask the address bar to take focus. */
  addressFocusToken: number;
  /** Incremented to ask the find bar input to take focus. */
  findFocusToken: number;
  lastError: string | null;

  setTabs(tabs: TabDto[], activeId: string | null, canReopenClosed: boolean): void;
  setFullscreen(v: boolean): void;
  setSettings(s: BrowserSettings): void;
  setDownloads(d: DownloadsSummary): void;
  setWorkspaces(w: WorkspacesState): void;
  setTranslateBar(b: TranslateBarState): void;
  setRecovery(r: RecoveryBarState | null): void;
  setSidebarOpen(v: boolean): void;
  setVpn(v: VpnPanelState): void;
  setFindResult(r: FindResult | null): void;
  openFind(): void;
  closeFind(): void;
  requestAddressFocus(): void;
  reportError(message: string | null): void;
}

export const useBrowserStore = create<BrowserState>((set) => ({
  tabs: [],
  activeId: null,
  canReopenClosed: false,
  fullscreen: false,
  settings: null,
  downloads: { active: 0, progress: null, completedUnseen: 0 },
  workspaces: { workspaces: [], activeId: '' },
  translateBar: { kind: 'none' },
  recovery: null,
  sidebarOpen: false,
  vpn: null,
  findOpen: false,
  findResult: null,
  addressFocusToken: 0,
  findFocusToken: 0,
  lastError: null,

  setTabs: (tabs, activeId, canReopenClosed) =>
    set((s) => ({
      tabs,
      activeId,
      canReopenClosed,
      // Switching tabs closes the find bar (its state belongs to one page).
      findOpen: s.activeId === activeId ? s.findOpen : false,
      findResult: s.activeId === activeId ? s.findResult : null,
    })),
  setFullscreen: (fullscreen) => set({ fullscreen }),
  setSettings: (settings) => set({ settings }),
  setDownloads: (downloads) => set({ downloads }),
  setWorkspaces: (workspaces) => set({ workspaces }),
  setTranslateBar: (translateBar) => set({ translateBar }),
  setRecovery: (recovery) => set({ recovery }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setVpn: (vpn) => set({ vpn }),
  setFindResult: (findResult) => set({ findResult }),
  openFind: () => set((s) => ({ findOpen: true, findFocusToken: s.findFocusToken + 1 })),
  closeFind: () => set({ findOpen: false, findResult: null }),
  requestAddressFocus: () => set((s) => ({ addressFocusToken: s.addressFocusToken + 1 })),
  reportError: (lastError) => set({ lastError }),
}));

export function selectActiveTab(s: Pick<BrowserState, 'tabs' | 'activeId'>): TabDto | undefined {
  return s.tabs.find((t) => t.id === s.activeId);
}
