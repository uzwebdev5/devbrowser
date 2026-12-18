import { AlertTriangle, Check, Copy, History, Plus, RefreshCw, Send, Settings, Sparkles, Square, Trash2, X } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AiPageInfo } from '../../shared/ipc/api';
import type { AiAction, AiErrorDto, AiEvent, AiStateDto, ConversationDto, MessageDto, ProviderStatusDto } from '../../shared/ai/types';
import '../styles/index.css';
import { Markdown } from './Markdown';

const api = window.devbrowserAi;
const clean = (e: unknown): string => (e instanceof Error ? e.message.replace(/^[A-Z_]+:\s*/, '') : 'Something went wrong.');

const PHASE_TEXT: Record<string, string> = { extracting: 'Reading the page…', 'awaiting-consent': 'Waiting for your permission…', sending: 'Thinking…' };

function Bubble({ m, onLink, onRetry, canRetry }: { m: MessageDto; onLink: (h: string) => void; onRetry: () => void; canRetry: boolean }) {
  const [copied, setCopied] = useState(false);
  if (m.role === 'user') {
    return (
      <div className="ml-6 rounded-xl bg-primary/15 px-3 py-2 text-[13px]" data-testid="msg-user">
        <div className="whitespace-pre-wrap break-words">{m.content}</div>
        {m.usedPageContext && <div className="mt-1 text-[11px] text-muted">Page text was attached</div>}
      </div>
    );
  }
  const err: AiErrorDto | null = m.error;
  return (
    <div className="mr-2 rounded-xl border border-line bg-elevated px-3 py-2" data-testid="msg-assistant" data-status={m.status} data-error={err?.kind ?? ''}>
      {m.content ? <Markdown text={m.content} onLink={onLink} /> : m.status === 'streaming' ? <span className="text-[12px] text-muted">…</span> : null}
      {m.status === 'streaming' && m.content && <span className="inline-block animate-pulse text-primary">▍</span>}
      {m.truncated && <p className="mt-1 text-[12px] text-warn">The answer was cut off at the length limit.</p>}
      {m.status === 'cancelled' && !err && <p className="mt-1 text-[12px] text-muted">Stopped.</p>}
      {err && (
        <div className={`mt-2 flex items-start gap-2 rounded-lg border px-2 py-1.5 text-[12px] ${err.kind === 'cancelled' ? 'border-line text-muted' : 'border-danger text-danger'}`} data-testid="msg-error">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{err.message}</span>
        </div>
      )}
      {m.status !== 'streaming' && (
        <div className="mt-1.5 flex gap-2">
          {m.content && (
            <button
              type="button"
              className="flex items-center gap-1 text-[11px] text-muted hover:text-fg"
              data-testid="msg-copy"
              onClick={() => {
                void api.copy(m.content).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {canRetry && (err || m.status === 'cancelled') && (
            <button type="button" className="flex items-center gap-1 text-[11px] text-primary hover:underline" data-testid="msg-retry" onClick={onRetry}>
              <RefreshCw size={12} />
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Sidebar() {
  const [state, setState] = useState<AiStateDto | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [convs, setConvs] = useState<ConversationDto[]>([]);
  const [convId, setConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [persisted, setPersisted] = useState(true);
  const [input, setInput] = useState('');
  const [includePage, setIncludePage] = useState(false);
  const [askMode, setAskMode] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phase, setPhase] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const [info, setInfo] = useState<AiPageInfo>({ readable: false, host: null, selectionChars: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const reqRef = useRef<string | null>(null);
  const doneRef = useRef(new Set<string>());
  const convRef = useRef<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  convRef.current = convId;

  const refreshState = useCallback(() => {
    api.state().then(
      (s) => {
        setState(s);
        document.documentElement.toggleAttribute('data-incognito', s.incognito);
        setStateError(null);
      },
      (e: unknown) => setStateError(clean(e)),
    );
  }, []);
  const refreshConvs = useCallback(() => void api.conversations().then(setConvs, () => undefined), []);
  const refreshInfo = useCallback(() => void api.pageInfo().then(setInfo, () => undefined), []);

  useEffect(() => {
    refreshState();
    refreshConvs();
    refreshInfo();
    const t = setInterval(refreshInfo, 3000);
    window.addEventListener('focus', refreshInfo);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refreshInfo);
    };
  }, [refreshState, refreshConvs, refreshInfo]);

  useEffect(() => {
    return api.on('ai:event', (e: AiEvent) => {
      switch (e.type) {
        case 'state':
          refreshState();
          break;
        case 'conversations':
          setConvs(e.items);
          break;
        case 'phase':
          if (e.requestId === reqRef.current) setPhase(e.phase);
          break;
        case 'start':
          // Events can arrive before the send() promise resolves, so the first one claims the request id.
          if (reqRef.current !== null && e.requestId !== reqRef.current) return;
          reqRef.current = e.requestId;
          setRequestId(e.requestId);
          setConvId(e.conversationId);
          setMessages((prev) => [...prev, e.userMessage, e.assistantMessage]);
          break;
        case 'delta':
          if (e.requestId !== reqRef.current) return;
          setMessages((prev) => prev.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.text } : m)));
          break;
        case 'end':
          if (e.requestId !== reqRef.current) return;
          setMessages((prev) => prev.map((m) => (m.id === e.message.id ? e.message : m)));
          doneRef.current.add(e.requestId);
          reqRef.current = null;
          setRequestId(null);
          setPhase(null);
          break;
      }
    });
  }, [refreshState]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, phase]);

  const provider: ProviderStatusDto | undefined = state?.providers.find((p) => p.kind === state.activeProvider);
  const busy = requestId !== null;

  const run = (action: AiAction, text?: string, withPage?: boolean): void => {
    if (busy) return;
    setNotice(null);
    setPhase(action === 'chat' && !withPage ? 'sending' : 'extracting');
    api.send({ ...(convRef.current ? { conversationId: convRef.current } : {}), action, ...(text !== undefined ? { text } : {}), ...(withPage ? { includePage: true } : {}) }).then(
      (r) => {
        if (doneRef.current.has(r.requestId)) return; // already finished before the reply arrived
        reqRef.current = r.requestId;
        setRequestId(r.requestId);
      },
      (e: unknown) => {
        setPhase(null);
        setNotice(clean(e));
      },
    );
  };

  const submit = (): void => {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    if (askMode) run('ask-page', text);
    else run('chat', text, includePage);
  };

  const newChat = (): void => {
    setConvId(null);
    setMessages([]);
    setShowList(false);
    setNotice(null);
  };
  const openConv = (id: string): void => {
    api.open(id).then((d) => {
      if (!d) return;
      setConvId(d.id);
      setMessages(d.messages);
      setPersisted(d.persisted);
      setShowList(false);
    }, () => undefined);
  };
  const retry = (): void => {
    if (!convId || busy) return;
    setMessages((prev) => {
      const i = [...prev].reverse().findIndex((m) => m.role === 'user');
      return i < 0 ? prev : prev.slice(0, prev.length - 1 - i);
    });
    setPhase('sending');
    api.retry(convId).then(
      (r) => {
        if (doneRef.current.has(r.requestId)) return; // already finished before the reply arrived
        reqRef.current = r.requestId;
        setRequestId(r.requestId);
      },
      (e: unknown) => {
        setPhase(null);
        setNotice(clean(e));
      },
    );
  };

  const onLink = (href: string): void => void api.openLink(href).catch((e: unknown) => setNotice(clean(e)));
  const pageDisabled = !info.readable || busy;
  const selDisabled = pageDisabled || info.selectionChars === 0;

  return (
    <div className="flex h-full flex-col bg-surface text-fg" data-testid="ai-sidebar">
      <div className="flex items-center gap-1 border-b border-line px-3 py-2">
        <Sparkles size={16} className="text-primary" />
        <span className="flex-1 text-[14px] font-semibold">DevAI</span>
        <button type="button" className="rounded p-1.5 hover:bg-hover" title="New conversation" aria-label="New conversation" data-testid="ai-new" onClick={newChat}>
          <Plus size={15} />
        </button>
        <button type="button" className="rounded p-1.5 hover:bg-hover" title="Conversations" aria-label="Conversations" data-testid="ai-history" onClick={() => setShowList((v) => !v)}>
          <History size={15} />
        </button>
        <button type="button" className="rounded p-1.5 hover:bg-hover" title="AI settings" aria-label="AI settings" onClick={() => void api.openSettings()}>
          <Settings size={15} />
        </button>
        <button type="button" className="rounded p-1.5 hover:bg-hover" title="Close" aria-label="Close sidebar" data-testid="ai-close" onClick={() => void api.close()}>
          <X size={15} />
        </button>
      </div>

      {stateError && <p className="m-3 rounded-lg border border-danger px-3 py-2 text-[12px] text-danger">{stateError}</p>}

      {state && !provider ? (
        <div className="m-4 rounded-xl border border-line bg-elevated p-4 text-[13px]" data-testid="ai-setup">
          <h2 className="mb-1 text-[14px] font-semibold">DevAI is not set up</h2>
          <p className="mb-3 text-muted">Add an API key for OpenAI, Anthropic or Google Gemini. Your key is stored encrypted on this computer. Requests are billed by the provider.</p>
          {!state.keyStoreAvailable && <p className="mb-3 text-[12px] text-warn">This computer has no operating system key store available, so keys cannot be saved securely.</p>}
          <button type="button" className="h-8 rounded-lg bg-primary px-3 text-[13px] text-white" data-testid="ai-open-settings" onClick={() => void api.openSettings()}>
            Open AI settings
          </button>
        </div>
      ) : state && provider ? (
        <>
          {state.incognito && <p className="mx-3 mt-2 rounded-lg border border-line px-2 py-1 text-[11px] text-muted">Private window: conversations are not saved and consent is never remembered.</p>}
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12px]">
            <select
              className="h-7 min-w-0 rounded-lg border border-line bg-elevated px-1 text-[12px]"
              aria-label="Provider"
              data-testid="ai-provider"
              value={provider.kind}
              onChange={(e) => void api.setProvider(e.target.value as ProviderStatusDto['kind']).then(refreshState, (er: unknown) => setNotice(clean(er)))}
            >
              {state.providers.filter((p) => p.hasKey).map((p) => (
                <option key={p.kind} value={p.kind}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-elevated px-1 text-[12px]"
              aria-label="Model"
              data-testid="ai-model"
              value={provider.selectedModel ?? ''}
              onChange={(e) => void api.setModel(provider.kind, e.target.value).then(refreshState)}
            >
              {provider.models.length === 0 && <option value="">No models loaded</option>}
              {provider.selectedModel === null && provider.models.length > 0 && <option value="">Choose a model…</option>}
              {provider.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <button type="button" className="rounded p-1.5 hover:bg-hover" title="Refresh models" aria-label="Refresh models" data-testid="ai-refresh-models" onClick={() => void api.refreshModels(provider.kind).then(refreshState)}>
              <RefreshCw size={13} />
            </button>
          </div>

          {showList ? (
            <div className="min-h-0 flex-1 overflow-auto p-2" data-testid="ai-conversations">
              {convs.length === 0 && <p className="p-3 text-[12px] text-muted">No conversations yet.</p>}
              {convs.map((c) => (
                <div key={c.id} className="group flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-hover" data-testid="ai-conversation">
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px]" onClick={() => openConv(c.id)}>
                    {c.title}
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-muted hover:text-danger"
                    title="Delete conversation"
                    aria-label={`Delete ${c.title}`}
                    onClick={() =>
                      void api.delete(c.id).then(() => {
                        if (c.id === convId) newChat();
                        refreshConvs();
                      })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2" data-testid="ai-actions">
                <Chip label="Summarize page" disabled={pageDisabled} onClick={() => run('summarize')} id="summarize" />
                <Chip label="Ask about page" disabled={pageDisabled} onClick={() => setAskMode((v) => !v)} id="ask" active={askMode} />
                <Chip label="Analyze selection" disabled={selDisabled} onClick={() => run('analyze-selection', input.trim())} id="analyze" />
                <Chip label="Explain code" disabled={selDisabled} onClick={() => run('explain-code', input.trim())} id="explain" />
                <Chip label="Extract JSON" disabled={pageDisabled} onClick={() => run('extract-json', input.trim())} id="extract" />
                <Chip label="Translate selection" disabled={selDisabled} onClick={() => run('translate-selection')} id="translate" />
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3" data-testid="ai-messages">
                {messages.length === 0 && (
                  <p className="text-[12px] text-muted">
                    Ask anything, or use a page action above.{info.readable ? ` Current page: ${info.host}.` : ' Page actions work on normal web pages.'} Page text is only sent after you allow it.
                  </p>
                )}
                {messages.map((m, i) => (
                  <Bubble key={m.id} m={m} onLink={onLink} onRetry={retry} canRetry={!busy && i === messages.length - 1} />
                ))}
                {phase && (
                  <p className="text-[12px] text-muted" data-testid="ai-phase">
                    {PHASE_TEXT[phase] ?? phase}
                  </p>
                )}
                <div ref={endRef} />
              </div>
              {notice && (
                <p className="mx-3 mb-1 rounded-lg border border-danger px-2 py-1 text-[12px] text-danger" data-testid="ai-notice">
                  {notice}
                </p>
              )}
              <div className="border-t border-line p-3">
                {!askMode && (
                  <label className="mb-1.5 flex items-center gap-2 text-[12px] text-muted">
                    <input type="checkbox" checked={includePage} disabled={!info.readable} onChange={(e) => setIncludePage(e.target.checked)} data-testid="ai-include-page" />
                    Include this page in my question
                  </label>
                )}
                <div className="flex items-end gap-2">
                  <textarea
                    className="max-h-32 min-h-[36px] flex-1 resize-none rounded-lg border border-line bg-elevated px-2 py-1.5 text-[13px] outline-none focus:border-primary"
                    placeholder={askMode ? 'Ask a question about this page…' : 'Message DevAI…'}
                    rows={2}
                    value={input}
                    data-testid="ai-input"
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        submit();
                      }
                    }}
                  />
                  {busy ? (
                    <button type="button" className="flex h-9 w-9 items-center justify-center rounded-lg border border-danger text-danger" aria-label="Stop" title="Stop" data-testid="ai-stop" onClick={() => requestId && void api.cancel(requestId)}>
                      <Square size={14} />
                    </button>
                  ) : (
                    <button type="button" className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-white disabled:opacity-40" aria-label="Send" title="Send" data-testid="ai-send" disabled={!input.trim()} onClick={submit}>
                      <Send size={14} />
                    </button>
                  )}
                </div>
                {!persisted && <p className="mt-1 text-[11px] text-muted">This conversation is not saved.</p>}
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

function Chip({ label, onClick, disabled, id, active }: { label: string; onClick: () => void; disabled: boolean; id: string; active?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-testid={`ai-action-${id}`}
      className={`rounded-full border px-2.5 py-1 text-[12px] hover:bg-hover disabled:cursor-default disabled:opacity-40 ${active ? 'border-primary text-primary' : 'border-line'}`}
    >
      {label}
    </button>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Sidebar />
  </StrictMode>,
);
