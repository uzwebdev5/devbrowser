export interface SearchEngine {
  id: string;
  name: string;
  /** Must contain exactly one `%s` placeholder and be an https URL. */
  searchUrl: string;
}

/** D6: DuckDuckGo is the default; Brave, Google, Bing are selectable. */
export const SEARCH_ENGINES: readonly SearchEngine[] = [
  { id: 'duckduckgo', name: 'DuckDuckGo', searchUrl: 'https://duckduckgo.com/?q=%s' },
  { id: 'brave', name: 'Brave Search', searchUrl: 'https://search.brave.com/search?q=%s' },
  { id: 'google', name: 'Google', searchUrl: 'https://www.google.com/search?q=%s' },
  { id: 'bing', name: 'Bing', searchUrl: 'https://www.bing.com/search?q=%s' },
];

export const DEFAULT_SEARCH_ENGINE_ID = 'duckduckgo';

export function getSearchEngine(id: string, engines: readonly SearchEngine[] = SEARCH_ENGINES): SearchEngine {
  const found = engines.find((e) => e.id === id) ?? engines.find((e) => e.id === DEFAULT_SEARCH_ENGINE_ID) ?? engines[0];
  if (!found) throw new Error('No search engines configured');
  return found;
}

export function buildSearchUrl(engine: SearchEngine, query: string): string {
  return engine.searchUrl.replace('%s', encodeURIComponent(query));
}
