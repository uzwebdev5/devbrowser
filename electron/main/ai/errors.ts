import type { AiErrorDto, AiErrorKind } from '../../../shared/ai/types';

/** Normalized error every adapter throws. `message` is user-safe (never contains keys or request bodies). */
export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AiError';
  }

  dto(): AiErrorDto {
    return { kind: this.kind, message: this.message, retryable: this.retryable };
  }
}

export const isAiError = (e: unknown): e is AiError => e instanceof AiError;

/** User-facing text per class (the provider's own message is appended where it helps and is safe). */
export const ERROR_TEXT: Record<AiErrorKind, string> = {
  auth: 'The provider rejected the API key (invalid, revoked or without permission). Check the key in AI settings.',
  rate_limit: 'Rate limit or quota reached. Wait a moment and retry, or check your plan with the provider.',
  overloaded: 'The provider is temporarily overloaded or unavailable. Retry in a moment.',
  bad_request: 'The provider could not process the request.',
  network: 'Could not reach the provider. Check your internet connection.',
  refusal: 'The model declined to answer this request.',
  cancelled: 'Cancelled.',
  unknown: 'The provider returned an unexpected error.',
};

/** HTTP status -> normalized class (REST adapters; the Anthropic adapter maps SDK error classes instead). */
export function errorFromStatus(status: number, detail?: string): AiError {
  const d = detail ? ` ${detail.slice(0, 300)}` : '';
  if (status === 401 || status === 403) return new AiError('auth', ERROR_TEXT.auth + d, false, status);
  if (status === 429) return new AiError('rate_limit', ERROR_TEXT.rate_limit + d, true, status);
  if (status === 503 || status === 529) return new AiError('overloaded', ERROR_TEXT.overloaded + d, true, status);
  if (status === 408 || status === 504) return new AiError('network', 'The provider timed out.' + d, true, status);
  if (status >= 500) return new AiError('unknown', `The provider had an internal error (HTTP ${status}).${d}`, true, status);
  if (status >= 400) return new AiError('bad_request', ERROR_TEXT.bad_request + d, false, status);
  return new AiError('unknown', `${ERROR_TEXT.unknown} (HTTP ${status})`, false, status);
}

export function networkError(err: unknown): AiError {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'AbortError') return new AiError('cancelled', ERROR_TEXT.cancelled, false);
  return new AiError('network', ERROR_TEXT.network, true);
}
