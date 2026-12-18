import type { ModelInfoDto } from '../../../shared/ai/types';
import { AiError, ERROR_TEXT, networkError } from './errors';
import { FIXED_BASE_URLS, type AiProvider, type ChatParams, type ChatResult, type FetchLike } from './provider';
import { safeFetch } from './rest-util';
import { readSse } from './sse';

/** Non-chat model families that /v1/models also lists. */
const NON_CHAT = /embedding|whisper|tts|dall-e|moderation|audio|realtime|transcribe|image|davinci|babbage|search|similarity|codex-mini-latest/i;

export interface OpenAiOptions {
  apiKey: string;
  baseURL?: string;
  fetch?: FetchLike;
}

/**
 * OpenAI Chat Completions adapter over plain fetch (REST: GET /models, POST /chat/completions with stream:true).
 * NOT VERIFIED against the live API (the container proxy blocks api.openai.com); shapes follow the public docs.
 */
export class OpenAiProvider implements AiProvider {
  readonly kind = 'openai' as const;
  private readonly base: string;
  private readonly f: FetchLike;

  constructor(private readonly o: OpenAiOptions) {
    this.base = o.baseURL ?? FIXED_BASE_URLS.openai;
    this.f = o.fetch ?? ((u, i) => fetch(u, i));
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.o.apiKey}`, 'content-type': 'application/json' };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfoDto[]> {
    const res = await safeFetch(this.f, `${this.base}/models`, { headers: this.headers() }, signal);
    let j: { data?: { id?: unknown }[] };
    try {
      j = (await res.json()) as typeof j;
    } catch {
      throw new AiError('unknown', 'The model list was not valid JSON.', false);
    }
    return (j.data ?? [])
      .map((m) => (typeof m.id === 'string' ? m.id : ''))
      .filter((id) => id && !NON_CHAT.test(id))
      .sort()
      .map((id) => ({ id, label: id }));
  }

  async streamChat(p: ChatParams): Promise<ChatResult> {
    const res = await safeFetch(
      this.f,
      `${this.base}/chat/completions`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: p.model,
          stream: true,
          messages: [{ role: 'system', content: p.system }, ...p.messages.map((m) => ({ role: m.role, content: m.content }))],
        }),
      },
      p.signal,
    );
    if (!res.body) throw new AiError('unknown', 'The provider sent an empty response.', true);
    let finish: ChatResult['finish'] = 'complete';
    let sawFinish = false;
    try {
      for await (const data of readSse(res.body, p.signal)) {
        if (data === '[DONE]') break;
        let j: { error?: { message?: string }; choices?: { delta?: { content?: string | null; refusal?: string | null }; finish_reason?: string | null }[] };
        try {
          j = JSON.parse(data) as typeof j;
        } catch {
          throw new AiError('unknown', 'The provider sent a malformed stream.', true);
        }
        if (j.error) throw new AiError('unknown', `The provider reported an error: ${String(j.error.message ?? '').slice(0, 200)}`, true);
        const c = j.choices?.[0];
        if (!c) continue;
        if (c.delta?.refusal) finish = 'refusal';
        if (c.delta?.content) p.onText(c.delta.content);
        if (c.finish_reason) {
          sawFinish = true;
          if (c.finish_reason === 'length') finish = 'max_tokens';
          else if (c.finish_reason === 'content_filter') finish = 'refusal';
        }
      }
    } catch (err) {
      if (err instanceof AiError) throw err;
      if (p.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
      throw networkError(err);
    }
    if (p.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
    if (!sawFinish && finish === 'complete') throw new AiError('network', 'The response ended unexpectedly (stream cut off).', true);
    return { finish };
  }
}
