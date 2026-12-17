/**
 * Extension point for address-bar autocomplete. Part B plugs history and
 * bookmark providers in here; Part A ships no providers.
 */
export type SuggestionSource = 'history' | 'bookmark' | 'search' | 'url';

export interface Suggestion {
  source: SuggestionSource;
  title: string;
  url: string;
}

export interface SuggestionProvider {
  readonly source: SuggestionSource;
  suggest(query: string, limit: number): Promise<Suggestion[]>;
}

export async function collectSuggestions(
  providers: readonly SuggestionProvider[],
  query: string,
  limit: number,
): Promise<Suggestion[]> {
  const q = query.trim();
  if (q.length === 0 || limit <= 0) return [];
  const results = await Promise.all(
    providers.map((p) => p.suggest(q, limit).catch((): Suggestion[] => [])),
  );
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const s of results.flat()) {
    if (seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}
