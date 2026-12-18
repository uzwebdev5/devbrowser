import { useState, type ReactNode } from 'react';
import { LANGUAGE_NAMES, TRANSLATE_LANGUAGES, type AiProviderKind, type AiStateDto, type ProviderStatusDto, type TranslateLanguage, type TranslateProviderId, type TranslateSettingsDto } from '../../../shared/ai/types';
import { Btn, ErrorNote, cleanError, inputClass, useLoader } from '../common/ui';

const ai = window.devbrowserPage.ai;
const tr = window.devbrowserPage.translate;

const POLICY: Record<AiProviderKind, string> = {
  openai: 'Billed by OpenAI to your account.',
  anthropic: 'Billed by Anthropic to your account.',
  gemini: 'Billed (or free-tier limited) by Google to your project.',
};

function ProviderCard({ p, active, keyStore, onChange }: { p: ProviderStatusDto; active: boolean; keyStore: boolean; onChange: (s: AiStateDto) => void }) {
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown): void => setMsg({ ok: false, text: cleanError(e) });
  return (
    <div className="mb-4 rounded-xl border border-line bg-surface p-4 text-[13px]" data-testid="ai-provider-card" data-kind={p.kind}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex-1 text-[14px] font-semibold">
          {p.name}
          {active && <span className="ml-2 rounded-full bg-primary/20 px-2 py-0.5 text-[11px] text-primary">Used by DevAI</span>}
        </h3>
        <span className="text-[12px] text-muted" data-testid="ai-key-status">
          {p.hasKey ? 'Key saved (encrypted)' : 'No key'}
        </span>
      </div>
      <p className="mb-2 text-[12px] text-muted">{POLICY[p.kind]} The key is encrypted with this computer's OS key store and is never shown again.</p>
      {!p.hasKey ? (
        <div className="flex gap-2">
          <input type="password" autoComplete="off" spellCheck={false} placeholder="Paste API key" aria-label={`${p.name} API key`} className={`${inputClass} min-w-0 flex-1`} value={key} onChange={(e) => setKey(e.target.value)} data-testid="ai-key-input" />
          <Btn
            disabled={!key.trim() || busy || !keyStore}
            data-testid="ai-key-save"
            onClick={() => {
              setBusy(true);
              ai.setKey(p.kind, key).then(
                (s) => {
                  setKey('');
                  setMsg({ ok: true, text: 'Key saved. Use Test connection to check it.' });
                  onChange(s);
                },
                fail,
              ).finally(() => setBusy(false));
            }}
          >
            Save key
          </Btn>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Btn
            disabled={busy}
            data-testid="ai-test"
            onClick={() => {
              setBusy(true);
              setMsg({ ok: true, text: 'Testing…' });
              ai.test(p.kind).then(
                (r) => {
                  setMsg(r.ok ? { ok: true, text: `Connection works. ${r.models.length} model(s) available.` } : { ok: false, text: r.error?.message ?? 'The test failed.' });
                  onChange(r.state);
                },
                fail,
              ).finally(() => setBusy(false));
            }}
          >
            Test connection
          </Btn>
          {!active && (
            <Btn data-testid="ai-use" onClick={() => ai.setActive(p.kind).then(onChange, fail)}>
              Use for DevAI
            </Btn>
          )}
          <Btn danger data-testid="ai-key-remove" onClick={() => ai.removeKey(p.kind).then((s) => { setMsg(null); onChange(s); }, fail)}>
            Remove key
          </Btn>
          {p.models.length > 0 && (
            <select className={inputClass} aria-label={`${p.name} model`} value={p.selectedModel ?? ''} onChange={(e) => ai.setModel(p.kind, e.target.value).then(onChange, fail)}>
              {p.selectedModel === null && <option value="">Choose a model…</option>}
              {p.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {p.hasKey && p.models.length === 0 && <p className="mt-2 text-[12px] text-muted">No model list yet. Use Test connection to load the provider's models.</p>}
      {p.modelsAreDefaults && <p className="mt-2 text-[12px] text-muted">These are built-in defaults; Test connection loads the live list.</p>}
      {p.lastTest && !msg && (
        <p className={`mt-2 text-[12px] ${p.lastTest.ok ? 'text-ok' : 'text-danger'}`}>
          Last test: {p.lastTest.ok ? 'OK' : (p.lastTest.error ?? 'failed')} ({new Date(p.lastTest.at).toLocaleString()})
        </p>
      )}
      {msg && (
        <p className={`mt-2 text-[12px] ${msg.ok ? 'text-muted' : 'text-danger'}`} data-testid="ai-test-result" data-ok={msg.ok ? 'true' : 'false'}>
          {msg.text}
        </p>
      )}
    </div>
  );
}

function AiProviders() {
  const { data, error, reload } = useLoader(() => ai.get());
  const [local, setLocal] = useState<AiStateDto | null>(null);
  const state = local ?? data?.state ?? null;
  const set = (s: AiStateDto): void => {
    setLocal(s);
    reload();
  };
  return (
    <section>
      <ErrorNote message={error} />
      {state && (
        <>
          {!state.keyStoreAvailable && (
            <p className="mb-3 rounded-lg border border-warn px-3 py-2 text-[13px] text-warn" data-testid="no-keystore">
              This computer has no operating system key store available, so API keys cannot be stored securely and cannot be saved. On Windows this uses DPAPI.
            </p>
          )}
          <p className="mb-3 text-[13px] text-muted">
            Add a key for the provider(s) you want. Page text and your questions are sent to the provider only after you allow it for the site. The model has no tools: it cannot browse, click or fill forms. Costs are billed by the provider. A local (on-device) provider is on the roadmap and is not available yet.
          </p>
          {state.providers.map((p) => (
            <ProviderCard key={p.kind} p={p} active={state.activeProvider === p.kind} keyStore={state.keyStoreAvailable} onChange={set} />
          ))}
          <div className="mb-6 rounded-xl border border-line bg-surface p-4 text-[13px]" data-testid="consents">
            <div className="mb-2 flex items-center">
              <h3 className="flex-1 text-[14px] font-semibold">Remembered consent</h3>
              {(data?.consents.length ?? 0) > 0 && (
                <Btn onClick={() => ai.clearConsents().then(reload)} data-testid="consent-clear">
                  Forget all
                </Btn>
              )}
            </div>
            {(data?.consents.length ?? 0) === 0 ? (
              <p className="text-muted">No site is remembered. You are asked before page text is sent for the first time.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data?.consents.map((c) => (
                  <li key={`${c.origin}|${c.provider}`} className="flex items-center gap-3 py-1.5" data-testid="consent-row">
                    <span className="min-w-0 flex-1 truncate">{c.origin}</span>
                    <span className="text-muted">{c.provider}</span>
                    <Btn onClick={() => ai.revokeConsent(c.origin, c.provider).then(reload)}>Revoke</Btn>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- translation
function Translation() {
  const { data, error, reload } = useLoader(() => tr.get());
  const [local, setLocal] = useState<TranslateSettingsDto | null>(null);
  const s = local ?? data;
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [gKey, setGKey] = useState('');
  const [lEndpoint, setLEndpoint] = useState('');
  const [lKey, setLKey] = useState('');
  const [neverLang, setNeverLang] = useState('');
  const apply = (n: TranslateSettingsDto): void => {
    setLocal(n);
    reload();
  };
  const fail = (e: unknown): void => setMsg({ ok: false, text: cleanError(e) });
  const hist = useLoader(() => tr.history());
  if (!s) return <ErrorNote message={error} />;
  const prov = (id: TranslateProviderId) => s.providers.find((p) => p.id === id);
  const google = prov('google');
  const libre = prov('libretranslate');
  const test = (id: TranslateProviderId): void => {
    setMsg({ ok: true, text: 'Testing…' });
    tr.test(id).then((r) => {
      apply(r.settings);
      setMsg(r.ok ? { ok: true, text: 'The provider answered. See the language support below.' } : { ok: false, text: r.error ?? 'The test failed.' });
    }, fail);
  };
  const supportLine = (id: TranslateProviderId): ReactNode => {
    const p = prov(id);
    if (!p?.support) return null;
    return (
      <p className="mt-2 text-[12px]" data-testid={`support-${id}`}>
        {TRANSLATE_LANGUAGES.map((l) => (
          <span key={l} className={`mr-2 inline-block ${p.support?.[l] ? 'text-ok' : 'text-danger'}`} data-lang={l} data-supported={p.support?.[l] ? 'true' : 'false'}>
            {LANGUAGE_NAMES[l]}: {p.support?.[l] ? 'supported' : 'not supported by this provider'}
          </span>
        ))}
      </p>
    );
  };
  return (
    <section className="text-[13px]">
      <ErrorNote message={error} />
      {!s.keyStoreAvailable && <p className="mb-3 rounded-lg border border-warn px-3 py-2 text-warn">No operating system key store is available: translation API keys cannot be saved.</p>}
      <div className="mb-4 rounded-xl border border-line bg-surface p-4">
        <h3 className="mb-2 text-[14px] font-semibold">Preferences</h3>
        <label className="mb-2 flex items-center gap-3">
          <span className="w-44">Translate pages to</span>
          <select className={inputClass} value={s.target} data-testid="tr-target" onChange={(e) => tr.set({ target: e.target.value as TranslateLanguage }).then(apply, fail)}>
            {TRANSLATE_LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_NAMES[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="mb-2 flex items-center gap-3">
          <span className="w-44">Provider</span>
          <select className={inputClass} value={s.provider ?? ''} data-testid="tr-provider" onChange={(e) => tr.set({ provider: (e.target.value || null) as TranslateProviderId | null }).then(apply, fail)}>
            <option value="">None selected</option>
            {s.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.configured}>
                {p.name}
                {p.configured ? '' : ' (not set up)'}
              </option>
            ))}
          </select>
        </label>
        <label className="mb-2 flex items-center gap-3">
          <input type="checkbox" checked={s.autoDetect} data-testid="tr-autodetect" onChange={(e) => tr.set({ autoDetect: e.target.checked }).then(apply, fail)} />
          Offer to translate pages in other languages (the language is detected on this computer; nothing is sent until you accept)
        </label>
        <label className="mb-2 flex items-center gap-3">
          <input type="checkbox" checked={s.storeExcerpts} onChange={(e) => tr.set({ storeExcerpts: e.target.checked }).then(apply, fail)} />
          Keep short text excerpts in translation history (off: only language, size and a hash are kept)
        </label>
        <div className="mt-3">
          <div className="mb-1">Never offer translation for languages:</div>
          <div className="flex flex-wrap items-center gap-2">
            {s.neverLanguages.map((l) => (
              <button key={l} type="button" className="rounded-full border border-line px-2 py-0.5 text-[12px] hover:bg-hover" title="Remove" onClick={() => tr.set({ neverLanguages: s.neverLanguages.filter((x) => x !== l) }).then(apply, fail)}>
                {LANGUAGE_NAMES[l] ?? l} ×
              </button>
            ))}
            <input className={`${inputClass} w-24`} placeholder="e.g. ru" value={neverLang} onChange={(e) => setNeverLang(e.target.value)} aria-label="Add language code" />
            <Btn disabled={!neverLang.trim()} onClick={() => tr.set({ neverLanguages: [...s.neverLanguages, neverLang.trim()] }).then((n) => { setNeverLang(''); apply(n); }, fail)}>
              Add
            </Btn>
          </div>
          {s.neverSites.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {s.neverSites.map((h) => (
                <button key={h} type="button" className="rounded-full border border-line px-2 py-0.5 text-[12px] hover:bg-hover" title="Remove" onClick={() => tr.set({ neverSites: s.neverSites.filter((x) => x !== h) }).then(apply, fail)}>
                  {h} ×
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="tr-google">
        <h3 className="mb-1 text-[14px] font-semibold">Google Cloud Translation</h3>
        <p className="mb-2 text-[12px] text-muted">Needs a Cloud Translation API key from your Google Cloud project; billed by Google. {google?.hasKey ? 'A key is saved (encrypted).' : ''}</p>
        <div className="flex gap-2">
          <input type="password" autoComplete="off" spellCheck={false} placeholder={google?.hasKey ? 'Replace key…' : 'Paste API key'} aria-label="Google Translation API key" className={`${inputClass} min-w-0 flex-1`} value={gKey} onChange={(e) => setGKey(e.target.value)} data-testid="tr-google-key" />
          <Btn disabled={!gKey.trim() || !s.keyStoreAvailable} data-testid="tr-google-save" onClick={() => tr.setProvider({ id: 'google', key: gKey }).then((n) => { setGKey(''); setMsg({ ok: true, text: 'Key saved.' }); apply(n); }, fail)}>
            Save key
          </Btn>
          <Btn disabled={!google?.configured} data-testid="tr-google-test" onClick={() => test('google')}>
            Test
          </Btn>
          {google?.hasKey && (
            <Btn danger onClick={() => tr.setProvider({ id: 'google', clearKey: true }).then(apply, fail)}>
              Remove key
            </Btn>
          )}
        </div>
        {supportLine('google')}
      </div>

      <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="tr-libre">
        <h3 className="mb-1 text-[14px] font-semibold">LibreTranslate (self-hosted)</h3>
        <p className="mb-2 text-[12px] text-muted">Your own server. Only https:// addresses are accepted. The text of translated pages is sent to this server. {libre?.endpoint ? `Current: ${libre.endpoint}` : ''}</p>
        <div className="mb-2 flex gap-2">
          <input placeholder="https://translate.example.com" aria-label="LibreTranslate server address" className={`${inputClass} min-w-0 flex-1`} value={lEndpoint} onChange={(e) => setLEndpoint(e.target.value)} data-testid="tr-libre-url" />
          <input type="password" autoComplete="off" placeholder="API key (optional)" aria-label="LibreTranslate API key" className={`${inputClass} w-44`} value={lKey} onChange={(e) => setLKey(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <Btn disabled={!lEndpoint.trim() && !lKey.trim()} data-testid="tr-libre-save" onClick={() => tr.setProvider({ id: 'libretranslate', ...(lEndpoint.trim() ? { endpoint: lEndpoint } : {}), ...(lKey.trim() ? { key: lKey } : {}) }).then((n) => { setLKey(''); setLEndpoint(''); setMsg({ ok: true, text: 'Saved.' }); apply(n); }, fail)}>
            Save
          </Btn>
          <Btn disabled={!libre?.configured} data-testid="tr-libre-test" onClick={() => test('libretranslate')}>
            Test
          </Btn>
        </div>
        {supportLine('libretranslate')}
      </div>

      <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="tr-ai">
        <h3 className="mb-1 text-[14px] font-semibold">AI translation</h3>
        <p className="text-[12px] text-muted">Uses the AI provider selected above (costs are billed by that provider). A language model is not a closed list of languages: quality for Uzbek depends on the model, so check results.</p>
        <div className="mt-2">
          <Btn disabled={!prov('ai')?.configured} onClick={() => test('ai')}>
            Check
          </Btn>
        </div>
      </div>
      {msg && (
        <p className={`mb-4 text-[12px] ${msg.ok ? 'text-muted' : 'text-danger'}`} role="status" data-testid="tr-msg" data-ok={msg.ok ? 'true' : 'false'}>
          {msg.text}
        </p>
      )}

      <div className="mb-6 rounded-xl border border-line bg-surface p-4" data-testid="tr-history">
        <div className="mb-2 flex items-center">
          <h3 className="flex-1 text-[14px] font-semibold">Translation history</h3>
          {(hist.data?.length ?? 0) > 0 && (
            <Btn onClick={() => tr.clearHistory().then(hist.reload, fail)}>Clear</Btn>
          )}
        </div>
        {(hist.data?.length ?? 0) === 0 ? (
          <p className="text-muted">Nothing yet. Translations in private windows are never recorded.</p>
        ) : (
          <ul className="divide-y divide-line">
            {hist.data?.map((h) => (
              <li key={h.id} className="py-1.5 text-[12px]" data-testid="tr-history-row">
                <span className="text-muted">{new Date(h.createdAt).toLocaleString()}</span> {h.kind} {h.sourceLang ?? '?'} to {h.targetLang} via {h.provider} ({h.chars} chars){h.pageUrl ? ` on ${h.pageUrl}` : ''}
                {h.excerpt && <div className="text-muted">{h.excerpt.source.slice(0, 120)}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function AiSettings() {
  return <AiProviders />;
}
export { Translation };
