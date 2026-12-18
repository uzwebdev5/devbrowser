import { newId } from '../../../database/ids';
import type { AiKind, AiMessageRow, AiRepository } from '../../../database/repositories/ai-repository';
import {
  AI_KINDS,
  AI_PROVIDER_NAMES,
  type AiAction,
  type AiErrorDto,
  type AiEvent,
  type AiProviderKind,
  type AiStateDto,
  type ConversationDetailDto,
  type ConversationDto,
  type MessageDto,
  type ModelInfoDto,
  type ProviderStatusDto,
  type SendRequest,
  type SendResult,
} from '../../../shared/ai/types';
import type { SettingsService } from '../settings/settings-service';
import { ANTHROPIC_DEFAULT_MODELS } from './anthropic-provider';
import { ConsentService, type AskConsent } from './consent';
import type { ConversationStore } from './conversation-store';
import { AiError, ERROR_TEXT, isAiError } from './errors';
import { SecretBox, normalizeApiKey } from './key-store';
import { SYSTEM_PROMPT, actionScope, buildUserTurn, newBoundary, visibleUserText, type PageForPrompt } from './prompt';
import type { ChatTurn, ProviderFactory } from './provider';

/** What the isolated-world extractor returned, tagged by main with the frame's REAL origin. */
export interface PageData {
  origin: string;
  /** URL without query or fragment. */
  url: string;
  title: string;
  lang: string;
  text: string;
  selection: string;
  truncated: boolean;
}

/** Everything window-specific the chat flow needs. */
export interface SendContext {
  incognito: boolean;
  store: ConversationStore;
  emit(e: AiEvent): void;
  readPage(): Promise<PageData | null>;
  askConsent: AskConsent;
  workspaceId: string | null;
}

export interface AiServiceDeps {
  repo: AiRepository;
  settings: SettingsService;
  box: SecretBox;
  makeProvider: ProviderFactory;
  consent: ConsentService;
  log?: (msg: string) => void;
}

const HISTORY_MAX = 30;
const TURN_MAX_CHARS = 20_000;
const PAGE_TEXT_CAP = 30_000;

/** Provider config, model lists, and the chat flow (consent gate, streaming, persistence, cancel, retry). */
export class AiService {
  private readonly modelCache = new Map<AiProviderKind, { models: ModelInfoDto[]; live: boolean }>();
  private readonly warming = new Set<AiProviderKind>();
  private readonly running = new Map<string, AbortController>();
  private readonly lastRequest = new Map<string, SendRequest>();
  private readonly onStateChange = new Set<() => void>();

  constructor(private readonly d: AiServiceDeps) {}

  onChange(fn: () => void): () => void {
    this.onStateChange.add(fn);
    return () => this.onStateChange.delete(fn);
  }
  private changed(): void {
    for (const fn of this.onStateChange) fn();
  }

  // ------------------------------------------------------------ providers
  keyStoreAvailable(): boolean {
    return this.d.box.available();
  }

  private hasKey(kind: AiProviderKind): boolean {
    return !!this.d.repo.getProvider(kind)?.apiKeyEnc;
  }

  activeProvider(): AiProviderKind | null {
    const chosen = this.d.settings.get('ai.provider');
    if (chosen && this.hasKey(chosen)) return chosen;
    return AI_KINDS.find((k) => this.hasKey(k)) ?? null;
  }

  models(kind: AiProviderKind): { models: ModelInfoDto[]; live: boolean } {
    const cached = this.modelCache.get(kind);
    if (cached) return cached;
    return kind === 'anthropic' ? { models: ANTHROPIC_DEFAULT_MODELS, live: false } : { models: [], live: false };
  }

  selectedModel(kind: AiProviderKind): string | null {
    const stored = this.d.settings.get('ai.models')[kind];
    const { models } = this.models(kind);
    if (stored && (models.length === 0 || models.some((m) => m.id === stored))) return stored;
    if (kind === 'anthropic') return models.find((m) => m.id === 'claude-opus-5-5')?.id ?? models[0]?.id ?? null;
    return models[0]?.id ?? null;
  }

