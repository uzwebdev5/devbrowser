import { translateApply, translateCollect, translateShow } from '../../../shared/ai/page-scripts';
import type { ConsentAnswer, ConsentPromptState, TranslateBarAction, TranslateBarState, TranslateLanguage, TranslatePopupState } from '../../../shared/ai/types';
import { baseLang, detectLocalLanguage } from '../../../shared/translate/detect';
import { planBatches } from '../../../shared/translate/plan';
import { AiError, ERROR_TEXT, isAiError } from '../ai/errors';
import type { ConsentService } from '../ai/consent';
import { readPage, type PageHost } from '../ai/page-host';
import type { SettingsService } from '../settings/settings-service';
import type { TranslateService } from './translate-service';

export interface PageTranslatorDeps {
  host: PageHost;
  svc: TranslateService;
  settings: SettingsService;
  consent: ConsentService;
  incognito: boolean;
  workspaceId(): string | null;
  askConsent(p: Omit<ConsentPromptState, 'id'>): Promise<ConsentAnswer>;
  /** Bar state of one tab changed (main forwards the active tab's to the chrome UI). */
  onBar(tabId: string, state: TranslateBarState): void;
  /** Selection-translation popup (null = nothing to show). */
  onPopup(state: TranslatePopupState | null): void;
  openSettings(): void;
}

interface TabState {
  ac: AbortController | null;
  phase: 'idle' | 'working' | 'translated' | 'error';
  showingOriginal: boolean;
  sourceLang: string | null;
  dismissedUrl: string | null;
  url: string | null;
}

const MAX_NODES = 4000;
const MAX_CHARS = 120_000;

/** Page translation (text-node replacement in an isolated world, batched) and selection translation, per window. */
export class PageTranslator {
  private readonly tabs = new Map<string, TabState>();
  private popupAc: AbortController | null = null;

  constructor(private readonly d: PageTranslatorDeps) {}

  private st(tabId: string): TabState {
    let s = this.tabs.get(tabId);
    if (!s) {
      s = { ac: null, phase: 'idle', showingOriginal: false, sourceLang: null, dismissedUrl: null, url: null };
      this.tabs.set(tabId, s);
    }
    return s;
  }

  private target(): TranslateLanguage {
    return this.d.settings.get('translate.target');
  }

  state(tabId: string): TranslateBarState | null {
    const s = this.tabs.get(tabId);
    if (!s) return null;
    if (s.phase === 'translated') return { kind: 'translated', tabId, sourceLang: s.sourceLang, target: this.target(), showingOriginal: s.showingOriginal };
    return null;
  }

  /** A new document committed (or the tab closed): the old translation state is meaningless. */
  reset(tabId: string, forget = false): void {
    const s = this.tabs.get(tabId);
    if (s) {
      s.ac?.abort();
      if (forget) this.tabs.delete(tabId);
      else this.tabs.set(tabId, { ac: null, phase: 'idle', showingOriginal: false, sourceLang: null, dismissedUrl: s.dismissedUrl, url: null });
    }
    this.d.onBar(tabId, { kind: 'none' });
  }

  /** After a page load: offer translation when the page language differs from the target (all local, nothing is sent). */
  async maybeOffer(tabId: string): Promise<void> {
    const s = this.st(tabId);
    if (s.phase !== 'idle' || !this.d.settings.get('translate.auto_detect')) return;
    const info = this.d.host.info(tabId);
    if (!info || s.dismissedUrl === info.url) return;
    if (this.d.settings.get('translate.never_sites').includes(info.host)) return;
    const page = await readPage(this.d.host, tabId, 3000);
    if (!page || this.st(tabId).phase !== 'idle') return;
    const attr = baseLang(page.lang);
    const guess = detectLocalLanguage(page.text);
    const lang = attr && attr !== 'und' ? attr : (guess?.lang ?? '');
    if (!lang || lang === this.target() || this.d.settings.get('translate.never_languages').includes(lang)) return;
    if (!attr && !guess?.confident) return;
    s.sourceLang = lang;
    s.url = info.url;
    this.d.onBar(tabId, { kind: 'offer', tabId, sourceLang: lang, target: this.target(), providerReady: this.d.svc.hasProvider() });
  }

