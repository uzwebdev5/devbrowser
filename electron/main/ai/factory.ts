import type { AiProviderKind } from '../../../shared/ai/types';
import { AnthropicProvider } from './anthropic-provider';
import { GeminiProvider } from './gemini-provider';
import { OpenAiProvider } from './openai-provider';
import type { AiProvider, FetchLike, ProviderFactory } from './provider';

/** Fixed endpoints in production; `baseUrls` is the gated test-only override (index.ts) pointing at local mocks. */
export function createProviderFactory(o: { fetch?: FetchLike; baseUrls?: Partial<Record<AiProviderKind, string>>; maxRetries?: number } = {}): ProviderFactory {
  return (kind, apiKey): AiProvider => {
    const baseURL = o.baseUrls?.[kind];
    const common = { apiKey, ...(baseURL ? { baseURL } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
    switch (kind) {
      case 'anthropic':
        return new AnthropicProvider({ ...common, ...(o.maxRetries !== undefined ? { maxRetries: o.maxRetries } : {}) });
      case 'openai':
        return new OpenAiProvider(common);
      case 'gemini':
        return new GeminiProvider(common);
    }
  };
}
