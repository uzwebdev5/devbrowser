import { baseLang } from '../../../shared/translate/detect';
import { validateEndpointUrl } from '../../../shared/translate/url';
import { AiError } from '../ai/errors';
import type { FetchLike } from '../ai/provider';
import { safeFetch } from '../ai/rest-util';
import type { TranslationProvider } from './provider';

async function json<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new AiError('unknown', 'The translation server sent an invalid response.', true);
  }
}

/**
 * LibreTranslate at a user-supplied https address (self-hosting is the point, so this is the one user URL).
 * `skipUrlCheck` exists only for the gated test override that points at a local mock.
 * NOT VERIFIED against a live server; request shapes follow the LibreTranslate API docs.
 */
export class LibreTranslate implements TranslationProvider {
  readonly id = 'libretranslate' as const;
  readonly name = 'LibreTranslate';
  readonly selfHosted = true;
  readonly consentKey = 'libretranslate';
  private readonly f: FetchLike;
  private readonly base: string;
  /** base code -> the server's own code (`zh` -> `zh-Hans` on newer servers). */
  private codes = new Map<string, string>();

  constructor(private readonly o: { endpoint: string; apiKey?: string | null; fetch?: FetchLike; skipUrlCheck?: boolean }) {
    this.f = o.fetch ?? ((u, i) => fetch(u, i));
    if (o.skipUrlCheck) this.base = o.endpoint.replace(/\/+$/, '');
    else {
      const v = validateEndpointUrl(o.endpoint);
      if (!v.ok) throw new AiError('bad_request', v.reason, false);
      this.base = v.url;
    }
  }

  private body(extra: Record<string, unknown>): string {
    return JSON.stringify({ ...extra, ...(this.o.apiKey ? { api_key: this.o.apiKey } : {}) });
  }

  async supportedLanguages(signal?: AbortSignal): Promise<Set<string>> {
    const res = await safeFetch(this.f, `${this.base}/languages`, { headers: { accept: 'application/json' } }, signal);
    const j = await json<{ code?: string }[]>(res);
    if (!Array.isArray(j)) throw new AiError('unknown', 'The translation server sent an invalid language list.', true);
    this.codes = new Map();
    for (const l of j) {
      if (!l.code) continue;
      const b = baseLang(l.code);
      if (!this.codes.has(b) || l.code === b) this.codes.set(b, l.code);
    }
    return new Set(this.codes.keys());
  }

  async detectLanguage(text: string, signal?: AbortSignal): Promise<{ lang: string; confidence: number } | null> {
    const res = await safeFetch(this.f, `${this.base}/detect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: this.body({ q: text.slice(0, 2000) }) }, signal);
    const j = await json<{ language?: string; confidence?: number }[]>(res);
    const d = Array.isArray(j) ? j[0] : undefined;
    return d?.language ? { lang: baseLang(d.language), confidence: (d.confidence ?? 0) / 100 } : null;
  }

  async translate(texts: string[], target: string, source: string | null, signal?: AbortSignal): Promise<string[]> {
    if (texts.length === 0) return [];
    const res = await safeFetch(
      this.f,
      `${this.base}/translate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: this.body({ q: texts, source: source ? (this.codes.get(source) ?? source) : 'auto', target: this.codes.get(target) ?? target, format: 'text' }),
      },
      signal,
    );
    const j = await json<{ translatedText?: string[] | string }>(res);
    const out = Array.isArray(j.translatedText) ? j.translatedText : texts.length === 1 && typeof j.translatedText === 'string' ? [j.translatedText] : null;
    if (!out || out.length !== texts.length || out.some((t) => typeof t !== 'string')) throw new AiError('unknown', 'The translation server returned an unexpected result.', true);
    return out;
  }
}