  state(incognito: boolean): AiStateDto {
    return {
      providers: AI_KINDS.map((k) => this.status(k)),
      activeProvider: this.activeProvider(),
      keyStoreAvailable: this.keyStoreAvailable(),
      incognito,
    };
  }

  private status(kind: AiProviderKind): ProviderStatusDto {
    const row = this.d.repo.getProvider(kind);
    const m = this.models(kind);
    return {
      kind,
      name: AI_PROVIDER_NAMES[kind],
      hasKey: !!row?.apiKeyEnc,
      lastTest: row?.lastTestAt ? { at: row.lastTestAt, ok: row.lastTestOk === true, error: row.lastTestError } : null,
      models: m.models,
      modelsAreDefaults: !m.live && m.models.length > 0,
      selectedModel: this.selectedModel(kind),
    };
  }

  async setKey(kind: AiProviderKind, rawKey: string): Promise<AiStateDto> {
    const key = normalizeApiKey(rawKey);
    if (!key) throw new AiError('bad_request', 'The key looks wrong (8-512 characters, no spaces).', false);
    const enc = await this.d.box.seal(key);
    this.d.repo.putKey(kind as AiKind, enc);
    this.modelCache.delete(kind);
    if (!this.d.settings.get('ai.provider')) this.d.settings.set('ai.provider', kind);
    this.changed();
    return this.state(false);
  }

  removeKey(kind: AiProviderKind): AiStateDto {
    this.d.repo.clearKey(kind as AiKind);
    this.modelCache.delete(kind);
    if (this.d.settings.get('ai.provider') === kind) this.d.settings.set('ai.provider', null);
    this.changed();
    return this.state(false);
  }

  setActive(kind: AiProviderKind | null): void {
    if (kind && !this.hasKey(kind)) throw new AiError('bad_request', 'Add an API key for this provider first.', false);
    this.d.settings.set('ai.provider', kind);
    this.changed();
  }

  setModel(kind: AiProviderKind, model: string): void {
    const cur = this.d.settings.get('ai.models');
    this.d.settings.set('ai.models', { ...cur, [kind]: model.slice(0, 200) });
    this.changed();
  }

  private async provider(kind: AiProviderKind) {
    const row = this.d.repo.getProvider(kind);
    if (!row?.apiKeyEnc) throw new AiError('auth', 'No API key is configured for this provider.', false);
    const key = await this.d.box.open(row.apiKeyEnc);
    return this.d.makeProvider(kind, key);
  }

  /** "Test connection": a cheap list-models call. Records the outcome; never throws for provider errors. */
  async testConnection(kind: AiProviderKind): Promise<{ ok: boolean; error: AiErrorDto | null; models: ModelInfoDto[] }> {
    try {
      const p = await this.provider(kind);
      const models = await p.listModels();
      this.modelCache.set(kind, { models, live: true });
      this.d.repo.recordTest(kind as AiKind, true, null);
      this.changed();
      return { ok: true, error: null, models };
    } catch (err) {
      const e = isAiError(err) ? err : new AiError('unknown', ERROR_TEXT.unknown, false);
      if (!isAiError(err)) this.d.log?.(`test connection failed for ${kind}`);
      this.d.repo.recordTest(kind as AiKind, false, e.message);
      this.changed();
      return { ok: false, error: e.dto(), models: this.models(kind).models };
    }
  }

  /** Background model-list fetch for providers whose list is not known yet (best effort). */
  warmModels(kind: AiProviderKind): void {
    if (this.modelCache.has(kind) || this.warming.has(kind) || !this.hasKey(kind)) return;
    this.warming.add(kind);
    void this.provider(kind)
      .then((p) => p.listModels())
      .then((models) => {
        this.modelCache.set(kind, { models, live: true });
        this.changed();
      })
      .catch(() => undefined)
      .finally(() => this.warming.delete(kind));
  }

