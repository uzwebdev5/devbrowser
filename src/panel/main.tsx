import { Mic, Camera, MapPin, Bell, AppWindow, ClipboardPaste, ClipboardCopy, ShieldCheck, ShieldOff, EyeOff, KeyRound } from 'lucide-react';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PERMISSION_LABELS, type PermissionKind } from '../../shared/privacy/permissions';
import type { PanelAction, PanelState, PermissionPromptState, ShieldPopupState } from '../../shared/privacy/types';
import type { SaveLoginPromptState } from '../../shared/vault/types';
import { LANGUAGE_NAMES, type ConsentPromptState, type TranslatePopupState } from '../../shared/ai/types';
import '../styles/index.css';

const send = (a: PanelAction): void => {
  window.devbrowserPanel.action(a).catch(() => {});
};

const ICONS: Record<PermissionKind, ReactNode> = {
  camera: <Camera size={16} />,
  microphone: <Mic size={16} />,
  geolocation: <MapPin size={16} />,
  notifications: <Bell size={16} />,
  popups: <AppWindow size={16} />,
  'clipboard-read': <ClipboardPaste size={16} />,
  'clipboard-write': <ClipboardCopy size={16} />,
};

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-testid="shield-site-toggle"
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-primary' : 'bg-line'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function Row({ label, value, testId }: { label: string; value: number; testId: string }) {
  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-muted">{label}</span>
      <span className="font-semibold tabular-nums text-fg" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

function ShieldPopup({ s }: { s: ShieldPopupState }) {
  const active = s.globalEnabled && s.siteEnabled;
  return (
    <div className="flex h-full flex-col rounded-xl border border-line bg-elevated p-4 text-[13px] text-fg shadow-xl" data-testid="shield-popup">
      <div className="mb-3 flex items-center gap-2">
        {active ? <ShieldCheck size={20} className="text-primary" /> : <ShieldOff size={20} className="text-muted" />}
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold">DevShield</div>
          <div className="truncate text-[12px] text-muted" data-testid="shield-status">
            {!s.applicable ? 'Not used on this page' : !s.globalEnabled ? 'Protection is off for all sites' : s.siteEnabled ? 'Protection is on for this site' : 'Protection is off for this site'}
          </div>
        </div>
        {s.incognito && (
          <span className="flex items-center gap-1 rounded-full bg-primary/20 px-2 py-0.5 text-[11px] text-primary">
            <EyeOff size={12} />
            Private
          </span>
        )}
      </div>

      <div className="mb-3 rounded-lg bg-surface p-3 text-center">
        <div className="text-3xl font-semibold tabular-nums" data-testid="shield-total">
          {s.stats.total}
        </div>
        <div className="text-[12px] text-muted">requests blocked on this page</div>
      </div>

      <div className="mb-3 divide-y divide-line">
        <Row label="Ads blocked" value={s.stats.ads} testId="shield-ads" />
        <Row label="Trackers blocked" value={s.stats.trackers} testId="shield-trackers" />
        {s.stats.other > 0 && <Row label="Other (malicious / custom rules)" value={s.stats.other} testId="shield-other" />}
        {s.popupsBlocked > 0 && <Row label="Pop-ups blocked" value={s.popupsBlocked} testId="shield-popups" />}
      </div>

      {s.applicable && s.host && (
        <label className="mb-2 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate">
            Protection on <b className="font-semibold">{s.host}</b>
          </span>
          <Switch on={s.siteEnabled} disabled={!s.globalEnabled} label={`DevShield for ${s.host}`} onChange={(v) => send({ type: 'shield-set-site', enabled: v })} />
        </label>
      )}
      {s.popupsBlocked > 0 && (
        <button type="button" className="mb-2 h-8 rounded-lg border border-line text-[12px] hover:bg-hover" onClick={() => send({ type: 'shield-allow-popups' })}>
          Always allow pop-ups from this site
        </button>
      )}
      {s.applicable && s.activeRules === 0 && s.globalEnabled && (
        <p className="mb-2 rounded-lg border border-warn px-2 py-1.5 text-[12px] text-warn" data-testid="shield-no-lists">
          No filter list is loaded yet, so nothing can be blocked. Update the lists in the shield settings.
        </p>
      )}
      <div className="mt-auto">
        <button type="button" className="text-[12px] text-primary hover:underline" data-testid="shield-open-settings" onClick={() => send({ type: 'shield-open-settings' })}>
          Shield settings
        </button>
        <p className="mt-1 text-[11px] text-muted">Blocks requests that match filter lists. Some ads and trackers can still get through.</p>
      </div>
    </div>
  );
}

