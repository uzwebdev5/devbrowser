import { createHash } from 'node:crypto';
import type { AiRepository } from '../../../database/repositories/ai-repository';
import { LANGUAGE_NAMES, TRANSLATE_LANGUAGES, type TranslateLanguage, type TranslateProviderId, type TranslateProviderStatusDto, type TranslateSettingsDto, type TranslationHistoryDto } from '../../../shared/ai/types';
import { baseLang } from '../../../shared/translate/detect';
import { validateEndpointUrl } from '../../../shared/translate/url';
import type { AiService } from '../ai/ai-service';
import { AiError } from '../ai/errors';
import { normalizeApiKey, type SecretBox } from '../ai/key-store';
import type { FetchLike } from '../ai/provider';
import type { SettingsService } from '../settings/settings-service';
import { AiTranslate } from './ai-translate';
import { GoogleTranslate } from './google';
import { LibreTranslate } from './libretranslate';
import type { TranslationProvider } from './provider';

/** Test-only base URLs (gated in index.ts exactly like DEVBROWSER_TEST_LISTS); production never passes this. */
export interface TranslateTestEndpoints {
  google?: string;
  libretranslate?: string;
}

export interface TranslateServiceDeps {
  repo: AiRepository;
  settings: SettingsService;
  box: SecretBox;
  ai: AiService;
  fetch?: FetchLike;
  testEndpoints?: TranslateTestEndpoints;
  now?: () => number;
}

const SUPPORT_TTL_MS = 60 * 60_000;
const PROVIDER_NAMES: Record<TranslateProviderId, string> = { google: 'Google Cloud Translation', libretranslate: 'LibreTranslate', ai: 'AI translation (DevAI provider)' };

export class TranslateService {
  private readonly support = new Map<string, { set: Set<string>; at: number }>();
  private readonly now: () => number;

  constructor(private readonly d: TranslateServiceDeps) {
    this.now = d.now ?? Date.now;
  }

  // ---------------------------------------------------------------- settings
  private configured(id: TranslateProviderId): boolean {
    if (id === 'ai') return this.d.ai.activeProvider() !== null;
    if (id === 'google') return !!this.d.repo.getTranslationProvider('google')?.apiKeyEnc;
    return !!this.d.testEndpoints?.libretranslate || !!this.d.repo.getTranslationProvider('libretranslate')?.endpointUrl;
  }

  hasProvider(): boolean {
    const id = this.d.settings.get('translate.provider');
    return !!id && this.configured(id);
  }

  settingsDto(): TranslateSettingsDto {
    const providers: TranslateProviderStatusDto[] = (['google', 'libretranslate', 'ai'] as const).map((id) => {
      const cached = this.support.get(id);
      const row = id === 'ai' ? undefined : this.d.repo.getTranslationProvider(id);
      return {
        id,
        name: PROVIDER_NAMES[id],
        configured: this.configured(id),
        endpoint: id === 'libretranslate' ? (row?.endpointUrl ?? null) : null,
        hasKey: !!row?.apiKeyEnc,
        support: cached ? Object.fromEntries(TRANSLATE_LANGUAGES.map((l) => [l, cached.set.has(l)])) : null,
        supportError: null,
      };
    });
    const s = this.d.settings;
    return {
      provider: s.get('translate.provider'),
      target: s.get('translate.target'),
      autoDetect: s.get('translate.auto_detect'),
      neverLanguages: s.get('translate.never_languages'),
      neverSites: s.get('translate.never_sites'),
      storeExcerpts: s.get('translate.store_excerpts'),
      providers,
      keyStoreAvailable: this.d.box.available(),
    };
  }

  setSettings(patch: { provider?: TranslateProviderId | null; target?: TranslateLanguage; autoDetect?: boolean; neverLanguages?: string[]; neverSites?: string[]; storeExcerpts?: boolean }): void {
    const s = this.d.settings;
    if (patch.provider !== undefined) s.set('translate.provider', patch.provider);
    if (patch.target !== undefined) s.set('translate.target', patch.target);
    if (patch.autoDetect !== undefined) s.set('translate.auto_detect', patch.autoDetect);
    if (patch.neverLanguages !== undefined) s.set('translate.never_languages', [...new Set(patch.neverLanguages.map(baseLang).filter(Boolean))]);
    if (patch.neverSites !== undefined) s.set('translate.never_sites', [...new Set(patch.neverSites.map((h) => h.trim().toLowerCase()).filter(Boolean))]);
    if (patch.storeExcerpts !== undefined) s.set('translate.store_excerpts', patch.storeExcerpts);
  }

