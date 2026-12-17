import type { ShieldRepository } from '../../../database/repositories';
import type { ShieldSettingsView } from './shield-manager';

/**
 * In-memory view of the shield switches. `isAllowlisted` / `globalEnabled` run for every request, so they must
 * never query SQLite; writes go to the database first and then update the cached copy.
 */
export class ShieldSettingsStore implements ShieldSettingsView {
  private enabled: boolean;
  private allow: Set<string>;

  constructor(private readonly repo: ShieldRepository) {
    this.enabled = repo.getGlobal().enabled;
    this.allow = new Set(repo.listAllowlist());
  }

  globalEnabled(): boolean {
    return this.enabled;
  }

  setGlobalEnabled(enabled: boolean): void {
    this.repo.setGlobalEnabled(enabled);
    this.enabled = enabled;
  }

  isAllowlisted(host: string): boolean {
    return this.allow.has(host.toLowerCase());
  }

  setSiteEnabled(host: string, enabled: boolean): void {
    const h = host.toLowerCase();
    this.repo.setSiteEnabled(h, enabled);
    if (enabled) this.allow.delete(h);
    else this.allow.add(h);
  }

  allowlist(): string[] {
    return [...this.allow].sort();
  }
}