  // ------------------------------------------------------------ conversations
  listConversations(ctx: Pick<SendContext, 'store'>): ConversationDto[] {
    return ctx.store.listConversations(100).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, pageUrl: c.pageUrl }));
  }

  openConversation(ctx: Pick<SendContext, 'store' | 'incognito'>, id: string): ConversationDetailDto | null {
    const c = ctx.store.getConversation(id);
    if (!c) return null;
    return { id: c.id, title: c.title, updatedAt: c.updatedAt, pageUrl: c.pageUrl, persisted: !ctx.incognito, messages: ctx.store.listMessages(id).map(toDto) };
  }

  deleteConversation(ctx: Pick<SendContext, 'store'>, id: string): void {
    for (const [rid, ac] of [...this.running]) if (rid.startsWith(`${id}:`)) ac.abort();
    ctx.store.deleteConversation(id);
    this.lastRequest.delete(id);
  }

  clearConversation(ctx: Pick<SendContext, 'store'>, id: string): void {
    ctx.store.clearMessages(id);
    this.lastRequest.delete(id);
  }

  cancel(requestId: string): boolean {
    const ac = this.running.get(requestId);
    if (!ac) return false;
    ac.abort();
    return true;
  }

  cancelAllFor(prefixes: string[]): void {
    for (const [rid, ac] of this.running) if (prefixes.some((p) => rid.startsWith(p))) ac.abort();
  }

  // ------------------------------------------------------------ chat
  /**
   * Starts a request and returns immediately with ids; progress arrives as events through `ctx.emit`.
   * Throws AiError for problems detected before anything is created (no provider / no model).
   */
  async send(ctx: SendContext, req: SendRequest, windowKey: string): Promise<SendResult> {
    const kind = this.activeProvider();
    if (!kind) throw new AiError('auth', 'No AI provider is configured. Add an API key in AI settings.', false);
    const model = this.selectedModel(kind);
    if (!model) throw new AiError('bad_request', 'Choose a model first (use Refresh models in the sidebar or AI settings).', false);
    const text = (req.text ?? '').trim().slice(0, 20_000);
    if ((req.action === 'chat' || req.action === 'ask-page') && !text) throw new AiError('bad_request', 'Type a message first.', false);

    const target = this.d.settings.get('translate.target');
    const conv =
      (req.conversationId ? ctx.store.getConversation(req.conversationId) : undefined) ??
      ctx.store.createConversation({ workspaceId: ctx.workspaceId, providerKind: kind, model, title: titleFor(req.action, text, target), pageUrl: null });
    const requestId = `${conv.id}:${newId()}`;
    const ac = new AbortController();
    this.running.set(requestId, ac);
    this.lastRequest.set(conv.id, { ...req, conversationId: conv.id });
    void this.run(ctx, { requestId, conversationId: conv.id, kind, model, req, text, target, ac, windowKey }).finally(() => this.running.delete(requestId));
    return { requestId, conversationId: conv.id };
  }

  private async run(
    ctx: SendContext,
    o: { requestId: string; conversationId: string; kind: AiProviderKind; model: string; req: SendRequest; text: string; target: string; ac: AbortController; windowKey: string },
  ): Promise<void> {
    const { store } = ctx;
    const scope = actionScope(o.req.action, o.req.includePage === true);
    const visible = visibleUserText(o.req.action, o.text, o.target);
    let userRow: AiMessageRow | undefined;
    let asstRow: AiMessageRow | undefined;
    let acc = '';
    let started = false;
    const finishError = (err: AiError): void => {
      const partial = acc;
      if (!userRow) userRow = store.addMessage({ conversationId: o.conversationId, role: 'user', content: visible, status: 'complete', errorCode: null, usedPageContext: false, contextBytes: null, model: null });
      if (!asstRow) asstRow = store.addMessage({ conversationId: o.conversationId, role: 'assistant', content: '', status: 'streaming', errorCode: null, usedPageContext: false, contextBytes: null, model: o.model });
      const status = err.kind === 'cancelled' ? 'cancelled' : 'error';
      store.updateMessage(asstRow.id, { content: partial, status, errorCode: JSON.stringify(err.dto()) });
      const msg = store.listMessages(o.conversationId).find((m) => m.id === asstRow?.id);
      if (msg) {
        if (!started) ctx.emit({ type: 'start', requestId: o.requestId, conversationId: o.conversationId, userMessage: toDto(userRow), assistantMessage: toDto({ ...asstRow, content: '', status: 'streaming' }) });
        ctx.emit({ type: 'end', requestId: o.requestId, message: toDto(msg) });
      }
      ctx.emit({ type: 'conversations', items: this.listConversations(ctx) });
    };

    try {
      // 1. page text (isolated world, text only)
      let page: PageForPrompt | null = null;
      let contextBytes: number | null = null;
      let origin = '';
      if (scope) {
        ctx.emit({ type: 'phase', requestId: o.requestId, phase: 'extracting' });
        const data = await ctx.readPage();
        if (o.ac.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
        if (!data) throw new AiError('bad_request', 'This page cannot be read (only normal web pages can be sent to DevAI).', false);
        const body = scope === 'selection' ? data.selection : data.text;
        if (!body.trim()) {
          throw new AiError('bad_request', scope === 'selection' ? 'Select some text on the page first.' : 'The page has no readable text.', false);
        }
        origin = data.origin;
        page = { origin: data.origin, url: data.url, title: data.title, text: body.slice(0, PAGE_TEXT_CAP), truncated: data.truncated || body.length > PAGE_TEXT_CAP };
        contextBytes = Buffer.byteLength(page.text, 'utf8');
        // 2. consent gate: nothing is sent without it
        ctx.emit({ type: 'phase', requestId: o.requestId, phase: 'awaiting-consent' });
        const ok = await this.d.consent.ensure({
          origin,
          provider: o.kind,
          providerName: AI_PROVIDER_NAMES[o.kind],
          scope,
          chars: page.text.length,
          incognito: ctx.incognito,
          ask: ctx.askConsent,
        });
        if (o.ac.signal.aborted) throw new AiError('cancelled', ERROR_TEXT.cancelled, false);
        if (!ok) throw new AiError('cancelled', `Not sent: you did not allow sending this page's text to ${AI_PROVIDER_NAMES[o.kind]}. Retry to be asked again.`, true);
      }

      // 3. persist the visible turn + an empty assistant message
      const history = buildHistory(store.listMessages(o.conversationId));
      userRow = store.addMessage({ conversationId: o.conversationId, role: 'user', content: visible, status: 'complete', errorCode: null, usedPageContext: !!page, contextBytes, model: null });
      asstRow = store.addMessage({ conversationId: o.conversationId, role: 'assistant', content: '', status: 'streaming', errorCode: null, usedPageContext: !!page, contextBytes, model: o.model });
      started = true;
      ctx.emit({ type: 'start', requestId: o.requestId, conversationId: o.conversationId, userMessage: toDto(userRow), assistantMessage: toDto(asstRow) });
      ctx.emit({ type: 'conversations', items: this.listConversations(ctx) });
      ctx.emit({ type: 'phase', requestId: o.requestId, phase: 'sending' });

      const turn: ChatTurn = { role: 'user', content: buildUserTurn({ action: o.req.action, text: o.text, page, scope, boundary: newBoundary(), target: o.target }) };
      const provider = await this.provider(o.kind);
      const result = await provider.streamChat({
        model: o.model,
        system: SYSTEM_PROMPT,
        messages: [...history, turn],
        signal: o.ac.signal,
        onText: (t) => {
          acc += t;
          ctx.emit({ type: 'delta', requestId: o.requestId, messageId: (asstRow as AiMessageRow).id, text: t });
        },
      });
      const final = asstRow;
      if (result.finish === 'refusal') {
        const cat = result.refusalCategory ? ` (category: ${result.refusalCategory})` : '';
        const err = new AiError('refusal', `The model declined to answer this request${cat}. Try rephrasing, or use a different model.`, false);
        store.updateMessage(final.id, { content: acc, status: 'error', errorCode: JSON.stringify(err.dto()) });
      } else {
        store.updateMessage(final.id, { content: acc, status: 'complete', errorCode: result.finish === 'max_tokens' ? 'max_tokens' : null });
      }
      const msg = store.listMessages(o.conversationId).find((m) => m.id === final.id);
      if (msg) ctx.emit({ type: 'end', requestId: o.requestId, message: toDto(msg) });
      ctx.emit({ type: 'conversations', items: this.listConversations(ctx) });
    } catch (err) {
      const e = isAiError(err) ? err : new AiError('unknown', ERROR_TEXT.unknown, false);
      if (!isAiError(err)) this.d.log?.(`chat failed: ${(err as Error)?.name ?? 'error'}`);
      finishError(e);
    }
  }

  /** One non-streaming-to-UI completion with the active provider (used by AI translation). No page context, no persistence. */
  async completeText(system: string, user: string, signal?: AbortSignal): Promise<string> {
    const kind = this.activeProvider();
    if (!kind) throw new AiError('auth', 'No AI provider is configured. Add an API key in AI settings.', false);
    const model = this.selectedModel(kind);
    if (!model) throw new AiError('bad_request', 'Choose a model first in AI settings.', false);
    const provider = await this.provider(kind);
    let acc = '';
    const r = await provider.streamChat({ model, system, messages: [{ role: 'user', content: user }], signal: signal ?? new AbortController().signal, onText: (t) => (acc += t) });
    if (r.finish === 'refusal') throw new AiError('refusal', ERROR_TEXT.refusal, false);
    if (r.finish === 'max_tokens') throw new AiError('unknown', 'The answer was cut off at the length limit; try a shorter selection.', false);
    return acc;
  }

  /** Name and consent key of the active provider (AI translation reports these). */
  activeInfo(): { kind: AiProviderKind; name: string } | null {
    const kind = this.activeProvider();
    return kind ? { kind, name: AI_PROVIDER_NAMES[kind] } : null;
  }

  /** Re-sends the last user turn of a conversation (after an error or cancel). */
  async retry(ctx: SendContext, conversationId: string, windowKey: string): Promise<SendResult> {
    const msgs = ctx.store.listMessages(conversationId);
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) throw new AiError('bad_request', 'Nothing to retry.', false);
    ctx.store.deleteMessagesFrom(conversationId, lastUser.seq);
    const prev = this.lastRequest.get(conversationId);
    const req: SendRequest = prev ?? { conversationId, action: 'chat', text: lastUser.content, includePage: lastUser.usedPageContext };
    return this.send(ctx, { ...req, conversationId }, windowKey);
  }
}

