import type { BookmarkService } from '../bookmarks/bookmark-service';
import type { HistoryService } from '../history/history-service';
import { buildAddressBarSuggestions } from '../../../shared/address-bar/autocomplete';
import type { SearchEngine } from '../../../shared/address-bar/search-engines';
import type { Suggestion } from '../../../shared/address-bar/suggestions';

/**
 * Address-bar suggestions: typed-text row (open / search with the chosen engine) + ranked history and
 * bookmark matches. Local data only: no network request is made for suggestions (D6 keeps remote search
 * suggestions off).
 */
export class SuggestService {
  constructor(
    private readonly history: HistoryService,
    private readonly bookmarks: BookmarkService,
    private readonly getEngine: () => SearchEngine,
    private readonly now: () => number = Date.now,
  ) {}

  suggest(text: string, limit = 7): Suggestion[] {
    const query = text.trim();
    if (!query || query.length > 512) return [];
    return buildAddressBarSuggestions({
      query,
      history: this.history.aggregates(firstToken(query), 200),
      bookmarks: this.bookmarks.search(firstToken(query), 100),
      engine: this.getEngine(),
      now: this.now(),
      limit,
    });
  }
}

/** SQL narrows by the longest token; ranking then requires all tokens to match. */
function firstToken(query: string): string {
  return query.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? query;
}
