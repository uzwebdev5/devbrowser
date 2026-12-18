import type { Suggestion } from '../address-bar/suggestions';
import type { FindResult, RecoveryBarState, TabDto, TabsSnapshot, UiCommand, WindowState } from '../browser/types';
import type { Bookmark, BookmarkFolder, HistoryEntry } from '../data/types';
import type { DownloadDto, DownloadsSummary } from '../downloads/types';
import type { NewTabData } from '../newtab/types';
import type { ClearDataRequest, ClearDataResult, FilterListDto, PanelAction, PanelState, PermissionEntryDto, PrivacySettingsDto, ShieldSettingsDto } from '../privacy/types';
import type { PermissionKind } from '../privacy/permissions';
import type { SpeedDialEntry } from '../schemas/settings';
import type { BrowserSettings } from './contract';
import type { WorkspaceDto, WorkspaceOptions, WorkspacesState } from '../workspaces/types';
import type {
  AiAction,
  AiEvent,
  AiProviderKind,
  AiStateDto,
  ConversationDetailDto,
  ConversationDto,
  AiErrorDto,
  ModelInfoDto,
  SendResult,
  TranslateBarAction,
  TranslateBarState,
  TranslateProviderId,
  TranslateSettingsDto,
  TranslationHistoryDto,
  TranslateLanguage,
} from '../ai/types';
import type { VpnCreateProfileRequest, VpnOverviewDto, VpnPanelState, VpnProfileDto, VpnServerListDto, VpnSettingsDto, VpnStateDto } from '../vpn/types';
import type { AboutInfoDto, TabsSettingsDto, UpdateStateDto } from '../updates/types';
import type { GeneratorOptions, VaultEntryDetailDto, VaultEntrySummaryDto, VaultImportPreviewDto, VaultStatusDto } from '../vault/types';

/** Payload type for each main -> chrome UI event channel. */
export interface EventPayloads {
  'tabs:state': TabsSnapshot;
  'find:result': FindResult;
  'ui:command': UiCommand;
  'window:state': WindowState;
  'settings:changed': BrowserSettings;
  'downloads:summary': DownloadsSummary;
  'workspaces:state': WorkspacesState;
  'translate:bar': TranslateBarState;
  'ai:sidebarOpen': boolean;
  'vpn:state': VpnPanelState;
  'session:recovery': RecoveryBarState | null;
}

export interface SuggestState {
  items: Suggestion[];
  /** -1 = none selected (Enter submits the typed text). */
  selected: number;
}