function titleFor(action: AiAction, text: string, target: string): string {
  const t = visibleUserText(action, text, target).replace(/\s+/g, ' ').trim();
  return (t || 'New conversation').slice(0, 60);
}

export function toDto(m: AiMessageRow): MessageDto {
  let error: AiErrorDto | null = null;
  if (m.errorCode && m.errorCode.startsWith('{')) {
    try {
      const j = JSON.parse(m.errorCode) as Partial<AiErrorDto>;
      if (j.kind && typeof j.message === 'string') error = { kind: j.kind, message: j.message, retryable: j.retryable === true };
    } catch {
      /* ignore */
    }
  }
  return {
    id: m.id,
    role: m.role === 'user' ? 'user' : m.role === 'error' ? 'error' : 'assistant',
    content: m.content,
    status: m.status,
    error,
    truncated: m.errorCode === 'max_tokens',
    usedPageContext: m.usedPageContext,
    createdAt: m.createdAt,
  };
}

/** Alternating user/assistant turns from stored messages (failed or empty assistant turns are dropped, adjacent users merged). */
export function buildHistory(rows: readonly AiMessageRow[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const m of rows.slice(-HISTORY_MAX)) {
    if (m.role === 'user') {
      const content = m.content.slice(0, TURN_MAX_CHARS);
      const last = turns[turns.length - 1];
      if (last?.role === 'user') last.content += `\n\n${content}`;
      else turns.push({ role: 'user', content });
    } else if (m.role === 'assistant' && m.status === 'complete' && m.content) {
      turns.push({ role: 'assistant', content: m.content.slice(0, TURN_MAX_CHARS) });
    }
  }
  while (turns[0]?.role === 'assistant') turns.shift();
  // The new user turn is appended by the caller; a trailing user turn here would be merged by the provider-agnostic caller.
  const last = turns[turns.length - 1];
  if (last?.role === 'user') turns.pop();
  return turns;
}
