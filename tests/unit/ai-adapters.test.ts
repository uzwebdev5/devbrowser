import { describe, expect, it } from 'vitest';
import { AnthropicProvider, ANTHROPIC_DEFAULT_MODELS, supportsAdaptiveThinking, supportsEffort } from '../../electron/main/ai/anthropic-provider';
import { AiError } from '../../electron/main/ai/errors';
import { GeminiProvider } from '../../electron/main/ai/gemini-provider';
import { OpenAiProvider } from '../../electron/main/ai/openai-provider';
import type { ChatParams } from '../../electron/main/ai/provider';
import { readSse } from '../../electron/main/ai/sse';
import { hangingSse, jsonResponse, recorder, sseResponse } from '../helpers/http';

const params = (over: Partial<ChatParams> = {}): ChatParams & { got: string[] } => {
  const got: string[] = [];
  return { model: 'claude-opus-5-5', system: 'SYS', messages: [{ role: 'user', content: 'hello' }], signal: new AbortController().signal, onText: (t) => got.push(t), got, ...over };
};

const anthropicStream = (text: string[], stop: { stop_reason: string; stop_details?: unknown } = { stop_reason: 'end_turn' }): { event: string; data: unknown }[] => [
  { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-5', stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } } },
  { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
  ...text.map((t) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } })),
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
  { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stop.stop_reason, stop_sequence: null, stop_details: stop.stop_details ?? null }, usage: { output_tokens: 9 } } },
  { event: 'message_stop', data: { type: 'message_stop' } },
];

const anthropicErr = (status: number, type: string): Response => jsonResponse({ type: 'error', error: { type, message: `msg for ${type}` } }, status);

describe('SSE reader', () => {
  it('reassembles events split across arbitrary chunks, joins multi-line data, ignores comments', async () => {
    const res = sseResponse(['one', 'two\nthree'], 3);
    const out: string[] = [];
    for await (const d of readSse(res.body as ReadableStream<Uint8Array>)) out.push(d);
    expect(out).toEqual(['one', 'two\nthree']);
  });
});

