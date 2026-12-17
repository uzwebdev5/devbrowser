import type { HistoryAggregate } from '../data/types';
import { resolveInput } from './resolve-input';
import type { SearchEngine } from './search-engines';
import type { Suggestion } from './suggestions';

/** Minimal bookmark shape needed for ranking. */
export interface BookmarkLike {
  url: string;
  title: string;
}

export interface RankInput {
  query: string;
  history: readonly HistoryAggregate[];
  bookmarks: readonly BookmarkLike[];
  now: number;
  /** Max history/bookmark rows (the leading "Enter does this" row is extra). */
  limit?: number;
}

const DAY = 86_400_000;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Text a query token is matched against: title, host and the URL without scheme. */
function haystack(title: string, url: string): string {
  return `${title} ${url.replace(/^https?:\/\//i, '')}`.toLowerCase();
}

function matchScore(tokens: readonly string[], title: string, url: string): number {
  const hay = haystack(title, url);
  if (!tokens.every((t) => hay.includes(t))) return -1;
  const host = hostOf(url);
  const lowTitle = title.toLowerCase();
  const path = url.replace(/^https?:\/\/[^/]*/i, '').toLowerCase();
  let score = 0;
  for (const t of tokens) {
    if (host.startsWith(t)) score += 300;
    else if (host.split('.').some((label) => label.startsWith(t))) score += 220;
    else if (host.includes(t)) score += 140;
    else if (path.includes(t)) score += 50;
    if (lowTitle.startsWith(t)) score += 120;
    else if (new RegExp(`(^|[^\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(lowTitle)) score += 90;
    else if (lowTitle.includes(t)) score += 40;
  }
  return score;
}

/** Frecency: log of visits, typed visits count extra, exponential recency decay (half-life 14 days). */
export function frecency(h: Pick<HistoryAggregate, 'visitCount' | 'typedCount' | 'lastVisitedAt'>, now: number): number {
  const ageDays = Math.max(0, (now - h.lastVisitedAt) / DAY);
  return Math.log2(1 + h.visitCount) * 25 + h.typedCount * 30 + 100 * Math.pow(0.5, ageDays / 14);
}

/**
 * Ranks history and bookmark matches for the address bar. Every whitespace-separated token must match
 * (title or URL). Score = match quality + frecency + a bonus for bookmarks. One row per URL; a bookmarked
 * history entry shows as a bookmark. Pure and deterministic given `now`.
 */
export function rankSuggestions(input: RankInput): Suggestion[] {
  const tokens = input.query.toLowerCase().split(/\s+/).filter(Boolean);
  const limit = input.limit ?? 6;
  if (tokens.length === 0 || limit <= 0) return [];

  interface Cand {
    s: Suggestion;
    score: number;
    last: number;
  }
  const byUrl = new Map<string, Cand>();
  const key = (u: string): string => u.replace(/\/$/, '');

  for (const h of input.history) {
    const title = h.title ?? '';
    const m = matchScore(tokens, title, h.url);
    if (m < 0) continue;
    byUrl.set(key(h.url), {
      s: { source: 'history', title: title || h.url, url: h.url },
      score: m + frecency(h, input.now),
      last: h.lastVisitedAt,
    });
  }
  for (const b of input.bookmarks) {
    const m = matchScore(tokens, b.title, b.url);
    if (m < 0) continue;
    const k = key(b.url);
    const existing = byUrl.get(k);
    const base = existing ? existing.score : m + 40;
    byUrl.set(k, {
      s: { source: 'bookmark', title: b.title || existing?.s.title || b.url, url: b.url },
      score: base + 80,
      last: existing?.last ?? 0,
    });
  }
  return [...byUrl.values()]
    .sort((a, b) => b.score - a.score || b.last - a.last || a.s.url.localeCompare(b.s.url))
    .slice(0, limit)
    .map((c) => c.s);
}

/**
 * Full address-bar list: first row is what Enter does for the typed text (open URL, or search with the
 * chosen engine, D6), followed by ranked bookmark/history matches. Matches equal to the first row are dropped.
 */
export function buildAddressBarSuggestions(input: RankInput & { engine: SearchEngine }): Suggestion[] {
  const text = input.query.trim();
  if (!text) return [];
  const resolved = resolveInput(text, input.engine);
  if (resolved.kind === 'invalid') return rankSuggestions(input);
  const first: Suggestion =
    resolved.kind === 'search'
      ? { source: 'search', title: `Search ${input.engine.name} for "${text}"`, url: resolved.url }
      : { source: 'url', title: text, url: resolved.url };
  return [first, ...rankSuggestions(input).filter((s) => s.url !== first.url)];
}