  async action(tabId: string, action: TranslateBarAction): Promise<void> {
    const s = this.st(tabId);
    const info = this.d.host.info(tabId);
    switch (action) {
      case 'translate':
      case 'retry':
        return this.translatePage(tabId);
      case 'toggle-original': {
        if (s.phase !== 'translated') return;
        s.showingOriginal = !s.showingOriginal;
        await this.d.host.run(tabId, translateShow, { mode: s.showingOriginal ? 'original' : 'translated' }).catch(() => undefined);
        this.d.onBar(tabId, { kind: 'translated', tabId, sourceLang: s.sourceLang, target: this.target(), showingOriginal: s.showingOriginal });
        return;
      }
      case 'dismiss':
        s.dismissedUrl = info?.url ?? null;
        if (s.phase === 'error') s.phase = 'idle';
        this.d.onBar(tabId, { kind: 'none' });
        return;
      case 'never-language': {
        const lang = s.sourceLang;
        if (lang) this.d.svc.setSettings({ neverLanguages: [...this.d.settings.get('translate.never_languages'), lang] });
        this.d.onBar(tabId, { kind: 'none' });
        return;
      }
      case 'never-site':
        if (info) this.d.svc.setSettings({ neverSites: [...this.d.settings.get('translate.never_sites'), info.host] });
        this.d.onBar(tabId, { kind: 'none' });
        return;
      case 'settings':
        this.d.openSettings();
        return;
    }
  }

  async translatePage(tabId: string): Promise<void> {
    const s = this.st(tabId);
    s.ac?.abort();
    const ac = new AbortController();
    s.ac = ac;
    const target = this.target();
    const fail = (e: unknown, restore: boolean): void => {
      if (ac.signal.aborted) return;
      const err = isAiError(e) ? e : new AiError('unknown', ERROR_TEXT.unknown, false);
      if (restore) void this.d.host.run(tabId, translateShow, { mode: 'reset' }).catch(() => undefined);
      s.phase = 'error';
      this.d.onBar(tabId, { kind: 'error', tabId, message: err.message, retryable: err.retryable || err.kind === 'bad_request' });
    };
    try {
      const info = this.d.host.info(tabId);
      if (!info) throw new AiError('bad_request', 'This page cannot be translated (only normal web pages).', false);
      s.phase = 'working';
      this.d.onBar(tabId, { kind: 'working', tabId, done: 0, total: 0, target });
      const provider = await this.d.svc.provider();
      await this.d.svc.ensureSupports(provider, target, ac.signal);
      const collected = (await this.d.host.run(tabId, translateCollect, { maxNodes: MAX_NODES, maxChars: MAX_CHARS })) as { items?: unknown; lang?: unknown };
      const items = Array.isArray(collected?.items) ? (collected.items as { id: unknown; text: unknown }[]).filter((i) => typeof i.id === 'number' && typeof i.text === 'string').map((i) => ({ id: i.id as number, text: i.text as string })) : [];
      if (items.length === 0) throw new AiError('bad_request', 'There is no text to translate on this page.', false);
      const chars = items.reduce((a, i) => a + i.text.length, 0);
      const attr = baseLang(typeof collected.lang === 'string' ? collected.lang : '');
      const source = attr && attr !== 'und' && attr !== target ? attr : null;
      s.sourceLang = source ?? s.sourceLang;

      const ok = await this.d.consent.ensure({
        origin: info.origin,
        provider: provider.consentKey,
        providerName: provider.name,
        scope: 'page',
        chars,
        incognito: this.d.incognito,
        selfHosted: provider.selfHosted,
        ask: this.d.askConsent,
      });
      if (ac.signal.aborted) return;
      if (!ok) {
        s.phase = 'idle';
        this.d.onBar(tabId, { kind: 'none' });
        return;
      }
      const batches = planBatches(items, { maxItems: provider.id === 'ai' ? 40 : 100, maxChars: provider.id === 'ai' ? 3000 : 4500 });
      let done = 0;
      const results: string[] = [];
      for (const batch of batches) {
        if (ac.signal.aborted) return;
        const out = await provider.translate(batch.map((b) => b.text), target, source, ac.signal);
        if (ac.signal.aborted) return;
        const pairs: [number, string][] = batch.map((b, i) => [b.id, out[i] as string]);
        await this.d.host.run(tabId, translateApply, { pairs });
        results.push(...out);
        done += batch.length;
        this.d.onBar(tabId, { kind: 'working', tabId, done, total: items.length, target });
      }
      s.phase = 'translated';
      s.showingOriginal = false;
      this.d.onBar(tabId, { kind: 'translated', tabId, sourceLang: s.sourceLang, target, showingOriginal: false });
      if (!this.d.incognito) {
        try {
          this.d.svc.recordHistory({ kind: 'page', sourceLang: s.sourceLang, target, provider: provider.id, sources: items.map((i) => i.text), results, pageUrl: info.url, workspaceId: this.d.workspaceId() });
        } catch {
          /* history is best effort */
        }
      }
    } catch (e) {
      fail(e, true);
    }
  }

