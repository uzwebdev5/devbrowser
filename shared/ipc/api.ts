import type { Suggestion } from '../address-bar/suggestions';
import type { FindResult, TabDto, TabsSnapshot, UiCommand, WindowState } from '../browser/types';
import type { Bookmark, BookmarkFolder, HistoryEntry } from '../data/types';
import type { DownloadDto, DownloadsSummary } from '../downloads/types';
import type { NewTabData } from '../newtab/types';
import type { ClearDataRequest, ClearDataResult, FilterListDto, PanelAction, PanelState, PermissionEntryDto, PrivacySettingsDto, ShieldSettingsDto } from '../privacy/types';
import type { PermissionKind } from '../privacy/permissions';
import type { SpeedDialEntry } from '../schemas/settings';
import type { BrowserSettings } from './contract';

/** Payload type for each main -> chrome UI event channel. */
export interface EventPayloads {
  'tabs:state': TabsSnapshot;
  'find:result': FindResult;
  'ui:command': UiCommand;
  'window:state': WindowState;
  'settings:changed': BrowserSettings;
  'downloads:summary': DownloadsSummary;
}

export interface SuggestState {
  items: Suggestion[];
  /** -1 = none selected (Enter submits the typed text). */
  selected: number;
}

export interface OverlayEventPayloads {
  'suggest:state': SuggestState;
}

export interface PanelEventPayloads {
  'panel:state': PanelState | null;
}

export interface PageEventPayloads {
  'downloads:updated': DownloadDto[];
  /** Another part of the browser changed data this page shows: reload it. */
  'data:changed': 'history' | 'bookmarks' | 'newtab' | 'shield' | 'permissions';
}

export interface ImportExportResult {
  /** False if the user cancelled the file dialog. */
  done: boolean;
  bookmarks?: number;
  folders?: number;
  duplicates?: number;
  skipped?: number;
  path?: string;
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
  app: {
    openPage(page: 'newtab' | 'history' | 'bookmarks' | 'downloads' | 'settings'): Promise<void>;
  };
  bookmarks: {
    toggleCurrent(tabId: string): Promise<{ bookmarked: boolean }>;
  };
  suggest: {
    query(text: string, anchor: { x: number; y: number; width: number }): Promise<void>;
    /** Moves the highlighted row; `fill` is the text the address bar should show (null = keep). */
    move(delta: 1 | -1): Promise<{ fill: string | null }>;
    /** If a row is highlighted, main navigates to it and returns true; otherwise false (submit typed text). */
    accept(): Promise<{ handled: boolean }>;
    close(): Promise<void>;
  };
  downloads: {
    summary(): Promise<DownloadsSummary>;
  };
  shield: {
    /** Opens/closes the DevShield popup below the toolbar button (anchor = button's bottom-right corner). */
    togglePopup(x: number, y: number): Promise<void>;
  };
  on<E extends keyof EventPayloads>(event: E, callback: (payload: EventPayloads[E]) => void): () => void;
}

/** `window.devbrowserOverlay`: the suggestion popup view. */
export interface OverlayApi {
  choose(index: number): Promise<void>;
  onState(callback: (state: SuggestState) => void): () => void;
}

/** `window.devbrowserPanel`: the shield popup / permission prompt view. */
export interface PanelApi {
  action(action: PanelAction): Promise<void>;
  onState(callback: (state: PanelState | null) => void): () => void;
}

export interface BookmarksData {
  folders: BookmarkFolder[];
  bookmarks: Bookmark[];
}

/** `window.devbrowserPage`: exposed only to devbrowser://history|bookmarks|downloads|newtab; main re-checks the host per channel. */
export interface PageApi {
  history: {
    search(q: { text?: string; from?: number; to?: number; limit?: number; offset?: number }): Promise<{ entries: HistoryEntry[]; hasMore: boolean }>;
    delete(id: string): Promise<void>;
    clear(range: 'hour' | 'day' | 'week' | 'all'): Promise<void>;
  };
  bookmarks: {
    list(): Promise<BookmarksData>;
    search(text: string): Promise<Bookmark[]>;
    add(b: { url: string; title?: string; folderId?: string | null }): Promise<Bookmark>;
    update(b: { id: string; title?: string; url?: string; folderId?: string | null }): Promise<Bookmark>;
    remove(id: string): Promise<void>;
    createFolder(name: string, parentId?: string | null): Promise<BookmarkFolder>;
    renameFolder(id: string, name: string): Promise<BookmarkFolder>;
    moveFolder(id: string, parentId: string | null): Promise<BookmarkFolder>;
    removeFolder(id: string): Promise<void>;
    import(format: 'json' | 'html'): Promise<ImportExportResult>;
    export(format: 'json' | 'html'): Promise<ImportExportResult>;
  };
  downloads: {
    list(): Promise<DownloadDto[]>;
    pause(id: string): Promise<void>;
    resume(id: string): Promise<void>;
    cancel(id: string): Promise<void>;
    remove(id: string): Promise<void>;
    open(id: string): Promise<void>;
    showInFolder(id: string): Promise<void>;
    clearFinished(): Promise<void>;
  };
  newtab: {
    get(): Promise<NewTabData>;
    navigate(input: string): Promise<void>;
    addSite(title: string, url: string): Promise<SpeedDialEntry[]>;
    updateSite(id: string, title: string, url: string): Promise<SpeedDialEntry[]>;
    removeSite(id: string): Promise<SpeedDialEntry[]>;
    chooseBackground(): Promise<{ changed: boolean }>;
    clearBackground(): Promise<void>;
  };
  shield: {
    getSettings(): Promise<ShieldSettingsDto>;
    setEnabled(enabled: boolean): Promise<void>;
    setListEnabled(id: string, enabled: boolean): Promise<void>;
    addList(url: string, name?: string): Promise<{ list: FilterListDto; error: string | null }>;
    removeList(id: string): Promise<void>;
    rollbackList(id: string): Promise<void>;
    /** Downloads every enabled list now; resolves when done with one line per list. */
    updateNow(): Promise<{ id: string; outcome: string; error?: string }[]>;
    setCustomRules(text: string): Promise<{ rules: number; invalid: { line: number; text: string; reason: string }[] }>;
    removeAllowlisted(host: string): Promise<void>;
  };
  privacy: {
    get(): Promise<PrivacySettingsDto>;
    set(patch: Partial<PrivacySettingsDto>): Promise<PrivacySettingsDto>;
    clearData(req: ClearDataRequest): Promise<ClearDataResult>;
  };
  permissions: {
    list(): Promise<PermissionEntryDto[]>;
    revoke(origin: string, permission: PermissionKind): Promise<void>;
    revokeOrigin(origin: string): Promise<void>;
    clearAll(): Promise<void>;
  };
  on<E extends keyof PageEventPayloads>(event: E, callback: (payload: PageEventPayloads[E]) => void): () => void;
}
