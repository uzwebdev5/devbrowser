import type { AiProviderKind, ModelInfoDto } from '../../../shared/ai/types';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatParams {
  model: string;
  /** App-owned policy; the ONLY place instructions live. Page text never goes here. */
  system: string;
  messages: ChatTurn[];
  signal: AbortSignal;
  onText(delta: string): void;
  maxTokens?: number;
}

export interface ChatResult {
  /** `refusal`: the model declined (partial text may have streamed); `max_tokens`: the answer was cut off. */
  finish: 'complete' | 'max_tokens' | 'refusal';
  refusalCategory?: string | null;
}

/** A provider adapter. Lives in the main process only; errors are normalized `AiError`s. */
export interface AiProvider {
  readonly kind: AiProviderKind;
  listModels(signal?: AbortSignal): Promise<ModelInfoDto[]>;
  streamChat(params: ChatParams): Promise<ChatResult>;
}

/** Builds an adapter for a decrypted key (the key is never kept by the caller). */
export type ProviderFactory = (kind: AiProviderKind, apiKey: string) => AiProvider;

/** HTTPS-only fixed endpoints (v1: no user-supplied base URL for AI providers). */
export const FIXED_BASE_URLS: Record<AiProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