  /** Selection translation shown in a popup. `text` comes from the page (context menu / sidebar), `tabId` gives the real origin. */
  async translateSelection(tabId: string, text: string): Promise<void> {
    this.popupAc?.abort();
    const ac = new AbortController();
    this.popupAc = ac;
    const target = this.target();
    const source = text.trim().slice(0, 5000);
    const base: TranslatePopupState = { status: 'working', source, result: '', target, sourceLang: null, providerName: '', message: null };
    const show = (patch: Partial<TranslatePopupState>): void => {
      if (!ac.signal.aborted) this.d.onPopup({ ...base, ...patch });
    };
    try {
      const info = this.d.host.info(tabId);
      if (!info) throw new AiError('bad_request', 'This page cannot be translated (only normal web pages).', false);
      if (!source) throw new AiError('bad_request', 'Select some text first.', false);
      show({});
      const provider = await this.d.svc.provider();
      base.providerName = provider.name;
      await this.d.svc.ensureSupports(provider, target, ac.signal);
      const ok = await this.d.consent.ensure({ origin: info.origin, provider: provider.consentKey, providerName: provider.name, scope: 'selection', chars: source.length, incognito: this.d.incognito, selfHosted: provider.selfHosted, ask: this.d.askConsent });
      if (ac.signal.aborted) return;
      if (!ok) return show({ status: 'consent-denied', message: 'Not sent: you did not allow sending this text to the translation provider.' });
      show({});
      let lang = detectLocalLanguage(source)?.lang ?? null;
      if (!lang && provider.id !== 'ai') lang = await provider.detectLanguage(source, ac.signal).then((d) => d?.lang ?? null).catch(() => null);
      const [out] = await provider.translate([source], target, lang && lang !== target ? lang : null, ac.signal);
      if (ac.signal.aborted) return;
      show({ status: 'done', result: out ?? '', sourceLang: lang });
      if (!this.d.incognito) {
        try {
          this.d.svc.recordHistory({ kind: 'selection', sourceLang: lang, target, provider: provider.id, sources: [source], results: [out ?? ''], pageUrl: info.url, workspaceId: this.d.workspaceId() });
        } catch {
          /* best effort */
        }
      }
    } catch (e) {
      const err = isAiError(e) ? e : new AiError('unknown', ERROR_TEXT.unknown, false);
      if (err.kind !== 'cancelled') show({ status: 'error', message: err.message });
    }
  }

  cancelPopup(): void {
    this.popupAc?.abort();
    this.popupAc = null;
  }

  dispose(): void {
    this.cancelPopup();
    for (const s of this.tabs.values()) s.ac?.abort();
    this.tabs.clear();
  }
}

