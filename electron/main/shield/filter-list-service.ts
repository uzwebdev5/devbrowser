import { createHash } from 'node:crypto';
import { ENGINE_VERSION } from '@ghostery/adblocker';
import type { FilterListRecord, FilterListRepository, ShieldRepository } from '../../../database/repositories';
import { AppError } from '../../../database/errors';
import { validateListUrl } from '../../../shared/privacy/list-url';
import { PRIVACY_LIMITS, type FilterListDto } from '../../../shared/privacy/types';
import { compileRules, deserializeEngine, serializeEngine, type ShieldMatcher } from './engine';
import type { FilterCache } from './filter-cache';
import { listVersionOf, validateCustomRules, validateListBytes } from './list-validation';

export interface ListResponse {
  status: number;
  /** Final URL after redirects, when the implementation knows it. */
  url?: string;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
}
export type ListFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<ListResponse>;

export type UpdateOutcome = 'updated' | 'not-modified' | 'unchanged' | 'failed' | 'skipped';
export interface UpdateResult {
  id: string;
  outcome: UpdateOutcome;
  error?: string;
}

export interface FilterListDeps {
  repo: FilterListRepository;
  shield: ShieldRepository;
  cache: FilterCache;
  matcher: ShieldMatcher;
  fetch: ListFetch;
  now?: () => number;
  log?: (msg: string) => void;
  /** Max time for one download (default 60 s). */
  timeoutMs?: number;
  /** A list is re-checked after this long (default 24 h). */
  checkIntervalMs?: number;
}

const DAY = 86_400_000;
const BACKOFF_BASE_MS = 15 * 60_000;
const BACKOFF_MAX_MS = DAY;

