/** DevAI / DevTranslate types shared by main, preloads and renderers. No secrets ever appear here. */

export const AI_KINDS = ['openai', 'anthropic', 'gemini'] as const;
export type AiProviderKind = (typeof AI_KINDS)[number];

export const AI_PROVIDER_NAMES: Record<AiProviderKind, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini' };

/** Normalized provider error classes (adapters map their SDK / HTTP errors onto exactly these). */
export const AI_ERROR_KINDS = ['auth', 'rate_limit', 'overloaded', 'bad_request', 'network', 'refusal', 'cancelled', 'unknown'] as const;
export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

export interface AiErrorDto {
  kind: AiErrorKind;
  message: string;
  retryable: boolean;
}

export interface ModelInfoDto {
  id: string;
  label: string;
}

export interface ProviderStatusDto {
  kind: AiProviderKind;
  name: string;
  hasKey: boolean;
  /** Last "Test connection" result (null = never tested since the key was saved). */
  lastTest: { at: number; ok: boolean; error: string | null } | null;
  models: ModelInfoDto[];
  /** True when `models` are the built-in offline defaults (Anthropic only), not a live list. */
  modelsAreDefaults: boolean;
  selectedModel: string | null;
}

export interface AiStateDto {
  providers: ProviderStatusDto[];
  /** Provider used by the sidebar (null = none configured). */
  activeProvider: AiProviderKind | null;
  /** The OS key store can encrypt API keys right now; without it keys cannot be saved. */
  keyStoreAvailable: boolean;
  /** This window is private: conversations are not saved and consent is never remembered. */
  incognito: boolean;
}

export type AiAction = 'chat' | 'summarize' | 'ask-page' | 'analyze-selection' | 'explain-code' | 'extract-json' | 'translate-selection';

export const AI_ACTIONS: readonly AiAction[] = ['chat', 'summarize', 'ask-page', 'analyze-selection', 'explain-code', 'extract-json', 'translate-selection'];

export interface MessageDto {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  status: 'complete' | 'streaming' | 'cancelled' | 'error';
  error: AiErrorDto | null;
  /** Cut off at the output limit. */
  truncated: boolean;
  usedPageContext: boolean;
  createdAt: number;
}

export interface ConversationDto {
  id: string;
  title: string;
  updatedAt: number;
  pageUrl: string | null;
}

export interface ConversationDetailDto extends ConversationDto {
  messages: MessageDto[];
  /** Saved in the database (false in a private window). */
  persisted: boolean;
}

/** Streaming events main -> sidebar. */
export type AiEvent =
  | { type: 'phase'; requestId: string; phase: 'extracting' | 'awaiting-consent' | 'sending' }
  | { type: 'start'; requestId: string; conversationId: string; userMessage: MessageDto; assistantMessage: MessageDto }
  | { type: 'delta'; requestId: string; messageId: string; text: string }
  | { type: 'end'; requestId: string; message: MessageDto }
  | { type: 'conversations'; items: ConversationDto[] }
  | { type: 'state' };

export interface SendRequest {
  conversationId?: string | undefined;
  action: AiAction;
  text?: string | undefined;
  /** Chat only: attach the current page text (consent applies). Page actions always use the page / selection. */
  includePage?: boolean | undefined;
}

export interface SendResult {
  requestId: string;
  conversationId: string | null;
}

export interface ConsentPromptState {
  id: string;
  /** Exact origin of the page whose text would be sent. */
  origin: string;
  providerName: string;
  /** What is sent: the visible page text, or only the selected text. */
  scope: 'page' | 'selection';
  chars: number;
  incognito: boolean;
  /** Provider's data goes to the user's own server (LibreTranslate) rather than a vendor cloud. */
  selfHosted: boolean;
}

export type ConsentAnswer = 'once' | 'always' | 'cancel';

// ---------------------------------------------------------------- translation
export const TRANSLATE_LANGUAGES = ['uz', 'en', 'ru', 'tr', 'de', 'fr', 'es', 'zh'] as const;
export type TranslateLanguage = (typeof TRANSLATE_LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<string, string> = {
  uz: 'Uzbek',
  en: 'English',
  ru: 'Russian',
  tr: 'Turkish',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  zh: 'Chinese',
};

export type TranslateProviderId = 'google' | 'libretranslate' | 'ai';

export interface TranslateProviderStatusDto {
  id: TranslateProviderId;
  name: string;
  configured: boolean;
  /** LibreTranslate endpoint (not secret). */
  endpoint: string | null;
  hasKey: boolean;
  /** Per target language: true = supported, false = "not supported by this provider", absent = unknown (not checked). */
  support: Partial<Record<TranslateLanguage, boolean>> | null;
  supportError: string | null;
}

export interface TranslateSettingsDto {
  provider: TranslateProviderId | null;
  target: TranslateLanguage;
  autoDetect: boolean;
  neverLanguages: string[];
  neverSites: string[];
  storeExcerpts: boolean;
  providers: TranslateProviderStatusDto[];
  keyStoreAvailable: boolean;
}

export interface TranslationHistoryDto {
  id: string;
  kind: 'page' | 'selection';
  sourceLang: string | null;
  targetLang: string;
  provider: string;
  pageUrl: string | null;
  chars: number;
  excerpt: { source: string; translated: string } | null;
  createdAt: number;
}

/** State of a tab's page translation, pushed to the chrome UI (the translate bar). */
export type TranslateBarState =
  | { kind: 'none' }
  | { kind: 'offer'; tabId: string; sourceLang: string; target: TranslateLanguage; providerReady: boolean }
  | { kind: 'working'; tabId: string; done: number; total: number; target: TranslateLanguage }
  | { kind: 'translated'; tabId: string; sourceLang: string | null; target: TranslateLanguage; showingOriginal: boolean }
  | { kind: 'error'; tabId: string; message: string; retryable: boolean };

export type TranslateBarAction = 'translate' | 'toggle-original' | 'dismiss' | 'never-language' | 'never-site' | 'settings' | 'retry';

/** Selection-translation popup (panel overlay). */
export interface TranslatePopupState {
  status: 'working' | 'done' | 'error' | 'consent-denied';
  source: string;
  result: string;
  target: TranslateLanguage;
  sourceLang: string | null;
  providerName: string;
  message: string | null;
}