export interface SidebarEventPayloads {
  'ai:event': AiEvent;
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
  'data:changed': 'history' | 'bookmarks' | 'newtab' | 'shield' | 'permissions' | 'workspaces' | 'vault' | 'vpn' | 'updates';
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
    openPage(page: 'newtab' | 'history' | 'bookmarks' | 'downloads' | 'settings' | 'vault'): Promise<void>;
  };
  workspaces: {
    get(): Promise<WorkspacesState>;
    switch(id: string): Promise<void>;
    /** Opens the workspace management page (devbrowser://settings/workspaces). */
    manage(): Promise<void>;
    /** Native menu with every workspace (anchor = bottom-left of the switcher button). */
    openMenu(x: number, y: number): Promise<void>;
  };
  ai: {
    /** Opens or closes the DevAI sidebar of this window. */
    toggleSidebar(): Promise<void>;
  };
  translate: {
    barAction(tabId: string, action: TranslateBarAction): Promise<void>;
  };
  vpn: {
    get(): Promise<VpnPanelState>;
    /** Toolbar VPN button: opens/closes the DevVPN panel (anchor = button's bottom-right corner). */
    togglePanel(x: number, y: number): Promise<void>;
  };
  session: {
    recoveryGet(): Promise<RecoveryBarState | null>;
    recoveryAction(action: 'restore' | 'dismiss'): Promise<void>;
  };
  vault: {
    /** Key button: native menu with the logins for the active page (anchor = button's bottom-right corner). */
    openMenu(x: number, y: number): Promise<void>;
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

export interface AiPageInfo {
  readable: boolean;
  host: string | null;
  selectionChars: number;
}

/** `window.devbrowserAi`: the DevAI sidebar view (our own UI; no web content ever loads there). */
export interface SidebarApi {
  state(): Promise<AiStateDto>;
  conversations(): Promise<ConversationDto[]>;
  open(id: string): Promise<ConversationDetailDto | null>;
  delete(id: string): Promise<void>;
  clear(id: string): Promise<void>;
  send(req: { conversationId?: string; action: AiAction; text?: string; includePage?: boolean }): Promise<SendResult>;
  cancel(requestId: string): Promise<void>;
  retry(conversationId: string): Promise<SendResult>;
  setProvider(kind: AiProviderKind): Promise<void>;
  setModel(kind: AiProviderKind, model: string): Promise<void>;
  refreshModels(kind: AiProviderKind): Promise<{ ok: boolean; error: AiErrorDto | null; models: ModelInfoDto[] }>;
  /** Opens an http(s) link from a response in a NEW tab through the normal navigation guard. */
  openLink(url: string): Promise<void>;
  openSettings(): Promise<void>;
  close(): Promise<void>;
  pageInfo(): Promise<AiPageInfo>;
  /** Copies text to the clipboard from main (the sidebar has no clipboard permission). */
  copy(text: string): Promise<void>;
  on<E extends keyof SidebarEventPayloads>(event: E, callback: (payload: SidebarEventPayloads[E]) => void): () => void;
}

export interface AiConsentEntry {
  origin: string;
  provider: string;
  createdAt: number;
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

export interface WorkspacesListDto extends WorkspacesState {
  options: WorkspaceOptions;
  engines: { id: string; name: string }[];
}

export type WorkspaceDeleteRequest = { id: string; mode: 'move'; targetId: string } | { id: string; mode: 'delete' };

/** Result of changing the isolation flag: when tabs would have to reload, the first call only asks. */
export interface IsolationResult {
  needsConfirmation: boolean;
  openTabs: number;
  workspace: WorkspaceDto;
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
    add(b: { url: string; title?: string; folderId?: string | null; scope?: 'all' | 'workspace' }): Promise<Bookmark>;
    update(b: { id: string; title?: string; url?: string; folderId?: string | null; scope?: 'all' | 'workspace' }): Promise<Bookmark>;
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
  workspaces: {
    list(): Promise<WorkspacesListDto>;
    activate(id: string): Promise<void>;
    create(w: { name: string; icon: string; color: string; isolated?: boolean; searchEngineId?: string | null }): Promise<WorkspaceDto>;
    update(w: { id: string; name?: string; icon?: string; color?: string; searchEngineId?: string | null }): Promise<WorkspaceDto>;
    setIsolated(id: string, isolated: boolean, confirmed?: boolean): Promise<IsolationResult>;
    delete(req: WorkspaceDeleteRequest): Promise<void>;
  };
  vault: {
    status(): Promise<VaultStatusDto>;
    setup(masterPassword: string): Promise<{ recoveryKey: string }>;
    unlock(masterPassword: string): Promise<void>;
    lock(): Promise<void>;
    recover(recoveryKey: string, newMasterPassword: string): Promise<void>;
    changePassword(oldPassword: string, newPassword: string): Promise<void>;
    newRecoveryKey(masterPassword: string): Promise<{ recoveryKey: string }>;
    list(query?: string): Promise<VaultEntrySummaryDto[]>;
    reveal(id: string): Promise<VaultEntryDetailDto>;
    save(e: { id?: string; origin: string; title: string; username: string; password: string; notes: string }): Promise<VaultEntrySummaryDto>;
    delete(id: string): Promise<void>;
    /** Copies a field to the clipboard from main (the page never receives it); the clipboard is cleared after 30 s if unchanged. */
    copy(id: string, field: 'password' | 'username'): Promise<void>;
    generate(o: GeneratorOptions): Promise<string>;
    touch(): Promise<void>;
    setSettings(s: { autoLockMinutes: 0 | 1 | 5 | 15 | 30 | 60 }): Promise<void>;
    removeNeverSave(origin: string): Promise<void>;
    importPick(kind: 'csv' | 'dvvault', passphrase?: string): Promise<VaultImportPreviewDto | null>;
    importCommit(token: string): Promise<{ added: number; duplicates: number }>;
    importCancel(token: string): Promise<void>;
    exportEncrypted(masterPassword: string, passphrase: string): Promise<{ done: boolean; path?: string }>;
    exportCsv(masterPassword: string): Promise<{ done: boolean; path?: string }>;
    wipe(): Promise<void>;
  };
  ai: {
    get(): Promise<{ state: AiStateDto; consents: AiConsentEntry[] }>;
    setKey(kind: AiProviderKind, key: string): Promise<AiStateDto>;
    removeKey(kind: AiProviderKind): Promise<AiStateDto>;
    test(kind: AiProviderKind): Promise<{ ok: boolean; error: AiErrorDto | null; models: ModelInfoDto[]; state: AiStateDto }>;
    setActive(kind: AiProviderKind | null): Promise<AiStateDto>;
    setModel(kind: AiProviderKind, model: string): Promise<AiStateDto>;
    revokeConsent(origin: string, provider: string): Promise<void>;
    clearConsents(): Promise<void>;
  };
  translate: {
    get(): Promise<TranslateSettingsDto>;
    set(patch: { provider?: TranslateProviderId | null; target?: TranslateLanguage; autoDetect?: boolean; neverLanguages?: string[]; neverSites?: string[]; storeExcerpts?: boolean }): Promise<TranslateSettingsDto>;
    setProvider(c: { id: 'google' | 'libretranslate'; key?: string; endpoint?: string; clearKey?: boolean }): Promise<TranslateSettingsDto>;
    test(id: TranslateProviderId): Promise<{ ok: boolean; error: string | null; settings: TranslateSettingsDto }>;
    history(): Promise<TranslationHistoryDto[]>;
    clearHistory(): Promise<void>;
  };
  vpn: {
    get(): Promise<VpnOverviewDto>;
    listServers(refresh?: boolean): Promise<VpnServerListDto>;
    createProfile(req: VpnCreateProfileRequest): Promise<VpnProfileDto>;
    deleteProfile(id: string): Promise<void>;
    removeOrphan(name: string): Promise<void>;
    connect(id: string): Promise<VpnStateDto>;
    disconnect(): Promise<VpnStateDto>;
    cancel(): Promise<void>;
    reconnect(): Promise<VpnStateDto>;
    setSettings(patch: { verifyIp?: boolean; ipEchoUrl?: string; autoReconnect?: boolean }): Promise<VpnSettingsDto>;
  };
  about: {
    get(): Promise<AboutInfoDto>;
    openLicenses(): Promise<void>;
  };
  updates: {
    check(): Promise<UpdateStateDto>;
    /** Only after the user agreed: downloads the offered update in the background. */
    download(): Promise<UpdateStateDto>;
    /** "Restart to update": quits and installs a downloaded update. */
    install(): Promise<{ installing: boolean }>;
    setAutoCheck(enabled: boolean): Promise<UpdateStateDto>;
  };
  tabsSettings: {
    get(): Promise<TabsSettingsDto>;
    set(patch: { discardEnabled?: boolean; discardMinutes?: number }): Promise<TabsSettingsDto>;
  };
  on<E extends keyof PageEventPayloads>(event: E, callback: (payload: PageEventPayloads[E]) => void): () => void;
}
