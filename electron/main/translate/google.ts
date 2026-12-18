import { baseLang } from '../../../shared/translate/detect';
import { AiError } from '../ai/errors';
import type { FetchLike } from '../ai/provider';
import { safeFetch } from '../ai/rest-util';
import type { TranslationProvider } from './provider';

export const GOOGLE_TRANSLATE_BASE = 'https://translation.googleapis.com/language/translate/v2';

async function json<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new AiError('unknown', 'The translation provider sent an invalid response.', true);
  }
}

/**
 * Google Cloud Translation v2 (Basic) over fetch; key in the `x-goog-api-key` header (never in the URL).
 * NOT VERIFIED against the live API (blocked from the container); request shapes follow the public docs.
 */
export class GoogleTranslate implements TranslationProvider {
  readonly id = 'google' as const;
  readonly name = 'Google Cloud Translation';
  readonly selfHosted = false;
  readonly consentKey = 'google-translate';
  private readonly f: FetchLike;
  private readonly base: string;

  constructor(private readonly o: { apiKey: string; baseURL?: string; fetch?: FetchLike }) {
    this.f = o.fetch ?? ((u, i) => fetch(u, i));
    this.base = o.baseURL ?? GOOGLE_TRANSLATE_BASE;
  }

  private headers(): Record<string, string> {
    return { 'x-goog-api-key': this.o.apiKey, 'content-type': 'application/json' };
  }

  async supportedLanguages(signal?: AbortSignal): Promise<Set<string>> {
    const res = await safeFetch(this.f, `${this.base}/languages?target=en`, { headers: this.headers() }, signal);
    const j = await json<{ data?: { languages?: { language?: string }[] } }>(res);
    return new Set((j.data?.languages ?? []).map((l) => baseLang(l.language ?? '')).filter(Boolean));
  }

  async detectLanguage(text: string, signal?: AbortSignal): Promise<{ lang: string; confidence: number } | null> {
    const res = await safeFetch(this.f, `${this.base}/detect`, { method: 'POST', headers: this.headers(), body: JSON.stringify({ q: [text.slice(0, 2000)] }) }, signal);
    const j = await json<{ data?: { detections?: { language?: string; confidence?: number }[][] } }>(res);
    const d = j.data?.detections?.[0]?.[0];
    return d?.language ? { lang: baseLang(d.language), confidence: d.confidence ?? 0 } : null;
  }

  async translate(texts: string[], target: string, source: string | null, signal?: AbortSignal): Promise<string[]> {
    if (texts.length === 0) return [];
    const res = await safeFetch(
      this.f,
      this.base,
      { method: 'POST', headers: this.headers(), body: JSON.stringify({ q: texts, target, format: 'text', ...(source ? { source } : {}) }) },
      signal,
    );
    const j = await json<{ data?: { translations?: { translatedText?: string }[] } }>(res);
    const out = j.data?.translations?.map((t) => t.translatedText);
    if (!out || out.length !== texts.length || out.some((t) => typeof t !== 'string')) throw new AiError('unknown', 'The translation provider returned an unexpected number of results.', true);
    return out as string[];
  }
}
