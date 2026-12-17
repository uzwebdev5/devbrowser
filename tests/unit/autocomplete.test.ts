import { describe, expect, it } from 'vitest';
import { buildAddressBarSuggestions, frecency, rankSuggestions } from '../../shared/address-bar/autocomplete';
import { getSearchEngine } from '../../shared/address-bar/search-engines';
import type { HistoryAggregate } from '../../shared/data/types';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const h = (url: string, title: string | null, visits: number, daysAgo: number, typed = 0): HistoryAggregate => ({
  url,
  host: new URL(url).hostname,
  title,
  visitCount: visits,
  typedCount: typed,
  lastVisitedAt: NOW - daysAgo * DAY,
});

describe('rankSuggestions', () => {
  it('requires every token to match title or url', () => {
    const r = rankSuggestions({ query: 'rust book', history: [h('https://doc.rust-lang.org/book/', 'The Rust Book', 3, 1), h('https://rust-lang.org/', 'Rust', 9, 1)], bookmarks: [], now: NOW });
    expect(r.map((s) => s.url)).toEqual(['https://doc.rust-lang.org/book/']);
    expect(rankSuggestions({ query: '   ', history: [], bookmarks: [], now: NOW })).toEqual([]);
  });
  it('prefers host-prefix matches over path-only matches', () => {
    const r = rankSuggestions({ query: 'git', history: [h('https://example.com/git-intro', 'Intro', 5, 1), h('https://github.com/', 'GitHub', 5, 1)], bookmarks: [], now: NOW });
    expect(r[0]?.url).toBe('https://github.com/');
  });
  it('more visits, typed visits and recency raise the rank', () => {
    expect(frecency({ visitCount: 20, typedCount: 0, lastVisitedAt: NOW }, NOW)).toBeGreaterThan(frecency({ visitCount: 2, typedCount: 0, lastVisitedAt: NOW }, NOW));
    expect(frecency({ visitCount: 2, typedCount: 3, lastVisitedAt: NOW }, NOW)).toBeGreaterThan(frecency({ visitCount: 2, typedCount: 0, lastVisitedAt: NOW }, NOW));
    expect(frecency({ visitCount: 2, typedCount: 0, lastVisitedAt: NOW }, NOW)).toBeGreaterThan(frecency({ visitCount: 2, typedCount: 0, lastVisitedAt: NOW - 90 * DAY }, NOW));
    const r = rankSuggestions({ query: 'news', history: [h('https://old.news.test/', 'News', 3, 120), h('https://new.news.test/', 'News', 3, 0)], bookmarks: [], now: NOW });
    expect(r[0]?.url).toBe('https://new.news.test/');
  });
  it('bookmarks get a bonus and replace the duplicate history row', () => {
    const r = rankSuggestions({
      query: 'wiki',
      history: [h('https://wikipedia.org/', 'Wikipedia', 4, 1), h('https://wiki.example/', 'Wiki', 4, 1)],
      bookmarks: [{ url: 'https://wikipedia.org', title: 'Wikipedia (saved)' }],
      now: NOW,
    });
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ source: 'bookmark', title: 'Wikipedia (saved)' });
  });
  it('respects the limit and is deterministic', () => {
    const history = Array.from({ length: 20 }, (_, i) => h(`https://site${i}.test/`, 'Site', 1, 1));
    const a = rankSuggestions({ query: 'site', history, bookmarks: [], now: NOW, limit: 5 });
    expect(a).toHaveLength(5);
    expect(rankSuggestions({ query: 'site', history, bookmarks: [], now: NOW, limit: 5 })).toEqual(a);
  });
  it('does not treat regex metacharacters in the query as patterns', () => {
    expect(() => rankSuggestions({ query: '(a+', history: [h('https://a.test/', 'x', 1, 1)], bookmarks: [], now: NOW })).not.toThrow();
  });
});

describe('buildAddressBarSuggestions (search engine choice, D6)', () => {
  const base = { history: [h('https://duck.test/', 'Duck facts', 3, 1)], bookmarks: [], now: NOW };
  it('first row searches with the chosen engine for plain text', () => {
    const ddg = buildAddressBarSuggestions({ ...base, query: 'duck', engine: getSearchEngine('duckduckgo') });
    expect(ddg[0]).toMatchObject({ source: 'search', url: 'https://duckduckgo.com/?q=duck' });
    const brave = buildAddressBarSuggestions({ ...base, query: 'duck', engine: getSearchEngine('brave') });
    expect(brave[0]?.url).toBe('https://search.brave.com/search?q=duck');
    expect(ddg[1]).toMatchObject({ source: 'history', url: 'https://duck.test/' });
  });
  it('first row opens the URL when the text is an address, without duplicating it', () => {
    const r = buildAddressBarSuggestions({ ...base, query: 'duck.test', engine: getSearchEngine('google') });
    expect(r[0]).toMatchObject({ source: 'url', url: 'https://duck.test/' });
    expect(r.filter((s) => s.url === 'https://duck.test/')).toHaveLength(1);
  });
  it('returns nothing for empty text and no row for dangerous schemes', () => {
    expect(buildAddressBarSuggestions({ ...base, query: '  ', engine: getSearchEngine('bing') })).toEqual([]);
    expect(buildAddressBarSuggestions({ ...base, query: 'javascript:alert(1)', engine: getSearchEngine('bing') }).every((s) => s.source !== 'url' && s.source !== 'search')).toBe(true);
  });
});
