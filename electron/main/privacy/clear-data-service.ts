import type { ClearDataRequest, ClearDataResult } from '../../../shared/privacy/types';

export interface ClearBrowsingSession {
  clearStorageData(options: { storages: string[] }): Promise<void>;
  clearCache(): Promise<void>;
}

export interface ClearDataDeps {
  history: { clear(range: 'hour' | 'day' | 'week' | 'month' | 'all'): number };
  downloads: { clearHistorySince(from: number | null): number };
  /** The persistent browsing session (cookies and site data live here). */
  session: ClearBrowsingSession;
  now?: () => number;
}

const RANGE_MS = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 } as const;

/** Storage types removed together with "cookies and site data". */
export const SITE_DATA_STORAGES = ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'filesystem', 'websql'];

/**
 * "Clear browsing data". History and the downloads LIST honour the time range. Electron cannot delete cookies or
 * the HTTP cache by time, so those two always cover all time (the settings page says so). Downloaded files are
 * never deleted.
 */
export class ClearDataService {
  constructor(private readonly d: ClearDataDeps) {}

  async clear(req: ClearDataRequest): Promise<ClearDataResult> {
    const out: ClearDataResult = { history: 0, downloads: 0, cookiesAndStorage: false, cache: false };
    if (req.history) out.history = this.d.history.clear(req.range);
    if (req.downloads) {
      const now = (this.d.now ?? Date.now)();
      out.downloads = this.d.downloads.clearHistorySince(req.range === 'all' ? null : now - RANGE_MS[req.range]);
    }
    if (req.cookies) {
      await this.d.session.clearStorageData({ storages: SITE_DATA_STORAGES });
      out.cookiesAndStorage = true;
    }
    if (req.cache) {
      await this.d.session.clearCache();
      out.cache = true;
    }
    return out;
  }
}
