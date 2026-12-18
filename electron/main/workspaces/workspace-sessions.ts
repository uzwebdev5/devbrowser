import type { WorkspaceDto } from '../../../shared/workspaces/types';

/** The slice of Electron's Session used to wipe a partition (structural so it can be faked in tests). */
export interface WipeableSession {
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  clearAuthCache(): Promise<void>;
  clearHostResolverCache(): Promise<void>;
  closeAllConnections(): Promise<void>;
}

export interface WorkspaceSessionDeps<S extends WipeableSession> {
  /** The shared browsing session (`persist:default`) used by every non-isolated workspace. */
  defaultSession: S;
  fromPartition(partition: string): S;
  /**
   * One-time setup of a NEW partition: baseline hardening, DevShield + GPC + permission handlers
   * (`attachSessionPrivacy`), internal-page protocol. Downloads attach through `session-created`.
   */
  prepare(session: S, partition: string): void;
}

const ISOLATED_PREFIX = 'persist:ws-';

/**
 * Maps a workspace to its Electron session. Non-isolated -> the default browsing session; isolated -> its own
 * persistent partition `persist:ws-<id>`, which shares no cookies, storage or cache with any other. Every new
 * partition is prepared exactly once so the same guards (shield, permissions, downloads, history) apply to it.
 */
export class WorkspaceSessions<S extends WipeableSession> {
  private readonly prepared = new Map<string, S>();

  constructor(private readonly d: WorkspaceSessionDeps<S>) {}

  sessionFor(ws: Pick<WorkspaceDto, 'isolated' | 'partition' | 'id'>): S {
    if (!ws.isolated) return this.d.defaultSession;
    if (ws.partition !== `${ISOLATED_PREFIX}${ws.id}`) throw new Error('Unexpected partition for an isolated workspace');
    let ses = this.prepared.get(ws.partition);
    if (!ses) {
      ses = this.d.fromPartition(ws.partition);
      this.d.prepare(ses, ws.partition);
      this.prepared.set(ws.partition, ses);
    }
    return ses;
  }

  /**
   * Erases everything an isolated workspace stored (cookies, local storage, IndexedDB, caches, auth, connections).
   * Uses the session APIs: deleting the partition folder while Chromium has it open fails on Windows. The empty
   * folder may remain on disk (documented).
   */
  async wipe(ws: Pick<WorkspaceDto, 'isolated' | 'partition' | 'id'>): Promise<void> {
    if (!ws.isolated) return; // never touch the shared session
    const ses = this.sessionFor(ws);
    await ses.closeAllConnections();
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.clearAuthCache();
    await ses.clearHostResolverCache();
  }

  get preparedPartitions(): string[] {
    return [...this.prepared.keys()];
  }
}