/** Reads at most `max` bytes; throws when the body is larger (the stream is cancelled). */
export async function readLimited(res: ListResponse, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) throw new Error(`The list is larger than ${Math.round(max / (1024 * 1024))} MB`);
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`The list is larger than ${Math.round(max / (1024 * 1024))} MB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Owns the filter lists: loading cached engines at startup, downloading updates (conditional GET with
 * ETag / Last-Modified, size and time limits, validation, error-tolerant parsing), keeping the previous version
 * for rollback, and feeding the ShieldMatcher. A failed update never touches the active engine.
 */
export class FilterListService {
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private readonly running = new Set<string>();
  private readonly failures = new Map<string, { count: number; nextAt: number }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: FilterListDeps) {
    this.now = d.now ?? Date.now;
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }

  // ---------- startup ----------
  /** Loads every enabled list from the cache and compiles the custom rules. Never throws. */
  async init(): Promise<void> {
    for (const rec of this.d.repo.list()) {
      if (rec.enabled) await this.loadIntoMatcher(rec);
    }
    this.compileCustomRules(this.d.shield.getGlobal().customRules);
    this.changed();
  }

  private async loadIntoMatcher(rec: FilterListRecord): Promise<void> {
    if (!rec.sha256) return;
    try {
      const bin = await this.d.cache.readEngine(rec.id, ENGINE_VERSION, rec.sha256);
      let engine = bin ? deserializeEngine(bin) : null;
      let rules = rec.ruleCount;
      if (!engine) {
        // No usable serialized engine (first run after an engine upgrade, deleted or corrupt cache): rebuild from text.
        const text = await this.d.cache.readList(rec.id);
        if (text === null) {
          this.d.repo.update(rec.id, { status: 'error', lastError: 'The cached list is missing; update it again' });
          return;
        }
        const compiled = compileRules(text);
        engine = compiled.engine;
        rules = compiled.ruleCount;
        await this.d.cache.saveEngine(rec.id, ENGINE_VERSION, rec.sha256, serializeEngine(engine)).catch(() => undefined);
      }
      this.d.matcher.setList(rec.id, rec.category, engine, rules);
    } catch (err) {
      this.d.log?.(`could not load list ${rec.id}: ${err instanceof Error ? err.message : 'error'}`);
      this.d.repo.update(rec.id, { status: 'error', lastError: 'The cached list could not be loaded' });
    }
  }

  // ---------- updates ----------
  /** Manual "update now": ignores the check interval and the backoff. */
  async updateAll(): Promise<UpdateResult[]> {
    const out: UpdateResult[] = [];
    for (const rec of this.d.repo.list()) {
      if (rec.enabled && rec.sourceUrl) out.push(await this.updateList(rec.id, { force: true }));
    }
    return out;
  }

  /** Periodic check: only lists that are due and whose backoff has elapsed. */
  async checkDue(): Promise<UpdateResult[]> {
    const interval = this.d.checkIntervalMs ?? DAY;
    const out: UpdateResult[] = [];
    for (const rec of this.d.repo.list()) {
      if (!rec.enabled || !rec.sourceUrl) continue;
      // After a failure the exponential backoff decides; otherwise the normal check interval does.
      const back = this.failures.get(rec.id);
      const due = back ? this.now() >= back.nextAt : rec.lastCheckedAt === null || this.now() - rec.lastCheckedAt >= interval;
      if (due) out.push(await this.updateList(rec.id, { force: false }));
    }
    return out;
  }

  start(): void {
    if (this.timer) return;
    const tick = (): void => {
      void this.checkDue().catch(() => undefined);
    };
    setTimeout(tick, 15_000).unref();
    this.timer = setInterval(tick, 30 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async updateList(id: string, _opts: { force: boolean } = { force: true }): Promise<UpdateResult> {
    const rec = this.d.repo.get(id);
    if (!rec || !rec.sourceUrl) return { id, outcome: 'skipped', error: 'List has no source URL' };
    if (this.running.has(id)) return { id, outcome: 'skipped' };
    this.running.add(id);
    this.changed();
    try {
      return await this.doUpdate(rec);
    } finally {
      this.running.delete(id);
      this.changed();
    }
  }

  private fail(rec: FilterListRecord, message: string): UpdateResult {
    const prev = this.failures.get(rec.id)?.count ?? 0;
    const count = prev + 1;
    this.failures.set(rec.id, { count, nextAt: this.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (count - 1)) });
    // The old engine (if any) stays active; only the status line changes.
    this.d.repo.update(rec.id, { status: rec.sha256 ? 'ok' : 'error', lastError: message.slice(0, 300), lastCheckedAt: this.now() });
    this.d.log?.(`list ${rec.id}: update failed: ${message}`);
    return { id: rec.id, outcome: 'failed', error: message };
  }

  private async doUpdate(rec: FilterListRecord): Promise<UpdateResult> {
    const url = rec.sourceUrl as string;
    const checked = validateListUrl(url);
    if (!checked.ok) return this.fail(rec, checked.reason);

    const headers: Record<string, string> = { Accept: 'text/plain, */*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br' };
    // Conditional GET only when that version is really loaded (a 304 must never leave us without rules).
    if (rec.sha256 && this.d.matcher.listIds().includes(rec.id)) {
      if (rec.etag) headers['If-None-Match'] = rec.etag;
      else if (rec.lastModified) headers['If-Modified-Since'] = rec.lastModified;
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.d.timeoutMs ?? 60_000);
    let bytes: Uint8Array;
    let res: ListResponse;
    try {
      res = await this.d.fetch(url, { headers, signal: ac.signal });
      if (res.url && !res.url.startsWith('https://')) throw new Error('The server redirected to a non-HTTPS address');
      if (res.status === 304) {
        this.failures.delete(rec.id);
        this.d.repo.update(rec.id, { lastCheckedAt: this.now(), lastError: null, status: rec.sha256 ? 'ok' : rec.status });
        return { id: rec.id, outcome: 'not-modified' };
      }
      if (res.status !== 200) throw new Error(`The server answered HTTP ${res.status}`);
      bytes = await readLimited(res, PRIVACY_LIMITS.maxListBytes);
    } catch (err) {
      return this.fail(rec, ac.signal.aborted ? 'The download timed out' : err instanceof Error ? err.message : 'Download failed');
    } finally {
      clearTimeout(timer);
    }

    const valid = validateListBytes(bytes, res.headers.get('content-type'));
    if (!valid.ok) return this.fail(rec, valid.reason);

    const hash = sha256(bytes);
    if (hash === rec.sha256 && this.d.matcher.listIds().includes(rec.id)) {
      this.failures.delete(rec.id);
      this.d.repo.update(rec.id, {
        etag: res.headers.get('etag'),
        lastModified: res.headers.get('last-modified'),
        lastCheckedAt: this.now(),
        lastError: null,
        status: 'ok',
      });
      return { id: rec.id, outcome: 'unchanged' };
    }

    const compiled = compileRules(valid.text);
    const total = compiled.ruleCount + compiled.invalidCount;
    if (compiled.ruleCount === 0) return this.fail(rec, 'The list contains no usable rules');
    if (total >= 20 && compiled.invalidCount / total > 0.5) return this.fail(rec, 'Most rules in this list are invalid');

    try {
      await this.d.cache.saveList(rec.id, valid.text);
      await this.d.cache.saveEngine(rec.id, ENGINE_VERSION, hash, serializeEngine(compiled.engine));
    } catch (err) {
      return this.fail(rec, `Could not store the list: ${err instanceof Error ? err.message : 'disk error'}`);
    }
    // Atomic swap: the new engine replaces the old one in a single assignment.
    this.d.matcher.setList(rec.id, rec.category, compiled.engine, compiled.ruleCount);
    this.failures.delete(rec.id);
    this.d.repo.update(rec.id, {
      version: listVersionOf(valid.text) ?? hash.slice(0, 12),
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
      sha256: hash,
      ruleCount: compiled.ruleCount,
      invalidRuleCount: compiled.invalidCount,
      cachePath: rec.id,
      status: 'ok',
      lastError: null,
      lastCheckedAt: this.now(),
      lastUpdatedAt: this.now(),
    });
    return { id: rec.id, outcome: 'updated' };
  }

  /** Switches back to the previous accepted version of a list. */
  async rollback(id: string): Promise<void> {
    const rec = this.d.repo.get(id);
    if (!rec) throw new AppError('NOT_FOUND', 'List not found');
    const text = await this.d.cache.restorePrevious(id);
    if (text === null) throw new AppError('INVALID', 'There is no previous version of this list');
    const compiled = compileRules(text);
    if (compiled.ruleCount === 0) throw new AppError('INVALID', 'The previous version is not usable');
    const hash = sha256(text);
    await this.d.cache.saveEngine(id, ENGINE_VERSION, hash, serializeEngine(compiled.engine));
    this.d.matcher.setList(id, rec.category, compiled.engine, compiled.ruleCount);
    this.d.repo.update(id, {
      version: listVersionOf(text) ?? hash.slice(0, 12),
      sha256: hash,
      etag: null,
      lastModified: null,
      ruleCount: compiled.ruleCount,
      invalidRuleCount: compiled.invalidCount,
      status: 'ok',
      lastError: null,
    });
    this.changed();
  }

  // ---------- management ----------
  setEnabled(id: string, enabled: boolean): void {
    const rec = this.d.repo.get(id);
    if (!rec) throw new AppError('NOT_FOUND', 'List not found');
    this.d.repo.update(id, { enabled });
    if (!enabled) this.d.matcher.removeList(id);
    else if (rec.sha256) void this.loadIntoMatcher({ ...rec, enabled }).then(() => this.changed());
    else void this.updateList(id, { force: true });
    this.changed();
  }

  /** Adds a custom list by URL (https only) and starts its first download. */
  async addCustom(rawUrl: string, name?: string): Promise<{ list: FilterListDto; update: UpdateResult }> {
    const checked = validateListUrl(rawUrl);
    if (!checked.ok) throw new AppError('INVALID', checked.reason);
    if (this.d.repo.list().filter((l) => l.kind === 'custom').length >= PRIVACY_LIMITS.maxCustomLists) {
      throw new AppError('INVALID', `At most ${PRIVACY_LIMITS.maxCustomLists} custom lists are allowed`);
    }
    const host = new URL(checked.url).hostname;
    const label = (name ?? '').trim().slice(0, 100) || host;
    let rec: FilterListRecord;
    try {
      rec = this.d.repo.addCustom({ name: label, sourceUrl: checked.url });
    } catch (err) {
      if (err instanceof AppError && err.code === 'CONFLICT') throw new AppError('INVALID', 'This list was already added');
      throw err;
    }
    const update = await this.updateList(rec.id, { force: true });
    const stored = this.d.repo.get(rec.id) ?? rec;
    return { list: this.toDto(stored), update };
  }

  async removeCustom(id: string): Promise<void> {
    this.d.repo.deleteCustom(id);
    this.d.matcher.removeList(id);
    await this.d.cache.remove(id).catch(() => undefined);
    this.failures.delete(id);
    this.changed();
  }

  /** Compiles and activates the user's rules; invalid lines are reported (first 20), never fatal. */
  setCustomRules(text: string): { saved: boolean; rules: number; invalid: { line: number; text: string; reason: string }[] } {
    const v = validateCustomRules(text);
    if (!v.ok) throw new AppError('INVALID', v.reason);
    this.d.shield.setCustomRules(v.text);
    const r = this.compileCustomRules(v.text);
    this.changed();
    return { saved: true, rules: r.rules, invalid: r.invalid.slice(0, 20) };
  }

  private compileCustomRules(text: string): { rules: number; invalid: { line: number; text: string; reason: string }[] } {
    if (text.trim() === '') {
      this.d.matcher.setCustom(null);
      return { rules: 0, invalid: [] };
    }
    try {
      const c = compileRules(text);
      this.d.matcher.setCustom(c.ruleCount > 0 ? c.engine : null, c.ruleCount);
      return { rules: c.ruleCount, invalid: c.invalidRules };
    } catch (err) {
      this.d.log?.(`custom rules ignored: ${err instanceof Error ? err.message : 'error'}`);
      this.d.matcher.setCustom(null);
      return { rules: 0, invalid: [] };
    }
  }

  // ---------- views ----------
  isUpdating(): boolean {
    return this.running.size > 0;
  }

  toDto(rec: FilterListRecord): FilterListDto {
    return {
      id: rec.id,
      name: rec.name,
      kind: rec.kind,
      category: rec.category,
      sourceUrl: rec.sourceUrl,
      enabled: rec.enabled,
      status: !rec.enabled ? 'disabled' : this.running.has(rec.id) ? 'updating' : rec.status,
      version: rec.version,
      ruleCount: rec.ruleCount,
      invalidRuleCount: rec.invalidRuleCount,
      lastError: rec.lastError,
      lastCheckedAt: rec.lastCheckedAt,
      lastUpdatedAt: rec.lastUpdatedAt,
    };
  }

  dtos(): FilterListDto[] {
    return this.d.repo.list().map((r) => this.toDto(r));
  }
}
