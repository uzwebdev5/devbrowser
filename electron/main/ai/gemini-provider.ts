import type { ModelInfoDto } from '../../../shared/ai/types';
import { AiError, ERROR_TEXT, networkError } from './errors';
import { FIXED_BASE_URLS, type AiProvider, type ChatParams, type ChatResult, type FetchLike } from './provider';
import { safeFetch } from './rest-util';
import { readSse } from './sse';

export interface GeminiOptions {
  apiKey: string;
  baseURL?: string;
  fetch?: FetchLike;
}

interface GeminiChunk {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
}

/**
 * Google Gemini adapter over plain fetch (GET /models, POST /models/{id}:streamGenerateContent?alt=sse; key in the
 * `x-goog-api-key` header, never in the URL). NOT VERIFIED against the live API (the container proxy blocks
 * generativelanguage.googleapis.com); shapes follow the public docs.
 */
export class GeminiProvider implements AiProvider {
  readonly kind = 'gemini' as const;
  private readonly base: string;
  private readonly f: FetchLike;

  constructor(private readonly o: GeminiOptions) {
    this.base = o.baseURL ?? FIXED_BASE_URLS.gemini;
    this.f = o.fetch ?? ((u, i) => fetch(u, i));
  }

  private headers(): Record<string, string> {
    return { 'x-goog-api-key': this.o.apiKey, 'content-type': 'application/json' };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfoDto[]> {
    const res = await safeFetch(this.f, `${this.base}/models?pageSize=1000`, { headers: this.headers() }, signal);
    let j: { models?: { name?: unknown; displayName?: unknown; supportedGenerationMethods?: unknown }[] };
    try {
      j = (await res.json()) as typeof j;
    } catch {
      throw new AiError('unknown', 'The model list was not valid JSON.', false);
    }
    const out: ModelInfoDto[] = [];
    for (const m of j.models ?? []) {
      if (typeof m.name !== 'string') continue;
      const methods = Array.isArray(m.supportedGenerationMethods) ? (m.supportedGenerationMethods as unknown[]) : [];
      if (!methods.includes('generateContent')) continue;
      const id = m.name.replace(/^models\//, '');
      out.push({ id, label: typeof m.displayName === 'string' && m.displayName ? m.displayName : id });
    }
    return out;
  }

  async streamChat(p: ChatParams): Promise<ChatResult> {
    const res = await safeFetch(
      this.f,
      `${this.base}/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: p.system }] },
          contents: p.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        }),
      },
      p.signal,
    );
    if (!res.body) throw new AiError('unknown', 'The provider sent an empty response.', true);
    let finish: ChatResult['finish'] = 'complete';
    let sawFinish = false;
    try {
      for await (const data of readSse(res.body, p.signal)) {
        let j: GeminiChunk;
        try {
          j = JSON.parse(data) as GeminiChunk;
        } catch {
          throw new AiError('unknown', 'The provider sent a malformed stream.', true);
        }
        if (j.error) throw new AiError('unknown', `The provider reported an error: ${String(j.error.message ?? '').slice(0, 200)}`, true);
        if (j.promptFeedback?.blockReason) {
          sawFinish = true;
          finish = 'refusal';
        }
        const c = j.candidates?.[0];
        if (!c) continue;
        for (const part of c.content?.parts ?? []) if (part.text) p.onText(part.text);
        if (c.finishReason) {
          sawFinish = true;
          if (c.finishReason === 'MAX_TOKENS') finish = 'max_tokens';
          else if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(c.finishReason)) finish = 'refusal';
        }
      }
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (p.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
      throw networkError(err);
    }
    if (p.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
    if (!sawFinish) throw new AiError('network', 'The response ended unexpectedly (stream cut off).', true);
    return { finish };
  }
}
