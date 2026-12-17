/**
 * Electron partitions that start with `persist:` are stored on disk; every other partition name is
 * in-memory only. DevBrowser's incognito sessions will use non-persistent partitions (Phase 2), so a
 * non-persistent partition is by definition incognito. History, session snapshots and download records are
 * never written for them (DATABASE.md section 1).
 */
export function isPersistentPartition(partition: string): boolean {
  return partition.startsWith('persist:') && partition.length > 'persist:'.length;
}

export function isIncognitoPartition(partition: string): boolean {
  return !isPersistentPartition(partition);
}
