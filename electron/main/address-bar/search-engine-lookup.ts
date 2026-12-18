import type { SearchEngineRepository } from '../../../database/repositories';
import type { SearchEngine } from '../../../shared/address-bar/search-engines';

/** Search engines from the database in the shape the address-bar logic uses (`{searchTerms}` -> `%s`). */
export class SearchEngineLookup {
  constructor(private readonly repo: SearchEngineRepository) {}

  list(): SearchEngine[] {
    return this.repo.list().map((e) => ({ id: e.id, name: e.name, searchUrl: e.searchUrl.replace('{searchTerms}', '%s') }));
  }

  /** Engine of the active workspace (null = use the global default). Set by the workspace controller. */
  private override: string | null = null;

  setOverride(id: string | null): void {
    this.override = id;
  }

  current(): SearchEngine {
    const e = (this.override ? this.repo.get(this.override) : undefined) ?? this.repo.getDefault();
    return { id: e.id, name: e.name, searchUrl: e.searchUrl.replace('{searchTerms}', '%s') };
  }
}
