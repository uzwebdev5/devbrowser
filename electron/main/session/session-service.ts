import type { SessionRepository, WorkspaceRepository } from '../../../database/repositories';
import type { TabDto } from '../../../shared/browser/types';
import { isAllowedUserNavigation } from '../../../shared/address-bar/url-policy';
import { isIncognitoPartition } from '../../../shared/data/partition';
import { DEFAULT_WORKSPACE_ID, MAIN_WINDOW_ID, type SavedTab } from '../../../shared/data/types';

export const MAX_RESTORED_TABS = 100;

export interface RestorePlan {
  tabs: SavedTab[];
  activeIndex: number;
}

/**
 * Validates a stored snapshot before any tab is created from it: only URLs a user could have navigated to are
 * restored, at most MAX_RESTORED_TABS, pinned tabs first, exactly one active tab.
 */
export function planRestore(saved: readonly SavedTab[]): RestorePlan {
  const valid = saved.filter((t) => isAllowedUserNavigation(t.url)).slice(0, MAX_RESTORED_TABS);
  const ordered = [...valid.filter((t) => t.pinned), ...valid.filter((t) => !t.pinned)];
  let activeIndex = ordered.findIndex((t) => t.isActive);
  if (activeIndex < 0) activeIndex = Math.max(0, ordered.length - 1);
  return { tabs: ordered, activeIndex };
}

export function toSavedTabs(tabs: readonly TabDto[], activeId: string | null): SavedTab[] {
  return tabs.map((t, i) => ({
    url: t.url,
    title: t.title || null,
    faviconUrl: t.faviconUrl,
    pinned: t.pinned,
    position: i,
    isActive: t.id === activeId,
    zoom: t.zoom,
  }));
}

/** Persists / restores the tab snapshot of the main window. Writes are single transactions (repository). */
export class SessionService {
  constructor(
    private readonly repo: SessionRepository,
    private readonly partition: string,
    /** Active workspace id: the crash-recovery snapshot is stored under it. */
    private readonly workspaceId: () => string = () => DEFAULT_WORKSPACE_ID,
    /** Optional per-workspace saved tab sets (workspace_tabs), kept in step with every snapshot. */
    private readonly workspaces?: Pick<WorkspaceRepository, 'loadTabs' | 'replaceTabs'>,
  ) {}

  /** Never writes for an incognito (non-persistent) partition. Returns whether a snapshot was written. */
  save(tabs: readonly TabDto[], activeId: string | null): boolean {
    if (isIncognitoPartition(this.partition)) return false;
    const ws = this.workspaceId();
    const saved = toSavedTabs(tabs, activeId);
    this.repo.replaceOpenTabs(MAIN_WINDOW_ID, ws, saved);
    this.workspaces?.replaceTabs(ws, saved);
    return true;
  }

  /** Saves the tab set of a workspace that is being left (not the debounced snapshot path). */
  saveWorkspace(workspaceId: string, tabs: readonly TabDto[], activeId: string | null): void {
    if (isIncognitoPartition(this.partition)) return;
    this.workspaces?.replaceTabs(workspaceId, toSavedTabs(tabs, activeId));
  }

  /** Startup: the saved set of the active workspace, else the crash-recovery snapshot of that workspace. */
  load(): RestorePlan {
    const ws = this.workspaceId();
    const own = this.workspaces?.loadTabs(ws) ?? [];
    if (own.length > 0) return planRestore(own);
    return planRestore(this.repo.loadOpenTabs(MAIN_WINDOW_ID, ws));
  }

  /** Restore plan for another workspace (switching). */
  loadWorkspace(workspaceId: string): RestorePlan {
    return planRestore(this.workspaces?.loadTabs(workspaceId) ?? []);
  }
}

/** Debounced writer: the latest snapshot is written 2 s after the last change, and on flush (before quit). */
export class SessionWriter {
  private timer: NodeJS.Timeout | null = null;
  private pending: { tabs: TabDto[]; activeId: string | null } | null = null;
  private closed = false;

  constructor(
    private readonly service: SessionService,
    private readonly delayMs = 2000,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  schedule(tabs: TabDto[], activeId: string | null): void {
    if (this.closed) return;
    this.pending = { tabs, activeId };
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.delayMs);
  }

  /** Writes this snapshot immediately (window closing: fresher than anything scheduled). */
  saveNow(tabs: TabDto[], activeId: string | null): void {
    this.pending = { tabs, activeId };
    this.flush();
  }

  /** Final write: saves this snapshot, then ignores every later schedule (teardown must not overwrite it). */
  closeWith(tabs: TabDto[], activeId: string | null): void {
    this.saveNow(tabs, activeId);
    this.closed = true;
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    try {
      this.service.save(p.tabs, p.activeId);
    } catch (err) {
      this.log(`session snapshot failed: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }
}
