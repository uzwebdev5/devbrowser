import { randomBytes } from 'node:crypto';
import { isIncognitoPartition } from '../../../shared/data/partition';

/**
 * Incognito windows use a UNIQUE in-memory partition per window: a name WITHOUT the `persist:` prefix, so
 * Electron keeps cookies, storage and cache in memory only and never writes them to the profile directory.
 */
export function newIncognitoPartition(): string {
  return `devbrowser-incognito-${randomBytes(8).toString('hex')}`;
}

/** What may be written to disk for a window, derived from its partition. The single source for every guard. */
export interface PersistencePolicy {
  history: boolean;
  sessionRestore: boolean;
  downloadRecords: boolean;
  blockedStats: boolean;
  permissionDecisions: boolean;
  cleanShutdownFlag: boolean;
}

export function persistencePolicy(partition: string): PersistencePolicy {
  const persistent = !isIncognitoPartition(partition);
  return {
    history: persistent,
    sessionRestore: persistent,
    downloadRecords: persistent,
    blockedStats: persistent,
    permissionDecisions: persistent,
    cleanShutdownFlag: persistent,
  };
}

/** The slice of Electron's Session that cleanup needs (lets tests run without Electron). */
export interface ClearableSession {
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  clearAuthCache?(): Promise<void>;
  clearHostResolverCache?(): Promise<void>;
  closeAllConnections?(): Promise<void>;
}

/**
 * Wipes everything an incognito window left in its session. Order matters: connections are closed first, then
 * storage and cache are cleared, and only then does the caller drop its reference to the partition. Each step is
 * attempted even if an earlier one failed; the first error is returned so it can be logged.
 */
export async function clearIncognitoSession(ses: ClearableSession): Promise<Error | null> {
  let first: Error | null = null;
  const run = async (fn?: () => Promise<void>): Promise<void> => {
    if (!fn) return;
    try {
      await fn();
    } catch (err) {
      first ??= err instanceof Error ? err : new Error('cleanup failed');
    }
  };
  await run(() => ses.closeAllConnections?.() ?? Promise.resolve());
  await run(() => ses.clearStorageData());
  await run(() => ses.clearCache());
  await run(() => ses.clearAuthCache?.() ?? Promise.resolve());
  await run(() => ses.clearHostResolverCache?.() ?? Promise.resolve());
  return first;
}
