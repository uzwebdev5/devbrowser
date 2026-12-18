import type { Db } from '../connection';
import { guard } from '../errors';
import { newId } from '../ids';

export type AiKind = 'openai' | 'anthropic' | 'gemini';

export interface AiProviderRow {
  kind: AiKind;
  apiKeyEnc: Buffer | null;
  enabled: boolean;
  keySavedAt: number | null;
  lastTestAt: number | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
}

export interface AiConversationRow {
  id: string;
  workspaceId: string | null;
  providerKind: string | null;
  model: string | null;
  title: string;
  pageUrl: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AiMessageRow {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system' | 'error';
  content: string;
  status: 'complete' | 'streaming' | 'cancelled' | 'error';
  errorCode: string | null;
  usedPageContext: boolean;
  contextBytes: number | null;
  model: string | null;
  seq: number;
  createdAt: number;
}

export interface TranslationProviderRow {
  kind: 'google' | 'libretranslate';
  apiKeyEnc: Buffer | null;
  endpointUrl: string | null;
}

export interface TranslationHistoryRow {
  id: string;
  kind: 'page' | 'selection';
  sourceLang: string | null;
  targetLang: string;
  providerKind: string;
  sourceHash: string;
  sourceChars: number;
  sourceExcerpt: string | null;
  translatedExcerpt: string | null;
  pageUrl: string | null;
  createdAt: number;
}

export interface AiRepository {
  getProvider(kind: AiKind): AiProviderRow | undefined;
  putKey(kind: AiKind, enc: Buffer): void;
  clearKey(kind: AiKind): void;
  recordTest(kind: AiKind, ok: boolean, error: string | null): void;

  createConversation(c: { workspaceId: string | null; providerKind: string | null; model: string | null; title: string; pageUrl: string | null }): AiConversationRow;
  getConversation(id: string): AiConversationRow | undefined;
  listConversations(limit: number): AiConversationRow[];
  updateConversation(id: string, patch: { title?: string; model?: string | null; providerKind?: string | null }): void;
  deleteConversation(id: string): void;
  addMessage(m: Omit<AiMessageRow, 'id' | 'seq' | 'createdAt'>): AiMessageRow;
  updateMessage(id: string, patch: { content?: string; status?: AiMessageRow['status']; errorCode?: string | null }): void;
  listMessages(conversationId: string): AiMessageRow[];
  deleteMessagesFrom(conversationId: string, seq: number): void;
  clearMessages(conversationId: string): void;

  hasConsent(origin: string, provider: string): boolean;
  addConsent(origin: string, provider: string): void;
  removeConsent(origin: string, provider: string): void;
  listConsents(): { origin: string; provider: string; createdAt: number }[];
  clearConsents(): void;

  getTranslationProvider(kind: TranslationProviderRow['kind']): TranslationProviderRow | undefined;
  putTranslationProvider(row: TranslationProviderRow): void;