function PermissionPrompt({ p }: { p: PermissionPromptState }) {
  const [remember, setRemember] = useState(true);
  useEffect(() => setRemember(true), [p.id]);
  const answer = (decision: 'allow' | 'deny'): void => send({ type: 'permission-answer', id: p.id, decision, remember });
  const host = p.origin.replace(/^https?:\/\//, '');
  return (
    <div role="alertdialog" aria-label="Permission request" className="flex h-full flex-col rounded-xl border border-line bg-elevated p-4 text-[13px] text-fg shadow-xl" data-testid="permission-prompt" data-origin={p.origin}>
      <div className="mb-1 truncate text-[14px] font-semibold" data-testid="permission-origin" title={p.origin}>
        {host} wants to
      </div>
      <ul className="mb-3 space-y-1">
        {p.kinds.map((k) => (
          <li key={k} className="flex items-center gap-2" data-testid="permission-kind" data-kind={k}>
            <span className="text-primary">{ICONS[k]}</span>
            {PERMISSION_LABELS[k]}
          </li>
        ))}
      </ul>
      <label className="mb-3 flex items-center gap-2 text-[12px] text-muted">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} data-testid="permission-remember" />
        {p.incognito ? 'Remember for this private window' : 'Remember my choice for this site'}
      </label>
      <div className="mt-auto flex items-center gap-2">
        <button type="button" className="h-8 flex-1 rounded-lg bg-primary text-[13px] font-semibold text-white hover:opacity-90" data-testid="permission-allow" onClick={() => answer('allow')}>
          Allow
        </button>
        <button type="button" className="h-8 flex-1 rounded-lg border border-line text-[13px] hover:bg-hover" data-testid="permission-block" onClick={() => answer('deny')}>
          Block
        </button>
        {p.queued > 0 && <span className="text-[11px] text-muted">+{p.queued} more</span>}
      </div>
    </div>
  );
}

