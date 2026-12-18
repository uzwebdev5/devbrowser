import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfoDto } from '../../../shared/ai/types';
import { AiError, ERROR_TEXT } from './errors';
import { FIXED_BASE_URLS, type AiProvider, type ChatParams, type ChatResult, type FetchLike } from './provider';

/** Current model ids (exact strings, no date suffixes). The first is the default. Offline defaults only: the live list wins. */
export const ANTHROPIC_DEFAULT_MODELS: ModelInfoDto[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
];

const MAX_TOKENS = 16000;

/** Models that take `thinking: {type: 'adaptive'}` (5.x family and the 4.6-4.8 generation). Older ids get neither thinking nor effort. */
export function supportsAdaptiveThinking(model: string): boolean {
  const m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?/.exec(model);
  if (!m) return false;
  const major = Number(m[2]);
  if (major >= 5) return true;
  const minor = Number(m[3] ?? 0);
  return major === 4 && ((m[1] === 'opus' && minor >= 6) || (m[1] === 'sonnet' && minor >= 6));
}

/** `output_config.effort` is sent for Opus and Sonnet (not Haiku). Chat default: medium. */
export function supportsEffort(model: string): boolean {
  return supportsAdaptiveThinking(model) && !model.startsWith('claude-haiku');
}

/** SDK typed error classes, most specific first (never string matching). */
export function mapAnthropicError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new AiError('cancelled', ERROR_TEXT.cancelled, false);
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiError('network', 'The request to the provider timed out.', true);
  if (err instanceof Anthropic.APIConnectionError) return new AiError('network', ERROR_TEXT.network, true);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new AiError('auth', ERROR_TEXT.auth, false, err.status);
  if (err instanceof Anthropic.RateLimitError) return new AiError('rate_limit', ERROR_TEXT.rate_limit, true, 429);
  if (err instanceof Anthropic.OverloadedError || err instanceof Anthropic.ServiceUnavailableError) return new AiError('overloaded', ERROR_TEXT.overloaded, true, err.status);
  if (err instanceof Anthropic.GatewayTimeoutError) return new AiError('network', 'The provider timed out.', true, 504);
  if (err instanceof Anthropic.InternalServerError) return new AiError('unknown', `The provider had an internal error (HTTP ${err.status}).`, true, err.status);
  if (err instanceof Anthropic.PaymentRequiredError) return new AiError('auth', 'The provider reports a billing problem on this account.', false, 402);
  if (err instanceof Anthropic.NotFoundError) return new AiError('bad_request', 'The model was not found or is not available to this key. Pick another model.', false, 404);
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError || err instanceof Anthropic.ContentTooLargeError || err instanceof Anthropic.ConflictError) {
    return new AiError('bad_request', `${ERROR_TEXT.bad_request} ${(err.message ?? '').replace(/^\d+\s*/, '').slice(0, 300)}`.trim(), false, err.status);
  }
  if (err instanceof Anthropic.APIError) return new AiError('unknown', `${ERROR_TEXT.unknown} (HTTP ${err.status ?? '?'})`, false, err.status);
  return new AiError('unknown', ERROR_TEXT.unknown, false);
}

export interface AnthropicOptions {
  apiKey: string;
  /** Tests point this at a local mock; the app always uses the fixed https endpoint. */
  baseURL?: string;
  fetch?: FetchLike;
  /** SDK retry budget (default: the SDK's own 2). No second retry loop exists in the app. */
  maxRetries?: number;
}

export class AnthropicProvider implements AiProvider {
  readonly kind = 'anthropic' as const;
  private readonly client: Anthropic;

  constructor(o: AnthropicOptions) {
    this.client = new Anthropic({
      apiKey: o.apiKey,
      baseURL: o.baseURL ?? FIXED_BASE_URLS.anthropic,
      ...(o.fetch ? { fetch: o.fetch as never } : {}),
      ...(o.maxRetries !== undefined ? { maxRetries: o.maxRetries } : {}),
    });
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfoDto[]> {
    try {
      const page = await this.client.models.list({ limit: 100 }, signal ? { signal } : {});
      return page.data.map((m) => ({ id: m.id, label: m.display_name || m.id }));
    } catch (err) {
      throw mapAnthropicError(err);
    }
  }

  async streamChat(p: ChatParams): Promise<ChatResult> {
    try {
      const stream = this.client.messages.stream(
        {
          model: p.model,
          max_tokens: p.maxTokens ?? MAX_TOKENS,
          system: p.system,
          messages: p.messages.map((m) => ({ role: m.role, content: m.content })),
          // Adaptive thinking only (never budget_tokens, never disabled); effort via output_config. No temperature/top_p/top_k, no prefill, no tools.
          ...(supportsAdaptiveThinking(p.model) ? { thinking: { type: 'adaptive' as const } } : {}),
          ...(supportsEffort(p.model) ? { output_config: { effort: 'medium' as const } } : {}),
        },
        { signal: p.signal },
      );
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && ev.delta.text) p.onText(ev.delta.text);
      }
      const final = await stream.finalMessage();
      // Always check stop_reason before trusting the content.
      switch (final.stop_reason) {
        case 'refusal':
          return { finish: 'refusal', refusalCategory: final.stop_details?.category ?? null };
        case 'max_tokens':
        case 'model_context_window_exceeded':
          return { finish: 'max_tokens' };
        default:
          return { finish: 'complete' };
      }
    } catch (err) {
      if (p.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
      throw mapAnthropicError(err);
    }
  }
}