  async setProviderConfig(c: { id: 'google' | 'libretranslate'; apiKey?: string; endpoint?: string; clearKey?: boolean }): Promise<void> {
    const prev = this.d.repo.getTranslationProvider(c.id);
    let enc = prev?.apiKeyEnc ?? null;
    let endpoint = prev?.endpointUrl ?? null;
    if (c.clearKey) enc = null;
    if (c.apiKey !== undefined && c.apiKey.trim() !== '') {
      const key = normalizeApiKey(c.apiKey);
      if (!key) throw new AiError('bad_request', 'The key looks wrong (8-512 characters, no spaces).', false);
      enc = await this.d.box.seal(key);
    }
    if (c.id === 'libretranslate' && c.endpoint !== undefined) {
      if (c.endpoint.trim() === '') endpoint = null;
      else {
        const v = validateEndpointUrl(c.endpoint);
        if (!v.ok) throw new AiError('bad_request', v.reason, false);
        endpoint = v.url;
      }
    }
    this.d.repo.putTranslationProvider({ kind: c.id, apiKeyEnc: enc, endpointUrl: endpoint });
    this.support.delete(c.id);
    if (!this.d.settings.get('translate.provider') && this.configured(c.id)) this.d.settings.set('translate.provider', c.id);
  }

  // ---------------------------------------------------------------- providers
  async provider(id?: TranslateProviderId): Promise<TranslationProvider> {
    const which = id ?? this.d.settings.get('translate.provider');
    if (!which) throw new AiError('bad_request', 'No translation provider is configured. Choose one in AI and translation settings.', false);
    const f = this.d.fetch;
    if (which === 'ai') {
      const info = this.d.ai.activeInfo();
      if (!info) throw new AiError('bad_request', 'AI translation needs a configured AI provider (API key) first.', false);
      return new AiTranslate(`AI translation (${info.name})`, info.kind, (system, user, signal) => this.d.ai.completeText(system, user, signal));
    }
    if (which === 'google') {
      const row = this.d.repo.getTranslationProvider('google');
      if (!row?.apiKeyEnc) throw new AiError('bad_request', 'Google Cloud Translation needs an API key in settings.', false);
      return new GoogleTranslate({ apiKey: await this.d.box.open(row.apiKeyEnc), ...(this.d.testEndpoints?.google ? { baseURL: this.d.testEndpoints.google } : {}), ...(f ? { fetch: f } : {}) });
    }
    const row = this.d.repo.getTranslationProvider('libretranslate');
    const test = this.d.testEndpoints?.libretranslate;
    if (!row?.endpointUrl && !test) throw new AiError('bad_request', 'LibreTranslate needs a server address in settings.', false);
    const apiKey = row?.apiKeyEnc ? await this.d.box.open(row.apiKeyEnc) : null;
    return new LibreTranslate({ endpoint: test ?? (row?.endpointUrl as string), apiKey, skipUrlCheck: !!test, ...(f ? { fetch: f } : {}) });
  }

  /** Throws "not supported by this provider" (never fakes) when the provider's own language list lacks `target`. */
  async ensureSupports(p: TranslationProvider, target: string, signal?: AbortSignal): Promise<void> {
    let entry = this.support.get(p.id);
    if (!entry || this.now() - entry.at > SUPPORT_TTL_MS) {
      entry = { set: await p.supportedLanguages(signal), at: this.now() };
      this.support.set(p.id, entry);
    }
    if (!entry.set.has(baseLang(target))) {
      throw new AiError('bad_request', `${LANGUAGE_NAMES[target] ?? target} is not supported by this provider (${p.name}). Choose another provider or language.`, false);
    }
  }

  /** "Test": fetch the provider's language list and report per target language (Uzbek included) honestly. */
  async testProvider(id: TranslateProviderId): Promise<{ ok: boolean; error: string | null; settings: TranslateSettingsDto }> {
    try {
      const p = await this.provider(id);
      this.support.delete(id);
      const set = await p.supportedLanguages();
      this.support.set(id, { set, at: this.now() });
      return { ok: true, error: null, settings: this.settingsDto() };
    } catch (err) {
      return { ok: false, error: err instanceof AiError ? err.message : 'The test failed.', settings: this.settingsDto() };
    }
  }

  // ---------------------------------------------------------------- history
  recordHistory(h: { kind: 'page' | 'selection'; sourceLang: string | null; target: string; provider: string; sources: string[]; results?: string[]; pageUrl: string | null; workspaceId: string | null }): void {
    const joined = h.sources.join('\n');
    const store = this.d.settings.get('translate.store_excerpts');
    this.d.repo.addTranslationHistory({
      workspaceId: h.workspaceId,
      kind: h.kind,
      sourceLang: h.sourceLang,
      targetLang: h.target,
      providerKind: h.provider,
      sourceHash: createHash('sha256').update(joined).digest('hex'),
      sourceChars: joined.length,
      sourceExcerpt: store ? joined.slice(0, 400) : null,
      translatedExcerpt: store && h.results ? h.results.join('\n').slice(0, 400) : null,
      pageUrl: h.pageUrl,
    });
  }

  history(limit = 200): TranslationHistoryDto[] {
    return this.d.repo.listTranslationHistory(limit).map((r) => ({
      id: r.id,
      kind: r.kind,
      sourceLang: r.sourceLang,
      targetLang: r.targetLang,
      provider: r.providerKind,
      pageUrl: r.pageUrl,
      chars: r.sourceChars,
      excerpt: r.sourceExcerpt !== null ? { source: r.sourceExcerpt, translated: r.translatedExcerpt ?? '' } : null,
      createdAt: r.createdAt,
    }));
  }

  clearHistory(): void {
    this.d.repo.clearTranslationHistory();
  }
}