function SaveLoginPrompt({ p }: { p: SaveLoginPromptState }) {
  const [master, setMaster] = useState('');
  useEffect(() => setMaster(''), [p.id]);
  const host = p.origin.replace(/^https?:\/\//, '');
  const save = (): void => send({ type: 'login-save', id: p.id, ...(p.needsUnlock ? { masterPassword: master } : {}) });
  return (
    <div role="dialog" aria-label="Save login" className="flex h-full flex-col rounded-xl border border-line bg-elevated p-4 text-[13px] text-fg shadow-xl" data-testid="save-login-prompt" data-origin={p.origin}>
      <div className="mb-1 flex items-center gap-2 text-[14px] font-semibold">
        <KeyRound size={16} className="text-primary" />
        {p.isUpdate ? 'Update saved password?' : 'Save login to DevVault?'}
      </div>
      <div className="mb-2 truncate text-muted" title={p.origin} data-testid="save-login-origin">
        {p.username ? `${p.username} on ${host}` : host}
      </div>
      {p.warning && (
        <p className="mb-2 rounded-lg border border-warn px-2 py-1 text-[12px] text-warn" data-testid="save-login-warning">
          {p.warning}
        </p>
      )}
      {p.needsUnlock && (
        <input
          type="password"
          autoFocus
          value={master}
          onChange={(e) => setMaster(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && master && save()}
          placeholder="Master password to unlock DevVault"
          aria-label="Master password"
          data-testid="save-login-master"
          className="mb-2 h-8 rounded-lg border border-line bg-surface px-3 text-[13px] outline-none focus:border-primary"
        />
      )}
      {p.error && (
        <p className="mb-2 text-[12px] text-danger" role="alert" data-testid="save-login-error">
          {p.error}
        </p>
      )}
      <div className="mt-auto flex items-center gap-2">
        <button type="button" disabled={p.needsUnlock && !master} className="h-8 flex-1 rounded-lg bg-primary text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-40" data-testid="save-login-save" onClick={save}>
          {p.needsUnlock ? 'Unlock and save' : p.isUpdate ? 'Update' : 'Save'}
        </button>
        <button type="button" className="h-8 rounded-lg border border-line px-3 text-[13px] hover:bg-hover" data-testid="save-login-not-now" onClick={() => send({ type: 'login-dismiss', id: p.id })}>
          Not now
        </button>
        <button type="button" className="h-8 rounded-lg border border-line px-3 text-[13px] hover:bg-hover" data-testid="save-login-never" onClick={() => send({ type: 'login-never', id: p.id })}>
          Never
        </button>
      </div>
    </div>
  );
}

function AiConsent({ c }: { c: ConsentPromptState }) {
  const answer = (a: 'once' | 'always' | 'cancel'): void => send({ type: 'ai-consent-answer', id: c.id, answer: a });
  return (
    <div role="alertdialog" aria-label="Send page content" className="flex h-full flex-col rounded-xl border border-line bg-elevated p-4 text-[13px] text-fg shadow-xl" data-testid="ai-consent" data-origin={c.origin} data-provider={c.providerName}>
      <div className="mb-2 text-[14px] font-semibold">Send page content to {c.providerName}?</div>
      <p className="mb-2 text-muted">
        {c.scope === 'selection' ? 'The text you selected' : 'The visible text of this page'} on <b className="break-all text-fg">{c.origin}</b> ({c.chars.toLocaleString()} characters) will be sent over the internet to{' '}
        {c.selfHosted ? 'the server you configured' : c.providerName}. Scripts, hidden elements and form fields are left out. The provider's own policy and billing apply.
      </p>
      {c.incognito && <p className="mb-2 rounded-lg border border-line px-2 py-1 text-[12px] text-muted">Private window: this choice is never remembered.</p>}
      <div className="mt-auto flex flex-wrap justify-end gap-2">
        <button type="button" className="h-8 rounded-lg border border-line px-3 hover:bg-hover" data-testid="consent-cancel" onClick={() => answer('cancel')}>
          Cancel
        </button>
        <button type="button" className="h-8 rounded-lg border border-line px-3 hover:bg-hover" data-testid="consent-once" onClick={() => answer('once')}>
          Allow once
        </button>
        {!c.incognito && (
          <button type="button" className="h-8 rounded-lg bg-primary px-3 text-white" data-testid="consent-always" onClick={() => answer('always')}>
            Always for this site
          </button>
        )}
      </div>
    </div>
  );
}

function TranslatePopup({ t }: { t: TranslatePopupState }) {
  return (
    <div className="flex h-full flex-col rounded-xl border border-line bg-elevated p-4 text-[13px] text-fg shadow-xl" data-testid="translate-popup" data-status={t.status}>
      <div className="mb-2 flex items-center gap-2">
        <span className="flex-1 text-[14px] font-semibold">
          Translate to {LANGUAGE_NAMES[t.target] ?? t.target}
          {t.sourceLang ? ` (from ${LANGUAGE_NAMES[t.sourceLang] ?? t.sourceLang})` : ''}
        </span>
        <button type="button" className="text-[12px] text-muted hover:text-fg" data-testid="translate-close" onClick={() => send({ type: 'translate-popup-close' })}>
          Close
        </button>
      </div>
      <div className="mb-2 max-h-16 overflow-auto rounded-lg bg-surface px-2 py-1 text-[12px] text-muted" data-testid="translate-source">
        {t.source}
      </div>
      <div className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words" data-testid="translate-result">
        {t.status === 'working' ? 'Translating…' : t.status === 'done' ? t.result : ''}
        {(t.status === 'error' || t.status === 'consent-denied') && <span className="text-danger">{t.message}</span>}
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-[11px] text-muted">{t.providerName}</span>
        {t.status === 'done' && (
          <button type="button" className="h-7 rounded-lg border border-line px-3 text-[12px] hover:bg-hover" data-testid="translate-copy" onClick={() => send({ type: 'translate-popup-copy' })}>
            Copy
          </button>
        )}
      </div>
    </div>
  );
}

function Panel() {
  const [state, setState] = useState<PanelState | null>(null);
  useEffect(() => window.devbrowserPanel.onState(setState), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !state) return;
      if (state.kind === 'permission') send({ type: 'permission-answer', id: state.prompt.id, decision: 'deny', remember: false });
      else if (state.kind === 'save-login') send({ type: 'login-dismiss', id: state.login.id });
      else if (state.kind === 'ai-consent') send({ type: 'ai-consent-answer', id: state.consent.id, answer: 'cancel' });
      else if (state.kind === 'translate') send({ type: 'translate-popup-close' });
      else send({ type: 'close' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state]);
  if (!state) return null;
  if (state.kind === 'shield') return <ShieldPopup s={state.shield} />;
  if (state.kind === 'save-login') return <SaveLoginPrompt p={state.login} />;
  if (state.kind === 'ai-consent') return <AiConsent c={state.consent} />;
  if (state.kind === 'translate') return <TranslatePopup t={state.translate} />;
  return <PermissionPrompt p={state.prompt} />;
}

document.documentElement.setAttribute('data-panel', '');
const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Panel />
  </StrictMode>,
);