  addTranslationHistory(h: Omit<TranslationHistoryRow, 'id' | 'createdAt'> & { workspaceId: string | null }): void;
  listTranslationHistory(limit: number): TranslationHistoryRow[];
  clearTranslationHistory(): void;
}

const PROVIDER_NAMES: Record<AiKind, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini' };

export class SqliteAiRepository implements AiRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- providers
  getProvider(kind: AiKind): AiProviderRow | undefined {
    const r = this.db.prepare('SELECT * FROM ai_providers WHERE kind = ?').get(kind) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      kind,
      apiKeyEnc: r['api_key_enc'] ? Buffer.from(r['api_key_enc'] as Buffer) : null,
      enabled: r['enabled'] === 1,
      keySavedAt: (r['key_saved_at'] as number | null) ?? null,
      lastTestAt: (r['last_test_at'] as number | null) ?? null,
      lastTestOk: r['last_test_ok'] === null || r['last_test_ok'] === undefined ? null : r['last_test_ok'] === 1,
      lastTestError: (r['last_test_error'] as string | null) ?? null,
    };
  }

  private ensure(kind: AiKind): void {
    const ts = this.now();
    this.db.prepare('INSERT OR IGNORE INTO ai_providers (id, kind, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(newId(ts), kind, PROVIDER_NAMES[kind], ts, ts);
  }

  putKey(kind: AiKind, enc: Buffer): void {
    guard(() => {
      this.ensure(kind);
      const ts = this.now();
      this.db.prepare('UPDATE ai_providers SET api_key_enc = ?, key_saved_at = ?, last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL, updated_at = ? WHERE kind = ?').run(enc, ts, ts, kind);
    });
  }

  clearKey(kind: AiKind): void {
    guard(() => this.db.prepare('UPDATE ai_providers SET api_key_enc = NULL, key_saved_at = NULL, last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL, updated_at = ? WHERE kind = ?').run(this.now(), kind));
  }

  recordTest(kind: AiKind, ok: boolean, error: string | null): void {
    guard(() => this.db.prepare('UPDATE ai_providers SET last_test_at = ?, last_test_ok = ?, last_test_error = ?, updated_at = ? WHERE kind = ?').run(this.now(), ok ? 1 : 0, error, this.now(), kind));
  }

  // ---- conversations
  private convRow(r: Record<string, unknown>): AiConversationRow {
    return {
      id: r['id'] as string,
      workspaceId: (r['workspace_id'] as string | null) ?? null,
      providerKind: (r['provider_kind'] as string | null) ?? null,
      model: (r['model'] as string | null) ?? null,
      title: r['title'] as string,
      pageUrl: (r['page_url'] as string | null) ?? null,
      createdAt: r['created_at'] as number,
      updatedAt: r['updated_at'] as number,
    };
  }

  createConversation(c: { workspaceId: string | null; providerKind: string | null; model: string | null; title: string; pageUrl: string | null }): AiConversationRow {
    const ts = this.now();
    const id = newId(ts);
    guard(() =>
      this.db
        .prepare('INSERT INTO ai_conversations (id, workspace_id, provider_kind, model, title, page_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, c.workspaceId, c.providerKind, c.model, c.title, c.pageUrl, ts, ts),
    );
    return { id, ...c, createdAt: ts, updatedAt: ts };
  }

  getConversation(id: string): AiConversationRow | undefined {
    const r = this.db.prepare('SELECT * FROM ai_conversations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.convRow(r) : undefined;
  }

  listConversations(limit: number): AiConversationRow[] {
    return (this.db.prepare('SELECT * FROM ai_conversations WHERE archived = 0 ORDER BY updated_at DESC, id DESC LIMIT ?').all(limit) as Record<string, unknown>[]).map((r) => this.convRow(r));
  }

  updateConversation(id: string, patch: { title?: string; model?: string | null; providerKind?: string | null }): void {
    guard(() => {
      const cur = this.getConversation(id);
      if (!cur) return;
      this.db
        .prepare('UPDATE ai_conversations SET title = ?, model = ?, provider_kind = ?, updated_at = ? WHERE id = ?')
        .run(patch.title ?? cur.title, patch.model === undefined ? cur.model : patch.model, patch.providerKind === undefined ? cur.providerKind : patch.providerKind, this.now(), id);
    });
  }

  deleteConversation(id: string): void {
    guard(() => this.db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(id));
  }

  addMessage(m: Omit<AiMessageRow, 'id' | 'seq' | 'createdAt'>): AiMessageRow {
    const ts = this.now();
    const id = newId(ts);
    return guard(() => {
      const seq = ((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM ai_messages WHERE conversation_id = ?').get(m.conversationId) as { s: number }).s ?? 0) + 1;
      this.db
        .prepare(
          'INSERT INTO ai_messages (id, conversation_id, role, content, status, error_code, used_page_context, context_bytes, model, seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, m.conversationId, m.role, m.content, m.status, m.errorCode, m.usedPageContext ? 1 : 0, m.contextBytes, m.model, seq, ts);
      this.db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').run(ts, m.conversationId);
      return { ...m, id, seq, createdAt: ts };
    });
  }

  updateMessage(id: string, patch: { content?: string; status?: AiMessageRow['status']; errorCode?: string | null }): void {
    guard(() => {
      const r = this.db.prepare('SELECT content, status, error_code FROM ai_messages WHERE id = ?').get(id) as { content: string; status: string; error_code: string | null } | undefined;
      if (!r) return;
      this.db
        .prepare('UPDATE ai_messages SET content = ?, status = ?, error_code = ? WHERE id = ?')
        .run(patch.content ?? r.content, patch.status ?? r.status, patch.errorCode === undefined ? r.error_code : patch.errorCode, id);
    });
  }

  listMessages(conversationId: string): AiMessageRow[] {
    return (this.db.prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Record<string, unknown>[]).map((r) => ({
      id: r['id'] as string,
      conversationId,
      role: r['role'] as AiMessageRow['role'],
      content: r['content'] as string,
      status: r['status'] as AiMessageRow['status'],
      errorCode: (r['error_code'] as string | null) ?? null,
      usedPageContext: r['used_page_context'] === 1,
      contextBytes: (r['context_bytes'] as number | null) ?? null,
      model: (r['model'] as string | null) ?? null,
      seq: r['seq'] as number,
      createdAt: r['created_at'] as number,
    }));
  }

  deleteMessagesFrom(conversationId: string, seq: number): void {
    guard(() => this.db.prepare('DELETE FROM ai_messages WHERE conversation_id = ? AND seq >= ?').run(conversationId, seq));
  }

  clearMessages(conversationId: string): void {
    guard(() => this.db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').run(conversationId));
  }

  // ---- consent
  hasConsent(origin: string, provider: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM ai_consents WHERE origin = ? AND provider = ?').get(origin, provider);
  }
  addConsent(origin: string, provider: string): void {
    guard(() => this.db.prepare('INSERT OR IGNORE INTO ai_consents (origin, provider, created_at) VALUES (?, ?, ?)').run(origin, provider, this.now()));
  }
  removeConsent(origin: string, provider: string): void {
    guard(() => this.db.prepare('DELETE FROM ai_consents WHERE origin = ? AND provider = ?').run(origin, provider));
  }
  listConsents(): { origin: string; provider: string; createdAt: number }[] {
    return (this.db.prepare('SELECT origin, provider, created_at FROM ai_consents ORDER BY origin, provider').all() as { origin: string; provider: string; created_at: number }[]).map((r) => ({
      origin: r.origin,
      provider: r.provider,
      createdAt: r.created_at,
    }));
  }
  clearConsents(): void {
    guard(() => this.db.prepare('DELETE FROM ai_consents').run());
  }

  // ---- translation
  getTranslationProvider(kind: TranslationProviderRow['kind']): TranslationProviderRow | undefined {
    const r = this.db.prepare('SELECT api_key_enc, endpoint_url FROM translation_providers WHERE kind = ?').get(kind) as { api_key_enc: Buffer | null; endpoint_url: string | null } | undefined;
    return r ? { kind, apiKeyEnc: r.api_key_enc ? Buffer.from(r.api_key_enc) : null, endpointUrl: r.endpoint_url } : undefined;
  }

  putTranslationProvider(row: TranslationProviderRow): void {
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO translation_providers (kind, api_key_enc, endpoint_url, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (kind) DO UPDATE SET api_key_enc = excluded.api_key_enc, endpoint_url = excluded.endpoint_url, updated_at = excluded.updated_at`,
        )
        .run(row.kind, row.apiKeyEnc, row.endpointUrl, this.now()),
    );
  }

  addTranslationHistory(h: Omit<TranslationHistoryRow, 'id' | 'createdAt'> & { workspaceId: string | null }): void {
    const ts = this.now();
    guard(() =>
      this.db
        .prepare(
          `INSERT INTO translation_history (id, workspace_id, kind, source_lang, target_lang, provider_kind, source_hash, source_chars, source_excerpt, translated_excerpt, page_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(newId(ts), h.workspaceId, h.kind, h.sourceLang, h.targetLang, h.providerKind, h.sourceHash, h.sourceChars, h.sourceExcerpt, h.translatedExcerpt, h.pageUrl, ts),
    );
  }

  listTranslationHistory(limit: number): TranslationHistoryRow[] {
    return (this.db.prepare('SELECT * FROM translation_history ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as Record<string, unknown>[]).map((r) => ({
      id: r['id'] as string,
      kind: r['kind'] as 'page' | 'selection',
      sourceLang: (r['source_lang'] as string | null) ?? null,
      targetLang: r['target_lang'] as string,
      providerKind: r['provider_kind'] as string,
      sourceHash: r['source_hash'] as string,
      sourceChars: r['source_chars'] as number,
      sourceExcerpt: (r['source_excerpt'] as string | null) ?? null,
      translatedExcerpt: (r['translated_excerpt'] as string | null) ?? null,
      pageUrl: (r['page_url'] as string | null) ?? null,
      createdAt: r['created_at'] as number,
    }));
  }

  clearTranslationHistory(): void {
    guard(() => this.db.prepare('DELETE FROM translation_history').run());
  }
}
