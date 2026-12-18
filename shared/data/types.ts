/** Domain types for persisted browser data. Shared by main, preload and internal pages; no runtime dependencies. */

/** Id of the seeded workspace (the initial default). Later phases look the real default/active one up. */
export const DEFAULT_WORKSPACE_ID = 'ws-personal';
export const MAIN_WINDOW_ID = 'main';

export interface BookmarkFolder {
  id: string;
  parentId: string | null;
  name: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface Bookmark {
  id: string;
  folderId: string | null;
  /** null = shown in every workspace; otherwise only in this workspace. */
  workspaceId: string | null;
  url: string;
  title: string;
  faviconUrl: string | null;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export const HISTORY_TRANSITIONS = ['typed', 'link', 'reload', 'bookmark', 'redirect', 'search'] as const;
export type HistoryTransition = (typeof HISTORY_TRANSITIONS)[number];

export interface HistoryEntry {
  id: string;
  url: string;
  host: string;
  title: string | null;
  visitedAt: number;
  transition: HistoryTransition;
}

/** One row per distinct URL, aggregated over all its visits (address-bar suggestions, recent sites). */
export interface HistoryAggregate {
  url: string;
  host: string;
  title: string | null;
  visitCount: number;
  typedCount: number;
  lastVisitedAt: number;
}

export const DOWNLOAD_STATES = ['in_progress', 'paused', 'completed', 'cancelled', 'interrupted', 'failed'] as const;
export type DownloadState = (typeof DOWNLOAD_STATES)[number];

export interface DownloadRecord {
  id: string;
  url: string;
  referrer: string | null;
  filename: string;
  savePath: string;
  mimeType: string | null;
  totalBytes: number | null;
  receivedBytes: number;
  state: DownloadState;
  canResume: boolean;
  error: string | null;
  etag: string | null;
  lastModified: string | null;
  startedAt: number;
  completedAt: number | null;
}

export interface SavedTab {
  url: string;
  title: string | null;
  faviconUrl: string | null;
  pinned: boolean;
  position: number;
  isActive: boolean;
  /** Chromium zoom factor, 1 = 100%. Stored in `tabs.zoom_level` as a factor. */
  zoom: number;
}
