import type { TranslateProviderId } from '../../../shared/ai/types';

/** A translation backend. All requests are made from the main process; keys never reach a renderer. */
export interface TranslationProvider {
  readonly id: TranslateProviderId;
  readonly name: string;
  /** The text goes to a server the user runs/chose (LibreTranslate) rather than a vendor cloud. */
  readonly selfHosted: boolean;
  /** Consent key: provider id, or the underlying AI provider kind for AI translation. */
  readonly consentKey: string;
  /** Base language codes (`zh-CN` -> `zh`) the provider can translate to. */
  supportedLanguages(signal?: AbortSignal): Promise<Set<string>>;
  detectLanguage(text: string, signal?: AbortSignal): Promise<{ lang: string; confidence: number } | null>;
  /** Same length and order as `texts`. `source` null = let the provider detect. */
  translate(texts: string[], target: string, source: string | null, signal?: AbortSignal): Promise<string[]>;
}