describe('Anthropic adapter (official SDK, mocked HTTP)', () => {
  const make = (r: ReturnType<typeof recorder>): AnthropicProvider => new AnthropicProvider({ apiKey: 'sk-ant-test-key', baseURL: 'http://mock.local', fetch: r.fetch, maxRetries: 0 });

  it('builds the exact request: streaming, adaptive thinking, effort medium, system field, no sampling params, no prefill', async () => {
    const r = recorder(() => sseResponse(anthropicStream(['Hel', 'lo ', 'world'])));
    const p = params({ messages: [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'q2' }] });
    const res = await make(r).streamChat(p);
    expect(res.finish).toBe('complete');
    expect(p.got.join('')).toBe('Hello world');
    const c = r.calls[0];
    expect(c?.url).toBe('http://mock.local/v1/messages');
    expect(c?.headers['authorization']).toBe('Bearer sk-ant-test-key'); // how SDK 1.22 transmits an explicit apiKey
    expect(c?.headers['anthropic-version']).toBeTruthy();
    const b = c?.body as Record<string, unknown>;
    expect(b['model']).toBe('claude-opus-5-5');
    expect(b['stream']).toBe(true);
    expect(b['max_tokens']).toBe(16000);
    expect(b['system']).toBe('SYS');
    expect(b['thinking']).toEqual({ type: 'adaptive' });
    expect(b['output_config']).toEqual({ effort: 'medium' });
    for (const k of ['temperature', 'top_p', 'top_k', 'tools']) expect(b).not.toHaveProperty(k);
    expect(JSON.stringify(b)).not.toMatch(/budget_tokens|"disabled"/);
    const msgs = b['messages'] as { role: string }[];
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']); // ends with a user turn: no assistant prefill
  });

  it('only sends thinking / effort to models that accept them', () => {
    expect(supportsAdaptiveThinking('claude-opus-5-5')).toBe(true);
    expect(supportsAdaptiveThinking('claude-sonnet-5-5')).toBe(true);
    expect(supportsAdaptiveThinking('claude-haiku-5-5')).toBe(true);
    expect(supportsEffort('claude-haiku-5-5')).toBe(false);
    expect(supportsEffort('claude-sonnet-5-5')).toBe(true);
    expect(supportsAdaptiveThinking('claude-3-haiku')).toBe(false);
    expect(supportsAdaptiveThinking('claude-opus-4-7')).toBe(true);
    expect(supportsAdaptiveThinking('claude-sonnet-4-5')).toBe(false);
  });

  it('omits output_config for haiku and thinking for old models', async () => {
    const r = recorder(() => sseResponse(anthropicStream(['x'])));
    await make(r).streamChat(params({ model: 'claude-haiku-5-5' }));
    const b = r.calls[0]?.body as Record<string, unknown>;
    expect(b['thinking']).toEqual({ type: 'adaptive' });
    expect(b).not.toHaveProperty('output_config');
    const r2 = recorder(() => sseResponse(anthropicStream(['x'])));
    await make(r2).streamChat(params({ model: 'claude-3-haiku-20240307' }));
    expect(r2.calls[0]?.body).not.toHaveProperty('thinking');
  });

  it('uses exactly the three documented default model ids', () => {
    expect(ANTHROPIC_DEFAULT_MODELS.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  });

  it('checks stop_reason: refusal (with category) and max_tokens', async () => {
    const r = recorder(() => sseResponse(anthropicStream(['partial'], { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'x' } })));
    const p = params();
    expect(await make(r).streamChat(p)).toEqual({ finish: 'refusal', refusalCategory: 'cyber' });
    expect(p.got.join('')).toBe('partial');
    const r2 = recorder(() => sseResponse(anthropicStream(['cut'], { stop_reason: 'max_tokens' })));
    expect((await make(r2).streamChat(params())).finish).toBe('max_tokens');
  });

  it('lists models from client.models.list()', async () => {
    const r = recorder(() => jsonResponse({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z', type: 'model' }], has_more: false, first_id: 'a', last_id: 'a' }));
    expect(await make(r).listModels()).toEqual([{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]);
    expect(r.calls[0]?.url).toContain('/v1/models');
  });

  it.each([
    [401, 'authentication_error', 'auth', false],
    [403, 'permission_error', 'auth', false],
    [429, 'rate_limit_error', 'rate_limit', true],
    [529, 'overloaded_error', 'overloaded', true],
    [503, 'api_error', 'overloaded', true],
    [500, 'api_error', 'unknown', true],
    [400, 'invalid_request_error', 'bad_request', false],
    [404, 'not_found_error', 'bad_request', false],
  ])('maps HTTP %i (%s) to %s (retryable=%s) through SDK error classes', async (status, type, kind, retryable) => {
    const r = recorder(() => anthropicErr(status, type));
    const err = await make(r).streamChat(params()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).kind).toBe(kind);
    expect((err as AiError).retryable).toBe(retryable);
    expect((err as AiError).message).not.toContain('sk-ant-test-key');
  });

  it('maps a transport failure to network and an abort to cancelled', async () => {
    const down = recorder(() => {
      throw new TypeError('fetch failed');
    });
    const e1 = await make(down).streamChat(params()).catch((e: unknown) => e);
    expect((e1 as AiError).kind).toBe('network');
    expect((e1 as AiError).retryable).toBe(true);

    const ac = new AbortController();
    const hang = recorder((_c, init) => hangingSse(`event: message_start\ndata: ${JSON.stringify(anthropicStream([])[0]?.data)}\n\n`, init.signal));
    const p = params({ signal: ac.signal, onText: () => undefined });
    const pending = make(hang).streamChat(p).catch((e: unknown) => e);
    setTimeout(() => ac.abort(), 30);
    const e2 = await pending;
    expect((e2 as AiError).kind).toBe('cancelled');
    expect((e2 as AiError).retryable).toBe(false);
  });
});

describe('OpenAI adapter (REST, mocked HTTP; NOT verified against the live API)', () => {
  const make = (r: ReturnType<typeof recorder>): OpenAiProvider => new OpenAiProvider({ apiKey: 'sk-openai-test', baseURL: 'http://mock.local/v1', fetch: r.fetch });
  const chunk = (content: string | null, finish: string | null = null, extra: Record<string, unknown> = {}) => ({ data: { id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(content !== null ? { content } : {}), ...extra }, finish_reason: finish }] } });

  it('builds the request and parses the stream', async () => {
    const r = recorder(() => sseResponse([chunk('Hi '), chunk('there'), chunk(null, 'stop'), '[DONE]' as never]));
    const p = params({ model: 'gpt-x' });
    const res = await make(r).streamChat(p);
    expect(res.finish).toBe('complete');
    expect(p.got.join('')).toBe('Hi there');
    const c = r.calls[0];
    expect(c?.url).toBe('http://mock.local/v1/chat/completions');
    expect(c?.headers['authorization']).toBe('Bearer sk-openai-test');
    const b = c?.body as { model: string; stream: boolean; messages: { role: string; content: string }[] };
    expect(b.stream).toBe(true);
    expect(b.model).toBe('gpt-x');
    expect(b.messages[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(b.messages[1]).toEqual({ role: 'user', content: 'hello' });
  });

  it('maps finish_reason length -> max_tokens, content_filter and refusal deltas -> refusal', async () => {
    expect((await make(recorder(() => sseResponse([chunk('a', 'length')]))).streamChat(params())).finish).toBe('max_tokens');
    expect((await make(recorder(() => sseResponse([chunk('a', 'content_filter')]))).streamChat(params())).finish).toBe('refusal');
    const ref = recorder(() => sseResponse([chunk(null, null, { refusal: 'I cannot' }), chunk(null, 'stop')]));
    expect((await make(ref).streamChat(params())).finish).toBe('refusal');
  });

  it('lists only chat-capable models from /models (no invented ids) and returns [] when none', async () => {
    const r = recorder(() => jsonResponse({ data: [{ id: 'gpt-b' }, { id: 'text-embedding-3-small' }, { id: 'whisper-1' }, { id: 'gpt-a' }] }));
    expect((await make(r).listModels()).map((m) => m.id)).toEqual(['gpt-a', 'gpt-b']);
    expect(await make(recorder(() => jsonResponse({ data: [] }))).listModels()).toEqual([]);
  });

  it.each([
    [401, 'auth', false],
    [429, 'rate_limit', true],
    [503, 'overloaded', true],
    [500, 'unknown', true],
    [400, 'bad_request', false],
  ])('maps HTTP %i to %s', async (status, kind, retryable) => {
    const r = recorder(() => jsonResponse({ error: { message: 'Incorrect API key provided: sk-openai-test' } }, status));
    const err = (await make(r).streamChat(params()).catch((e: unknown) => e)) as AiError;
    expect(err.kind).toBe(kind);
    expect(err.retryable).toBe(retryable);
    if (status === 401) expect(err.message).not.toContain('sk-openai-test'); // auth bodies can echo key fragments: never shown
  });

  it('detects a cut-off stream, malformed data, network failure and abort', async () => {
    const cut = (await make(recorder(() => sseResponse([chunk('partial')]))).streamChat(params()).catch((e: unknown) => e)) as AiError;
    expect(cut.kind).toBe('network');
    const bad = (await make(recorder(() => sseResponse(['{not json'] as never))).streamChat(params()).catch((e: unknown) => e)) as AiError;
    expect(bad.kind).toBe('unknown');
    const down = (await make(recorder(() => { throw new TypeError('x'); })).streamChat(params()).catch((e: unknown) => e)) as AiError;
    expect(down.kind).toBe('network');
    const ac = new AbortController();
    const hang = recorder((_c, init) => hangingSse(`data: ${JSON.stringify(chunk('a').data)}\n\n`, init.signal));
    const pending = make(hang).streamChat(params({ signal: ac.signal })).catch((e: unknown) => e);
    setTimeout(() => ac.abort(), 30);
    expect(((await pending) as AiError).kind).toBe('cancelled');
  });
});

describe('Gemini adapter (REST, mocked HTTP; NOT verified against the live API)', () => {
  const make = (r: ReturnType<typeof recorder>): GeminiProvider => new GeminiProvider({ apiKey: 'AIza-test-key', baseURL: 'http://mock.local/v1beta', fetch: r.fetch });
  const chunk = (text: string, finish?: string) => ({ data: { candidates: [{ content: { role: 'model', parts: [{ text }] }, ...(finish ? { finishReason: finish } : {}) }] } });

  it('builds the request (key in a header, systemInstruction, model/user roles) and parses the stream', async () => {
    const r = recorder(() => sseResponse([chunk('Sal'), chunk('om', 'STOP')]));
    const p = params({ model: 'gemini-x', messages: [{ role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }, { role: 'user', content: 'u2' }] });
    expect((await make(r).streamChat(p)).finish).toBe('complete');
    expect(p.got.join('')).toBe('Salom');
    const c = r.calls[0];
    expect(c?.url).toBe('http://mock.local/v1beta/models/gemini-x:streamGenerateContent?alt=sse');
    expect(c?.url).not.toContain('AIza-test-key');
    expect(c?.headers['x-goog-api-key']).toBe('AIza-test-key');
    const b = c?.body as { systemInstruction: { parts: { text: string }[] }; contents: { role: string }[] };
    expect(b.systemInstruction.parts[0]?.text).toBe('SYS');
    expect(b.contents.map((x) => x.role)).toEqual(['user', 'model', 'user']);
  });

  it('maps MAX_TOKENS, SAFETY and blocked prompts', async () => {
    expect((await make(recorder(() => sseResponse([chunk('a', 'MAX_TOKENS')]))).streamChat(params())).finish).toBe('max_tokens');
    expect((await make(recorder(() => sseResponse([chunk('a', 'SAFETY')]))).streamChat(params())).finish).toBe('refusal');
    expect((await make(recorder(() => sseResponse([{ data: { promptFeedback: { blockReason: 'SAFETY' } } }]))).streamChat(params())).finish).toBe('refusal');
  });

  it('lists generateContent models only, strips the models/ prefix; empty list is empty', async () => {
    const r = recorder(() =>
      jsonResponse({ models: [{ name: 'models/gemini-a', displayName: 'Gemini A', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }),
    );
    expect(await make(r).listModels()).toEqual([{ id: 'gemini-a', label: 'Gemini A' }]);
    expect(await make(recorder(() => jsonResponse({}))).listModels()).toEqual([]);
  });

  it.each([
    [403, 'auth'],
    [429, 'rate_limit'],
    [503, 'overloaded'],
    [500, 'unknown'],
    [400, 'bad_request'],
  ])('maps HTTP %i to %s', async (status, kind) => {
    const r = recorder(() => jsonResponse({ error: { code: status, message: 'API key not valid', status: 'X' } }, status));
    expect(((await make(r).streamChat(params()).catch((e: unknown) => e)) as AiError).kind).toBe(kind);
  });
});
