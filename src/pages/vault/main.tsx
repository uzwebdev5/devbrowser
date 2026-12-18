import { Copy, Eye, EyeOff, KeyRound, Lock, Plus, RefreshCw, ShieldCheck, Trash2, Wand2 } from 'lucide-react';
import { StrictMode, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MASTER_PASSWORD_MIN_LENGTH, estimateStrength, masterPasswordProblem } from '../../../shared/vault/strength';
import { AUTOLOCK_CHOICES, GENERATOR_DEFAULTS, type GeneratorOptions, type VaultEntryDetailDto, type VaultEntrySummaryDto, type VaultImportPreviewDto, type VaultStatusDto } from '../../../shared/vault/types';
import { Btn, ErrorNote, PageShell, cleanError, inputClass, useLoader } from '../common/ui';

const api = window.devbrowserPage.vault;

const STRENGTH_COLORS = ['bg-danger', 'bg-danger', 'bg-warn', 'bg-ok', 'bg-ok'];

function StrengthMeter({ password }: { password: string }) {
  const s = estimateStrength(password);
  return (
    <div data-testid="strength-meter" data-score={s.score} aria-live="polite">
      <div className="mt-1 flex h-1.5 gap-1">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`flex-1 rounded-full ${password && i < Math.max(1, s.score) ? STRENGTH_COLORS[s.score] : 'bg-line'}`} />
        ))}
      </div>
      <div className="mt-1 text-[12px] text-muted">{password ? `${s.label} (about ${Math.round(s.bits)} bits, advisory)` : ' '}</div>
    </div>
  );
}

function Card({ title, children, testId }: { title?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="mb-5 rounded-xl border border-line bg-surface p-5" data-testid={testId}>
      {title && <h2 className="mb-3 text-[15px] font-semibold">{title}</h2>}
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="mb-1 block text-[12px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return <p className="mb-3 rounded-lg border border-warn px-3 py-2 text-[13px] text-warn">{children}</p>;
}

function ProtectionNote({ s }: { s: VaultStatusDto }) {
  const hw = s.protection === 'kdf+safestorage' || (s.protection === null && s.osProtectionAvailable);
  return (
    <p className={`mb-4 rounded-lg border px-3 py-2 text-[12px] ${hw ? 'border-line text-muted' : 'border-warn text-warn'}`} data-testid="protection-note" data-protection={s.protection ?? 'none'}>
      {hw
        ? 'The vault key is protected by your master password AND by this computer\'s operating system key store (Windows DPAPI). The vault cannot be unlocked with the password on a different computer or Windows account: use the recovery key there.'
        : 'This computer offers no operating system key store, so the vault key is protected by your master password alone (scrypt). Use a strong master password.'}
    </p>
  );
}

/** Small status badge on the unlocked view; links to the Settings tab, where the details are. */
function ProtectionBadge({ s, onDetails }: { s: VaultStatusDto; onDetails: () => void }) {
  const os = s.protection === 'kdf+safestorage';
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={onDetails}
        data-testid="protection-badge"
        data-protection={os ? 'os' : 'password-only'}
        title="Show the security details"
        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] hover:bg-hover ${os ? 'border-line text-muted' : 'border-warn text-warn'}`}
      >
        <ShieldCheck size={13} />
        {os ? (navigator.userAgent.includes('Windows') ? 'Protected by Windows DPAPI' : 'Protected by the OS key store') : 'Master password only'}
        <span className="underline">Details</span>
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ setup
function Setup({ status, onDone }: { status: VaultStatusDto; onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const problem = pw ? masterPasswordProblem(pw) : null;
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (pw !== pw2) return setError('The two passwords do not match');
    setBusy(true);
    api.setup(pw).then(
      (r) => {
        setRecovery(r.recoveryKey);
        setPw('');
        setPw2('');
        setError(null);
        setBusy(false);
      },
      (err: unknown) => {
        setError(cleanError(err));
        setBusy(false);
      },
    );
  };
  if (recovery) {
    return (
      <Card title="Save your recovery key" testId="recovery-key-card">
        <p className="mb-3 text-[13px]">This is shown <b>only once</b>. Write it down or print it and keep it somewhere safe (not on this computer's browser).</p>
        <pre className="mb-3 select-text break-all rounded-lg border border-line bg-elevated p-3 font-mono text-[15px] leading-7" data-testid="recovery-key">
          {recovery}
        </pre>
        <Warning>If you lose BOTH your master password and this recovery key, your saved passwords are lost permanently. Nobody, including us, can recover them.</Warning>
        <label className="mb-3 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} data-testid="recovery-saved" />I have saved my recovery key
        </label>
        <Btn disabled={!saved} onClick={() => { setRecovery(null); onDone(); }} data-testid="recovery-continue">
          Continue to my vault
        </Btn>
      </Card>
    );
  }
  return (
    <Card title="Set up DevVault" testId="vault-setup">
      <ProtectionNote s={status} />
      <p className="mb-3 text-[13px] text-muted">Choose a master password. It encrypts everything in the vault and is never stored or sent anywhere. At least {MASTER_PASSWORD_MIN_LENGTH} characters.</p>
      <form onSubmit={submit}>
        <Field label="Master password">
          <input type="password" className={`${inputClass} w-full`} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="new-password" data-testid="setup-password" />
          <StrengthMeter password={pw} />
        </Field>
        <Field label="Repeat master password">
          <input type="password" className={`${inputClass} w-full`} value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" data-testid="setup-password2" />
        </Field>
        {problem && <p className="mb-3 text-[12px] text-danger">{problem}</p>}
        <ErrorNote message={error} />
        <Warning>A recovery key will be shown once after setup. Losing both the master password and the recovery key means permanent loss of the vault.</Warning>
        <button type="submit" disabled={busy || !pw || !!problem || pw !== pw2} className="h-8 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white disabled:opacity-40" data-testid="setup-submit">
          {busy ? 'Creating...' : 'Create vault'}
        </button>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ locked
function Locked({ status, onUnlocked }: { status: VaultStatusDto; onUnlocked: () => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [rk, setRk] = useState('');
  const [npw, setNpw] = useState('');
  const run = (p: Promise<unknown>): void => {
    setBusy(true);
    p.then(
      () => {
        setBusy(false);
        setError(null);
        onUnlocked();
      },
      (e: unknown) => {
        setBusy(false);
        setError(cleanError(e));
      },
    );
  };
  return (
    <Card title="DevVault is locked" testId="vault-locked">
      <ProtectionNote s={status} />
      {!useRecovery ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(api.unlock(pw));
          }}
        >
          <Field label="Master password">
            <input type="password" className={`${inputClass} w-full`} value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="current-password" data-testid="unlock-password" />
          </Field>
          <ErrorNote message={error} />
          <div className="flex items-center gap-3">
            <button type="submit" disabled={busy || !pw} className="h-8 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white disabled:opacity-40" data-testid="unlock-submit">
              Unlock
            </button>
            <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => { setUseRecovery(true); setError(null); }} data-testid="use-recovery">
              Forgot the password? Use the recovery key
            </button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(api.recover(rk, npw));
          }}
        >
          <Field label="Recovery key">
            <input className={`${inputClass} w-full font-mono`} value={rk} onChange={(e) => setRk(e.target.value)} autoFocus placeholder="XXXX-XXXX-XXXX-..." data-testid="recovery-input" />
          </Field>
          <Field label="New master password">
            <input type="password" className={`${inputClass} w-full`} value={npw} onChange={(e) => setNpw(e.target.value)} autoComplete="new-password" data-testid="recovery-new-password" />
            <StrengthMeter password={npw} />
          </Field>
          <ErrorNote message={error} />
          <div className="flex items-center gap-3">
            <button type="submit" disabled={busy || !rk || !npw} className="h-8 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white disabled:opacity-40" data-testid="recovery-submit">
              Unlock with recovery key
            </button>
            <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => setUseRecovery(false)}>
              Back
            </button>
          </div>
        </form>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ generator
function Generator({ onUse }: { onUse?: (pw: string) => void }) {
  const [o, setO] = useState<GeneratorOptions>(GENERATOR_DEFAULTS);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const gen = (opts: GeneratorOptions = o): void => {
    api.generate(opts).then(
      (v) => {
        setValue(v);
        setError(null);
      },
      (e: unknown) => setError(cleanError(e)),
    );
  };
  useEffect(() => gen(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Partial<GeneratorOptions>): void => {
    const next = { ...o, ...patch };
    setO(next);
    gen(next);
  };
  const box = (k: 'lower' | 'upper' | 'digits' | 'symbols' | 'avoidAmbiguous', label: string) => (
    <label className="flex items-center gap-1.5 text-[13px]">
      <input type="checkbox" checked={o[k]} onChange={(e) => set({ [k]: e.target.checked })} data-testid={`gen-${k}`} />
      {label}
    </label>
  );
  return (
    <div data-testid="generator">
      <div className="mb-2 flex items-center gap-2">
        <input readOnly className={`${inputClass} flex-1 font-mono`} value={value} aria-label="Generated password" data-testid="gen-output" />
        <Btn onClick={() => gen()} aria-label="Generate again" data-testid="gen-again">
          <RefreshCw size={13} />
        </Btn>
        {onUse && (
          <Btn onClick={() => onUse(value)} data-testid="gen-use">
            Use
          </Btn>
        )}
      </div>
      <StrengthMeter password={value} />
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-[13px]">
          Length {o.length}
          <input type="range" min={8} max={64} value={o.length} onChange={(e) => set({ length: Number(e.target.value) })} data-testid="gen-length" />
        </label>
        {box('lower', 'a-z')}
        {box('upper', 'A-Z')}
        {box('digits', '0-9')}
        {box('symbols', '!@#')}
        {box('avoidAmbiguous', 'No look-alikes')}
      </div>
      <ErrorNote message={error} />
    </div>
  );
}

// ------------------------------------------------------------------ editor
function Editor({ id, presetOrigin, onClose, onSaved }: { id: string | null; presetOrigin?: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Omit<VaultEntryDetailDto, 'id'>>({ origin: presetOrigin ?? 'https://', title: '', username: '', password: '', notes: '' });
  const [loaded, setLoaded] = useState(id === null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gen, setGen] = useState(false);
  useEffect(() => {
    if (!id) return;
    api.reveal(id).then(
      (d) => {
        setF({ origin: d.origin, title: d.title, username: d.username, password: d.password, notes: d.notes });
        setLoaded(true);
      },
      (e: unknown) => setError(cleanError(e)),
    );
  }, [id]);
  useEffect(() => {
    if (!show) return;
    const t = setTimeout(() => setShow(false), 10_000); // reveal auto-hides after 10 s
    return () => clearTimeout(t);
  }, [show]);
  if (!loaded) return <ErrorNote message={error} />;
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    api.save({ ...(id ? { id } : {}), ...f }).then(onSaved, (err: unknown) => setError(cleanError(err)));
  };
  return (
    <Card title={id ? 'Edit login' : 'New login'} testId="entry-editor">
      <form onSubmit={submit}>
        <Field label="Website address (exact origin, e.g. https://example.com)">
          <input className={`${inputClass} w-full`} value={f.origin} onChange={(e) => setF({ ...f, origin: e.target.value })} data-testid="entry-origin" />
        </Field>
        <Field label="Title (optional)">
          <input className={`${inputClass} w-full`} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} data-testid="entry-title" />
        </Field>
        <Field label="Username">
          <input className={`${inputClass} w-full`} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" data-testid="entry-username" />
        </Field>
        <Field label="Password">
          <div className="flex gap-2">
            <input type={show ? 'text' : 'password'} className={`${inputClass} flex-1 font-mono`} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" data-testid="entry-password" />
            <Btn onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password (hides again after 10 seconds)'} data-testid="entry-reveal">
              {show ? <EyeOff size={14} /> : <Eye size={14} />}
            </Btn>
            <Btn onClick={() => setGen((g) => !g)} aria-label="Password generator" data-testid="entry-generate">
              <Wand2 size={14} />
            </Btn>
          </div>
          <StrengthMeter password={f.password} />
        </Field>
        {gen && (
          <div className="mb-3 rounded-lg border border-line p-3">
            <Generator onUse={(pw) => { setF({ ...f, password: pw }); setGen(false); setShow(true); }} />
          </div>
        )}
        <Field label="Notes">
          <textarea className={`${inputClass} h-20 w-full py-2`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} data-testid="entry-notes" />
        </Field>
        <ErrorNote message={error} />
        <div className="flex gap-2">
          <button type="submit" className="h-8 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white" data-testid="entry-save">
            Save
          </button>
          <Btn onClick={onClose}>Cancel</Btn>
        </div>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ list
function Logins({ status }: { status: VaultStatusDto }) {
  const [query, setQuery] = useState('');
  const { data, error, reload } = useLoader(() => api.list(query), [query]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (e: VaultEntrySummaryDto, field: 'password' | 'username'): void => {
    api.copy(e.id, field).then(
      () => setCopied(`${field === 'password' ? 'Password' : 'Username'} copied. The clipboard is cleared after 30 seconds if unchanged.`),
      (x: unknown) => setErr(cleanError(x)),
    );
  };
  if (editing) {
    return (
      <Editor
        id={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  }
  return (
    <div data-testid="vault-logins">
      <div className="mb-3 flex items-center gap-2">
        <input className={`${inputClass} flex-1`} placeholder="Search logins" aria-label="Search logins" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="vault-search" />
        <Btn onClick={() => setEditing('new')} data-testid="vault-new">
          <Plus size={13} className="mr-1 inline" />
          New login
        </Btn>
      </div>
      <ErrorNote message={err ?? error} />
      {copied && (
        <p className="mb-3 text-[12px] text-ok" role="status" data-testid="copied-note">
          {copied}
        </p>
      )}
      {status.backupReminderDue && (
        <p className="mb-3 rounded-lg border border-warn px-3 py-2 text-[13px] text-warn" data-testid="backup-reminder">
          You have no recent encrypted backup. Export one in the Backup tab so a damaged disk does not cost you your passwords.
        </p>
      )}
      <ul className="overflow-hidden rounded-xl border border-line bg-surface" data-testid="vault-list">
        {data && data.length === 0 && (
          <li className="px-4 py-4 text-muted" data-testid="vault-empty">
            {query ? 'No matching logins.' : 'No logins yet. Add one, import a CSV, or log in to a site and choose "Save".'}
          </li>
        )}
        {(data ?? []).map((e) => (
          <li key={e.id} className="flex items-center gap-3 border-b border-line px-4 py-2 last:border-b-0" data-testid="vault-item" data-origin={e.origin}>
            <KeyRound size={16} className="shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{e.title}</div>
              <div className="truncate text-[12px] text-muted">
                {e.username || '(no username)'} - {e.origin}
              </div>
            </div>
            <Btn onClick={() => copy(e, 'username')} aria-label={`Copy username of ${e.title}`} title="Copy username">
              User
            </Btn>
            <Btn onClick={() => copy(e, 'password')} aria-label={`Copy password of ${e.title}`} title="Copy password" data-testid="copy-password">
              <Copy size={13} />
            </Btn>
            <Btn onClick={() => setEditing(e.id)} aria-label={`Edit ${e.title}`} data-testid="edit-entry">
              Edit
            </Btn>
            <Btn
              danger
              aria-label={`Delete ${e.title}`}
              data-testid="delete-entry"
              onClick={() => {
                if (window.confirm(`Delete the login for ${e.title}?`)) api.delete(e.id).then(reload, (x: unknown) => setErr(cleanError(x)));
              }}
            >
              <Trash2 size={13} />
            </Btn>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ settings & backup
function ChangePassword({ onDone }: { onDone: () => void }) {
  const [oldPw, setOld] = useState('');
  const [newPw, setNew] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="Change master password">
      <p className="mb-3 text-[12px] text-muted">Your saved logins are not re-encrypted; only the key that protects them is re-wrapped.</p>
      <Field label="Current master password">
        <input type="password" className={`${inputClass} w-full`} value={oldPw} onChange={(e) => setOld(e.target.value)} data-testid="cp-old" autoComplete="current-password" />
      </Field>
      <Field label="New master password">
        <input type="password" className={`${inputClass} w-full`} value={newPw} onChange={(e) => setNew(e.target.value)} data-testid="cp-new" autoComplete="new-password" />
        <StrengthMeter password={newPw} />
      </Field>
      <ErrorNote message={error} />
      {msg && <p className="mb-3 text-[13px] text-ok" data-testid="cp-done">{msg}</p>}
      <Btn
        disabled={!oldPw || !newPw}
        data-testid="cp-submit"
        onClick={() =>
          api.changePassword(oldPw, newPw).then(
            () => {
              setMsg('Master password changed.');
              setError(null);
              setOld('');
              setNew('');
              onDone();
            },
            (e: unknown) => setError(cleanError(e)),
          )
        }
      >
        Change master password
      </Btn>
    </Card>
  );
}

function NewRecovery() {
  const [pw, setPw] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="Recovery key">
      <p className="mb-3 text-[12px] text-muted">Create a new recovery key. The old one stops working immediately.</p>
      <Field label="Master password">
        <input type="password" className={`${inputClass} w-full`} value={pw} onChange={(e) => setPw(e.target.value)} data-testid="rk-password" autoComplete="current-password" />
      </Field>
      <ErrorNote message={error} />
      {key ? (
        <>
          <pre className="mb-3 select-text break-all rounded-lg border border-line bg-elevated p-3 font-mono text-[15px] leading-7" data-testid="new-recovery-key">{key}</pre>
          <Warning>Shown only once. Without it AND the master password, the vault cannot be recovered.</Warning>
          <Btn onClick={() => setKey(null)}>I saved it</Btn>
        </>
      ) : (
        <Btn disabled={!pw} data-testid="rk-submit" onClick={() => api.newRecoveryKey(pw).then((r) => { setKey(r.recoveryKey); setPw(''); setError(null); }, (e: unknown) => setError(cleanError(e)))}>
          Create new recovery key
        </Btn>
      )}
    </Card>
  );
}

function Backup({ status, reload }: { status: VaultStatusDto; reload: () => void }) {
  const [pw, setPw] = useState('');
  const [pass, setPass] = useState('');
  const [csvPw, setCsvPw] = useState('');
  const [csvAck, setCsvAck] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<VaultImportPreviewDto | null>(null);
  const [impPass, setImpPass] = useState('');
  const fail = (e: unknown): void => setError(cleanError(e));
  const pick = (kind: 'csv' | 'dvvault'): void => {
    setMsg(null);
    api.importPick(kind, kind === 'dvvault' ? impPass : undefined).then((p) => { setPreview(p); setError(null); }, fail);
  };
  return (
    <div data-testid="vault-backup">
      <ErrorNote message={error} />
      {msg && <p className="mb-3 rounded-lg border border-ok px-3 py-2 text-[13px] text-ok" role="status" data-testid="backup-note">{msg}</p>}
      <Card title="Encrypted backup (recommended)">
        <p className="mb-3 text-[12px] text-muted">
          Last backup: {status.lastBackupAt ? new Date(status.lastBackupAt).toLocaleString() : 'never'}. The file is encrypted with a separate passphrase you choose (min {MASTER_PASSWORD_MIN_LENGTH} characters) and can be imported on another computer.
        </p>
        <Field label="Master password">
          <input type="password" className={`${inputClass} w-full`} value={pw} onChange={(e) => setPw(e.target.value)} data-testid="exp-master" />
        </Field>
        <Field label="Export passphrase">
          <input type="password" className={`${inputClass} w-full`} value={pass} onChange={(e) => setPass(e.target.value)} data-testid="exp-pass" />
          <StrengthMeter password={pass} />
        </Field>
        <Btn disabled={!pw || !pass} data-testid="exp-submit" onClick={() => api.exportEncrypted(pw, pass).then((r) => { if (r.done) { setMsg(`Encrypted backup saved to ${r.path ?? 'file'}.`); setPw(''); setPass(''); reload(); } setError(null); }, fail)}>
          Export encrypted backup...
        </Btn>
      </Card>
      <Card title="Import">
        {preview ? (
          <div data-testid="import-preview">
            <p className="mb-2 text-[13px]">
              Found {preview.count} login(s) ({preview.format}); {preview.duplicates} already in your vault; {preview.skipped} skipped.
            </p>
            {preview.skippedSamples.length > 0 && <p className="mb-2 text-[12px] text-muted">{preview.skippedSamples.join('; ')}</p>}
            <ul className="mb-3 text-[12px] text-muted">
              {preview.sample.map((s, i) => (
                <li key={i}>
                  {s.title} - {s.username || '(no username)'} - {s.origin}
                </li>
              ))}
            </ul>
            <p className="mb-3 text-[12px] text-warn">Delete the CSV file afterwards: it contains your passwords in plain text.</p>
            <div className="flex gap-2">
              <Btn data-testid="import-commit" onClick={() => api.importCommit(preview.token).then((r) => { setMsg(`Imported ${r.added} login(s); skipped ${r.duplicates} duplicate(s).`); setPreview(null); reload(); }, fail)}>
                Import {preview.count - preview.duplicates} login(s)
              </Btn>
              <Btn onClick={() => api.importCancel(preview.token).then(() => setPreview(null), fail)}>Cancel</Btn>
            </div>
          </div>
        ) : (
          <>
            <p className="mb-3 text-[12px] text-muted">Chrome, Edge, Firefox and Bitwarden CSV exports, or an encrypted DevBrowser export.</p>
            <div className="mb-3 flex gap-2">
              <Btn onClick={() => pick('csv')} data-testid="import-csv">Import CSV...</Btn>
            </div>
            <Field label="Passphrase of an encrypted export">
              <input type="password" className={`${inputClass} w-full`} value={impPass} onChange={(e) => setImpPass(e.target.value)} data-testid="imp-pass" />
            </Field>
            <Btn disabled={!impPass} onClick={() => pick('dvvault')} data-testid="import-dvvault">Import encrypted export...</Btn>
          </>
        )}
      </Card>
      <Card title="Export as plain CSV (not encrypted)">
        <Warning>This file contains ALL your passwords as readable text. Anyone who can read the file can use them. Store it only briefly and delete it securely. Use the encrypted backup instead whenever you can.</Warning>
        <label className="mb-3 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={csvAck} onChange={(e) => setCsvAck(e.target.checked)} data-testid="csv-ack" />I understand the file will be unencrypted
        </label>
        <Field label="Master password">
          <input type="password" className={`${inputClass} w-full`} value={csvPw} onChange={(e) => setCsvPw(e.target.value)} data-testid="csv-master" />
        </Field>
        <Btn danger disabled={!csvAck || !csvPw} data-testid="csv-export" onClick={() => api.exportCsv(csvPw).then((r) => { if (r.done) setMsg(`Unencrypted CSV saved to ${r.path ?? 'file'}. Delete it when you are done.`); setCsvPw(''); setError(null); }, fail)}>
          Export plain CSV...
        </Btn>
      </Card>
    </div>
  );
}

function Settings({ status, reload }: { status: VaultStatusDto; reload: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [wipe, setWipe] = useState('');
  return (
    <div data-testid="vault-settings">
      <ErrorNote message={error} />
      <Card title="Auto-lock">
        <label className="flex items-center gap-3 text-[13px]">
          Lock after
          <select
            className={inputClass}
            value={status.autoLockMinutes}
            data-testid="autolock-select"
            onChange={(e) => {
              const v = Number(e.target.value) as 0 | 1 | 5 | 15 | 30 | 60;
              if (v === 0 && !window.confirm('The vault will stay unlocked until you quit the browser, lock it manually, or the screen locks. Continue?')) return;
              api.setSettings({ autoLockMinutes: v }).then(reload, (x: unknown) => setError(cleanError(x)));
            }}
          >
            {AUTOLOCK_CHOICES.map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'Never (until quit)' : `${m} minute${m === 1 ? '' : 's'} of inactivity`}
              </option>
            ))}
          </select>
        </label>
        <p className="mt-2 text-[12px] text-muted">The vault also locks when the computer sleeps or the screen locks, and when you quit.</p>
      </Card>
      <ChangePassword onDone={reload} />
      <NewRecovery />
      <Card title="Sites you chose 'Never save' for">
        {status.neverSave.length === 0 ? <p className="text-[13px] text-muted">None.</p> : null}
        <ul>
          {status.neverSave.map((o) => (
            <li key={o} className="flex items-center gap-3 py-1 text-[13px]">
              <span className="flex-1 truncate">{o}</span>
              <Btn onClick={() => api.removeNeverSave(o).then(reload, (x: unknown) => setError(cleanError(x)))}>Remove</Btn>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Security details">
        <ul className="list-disc pl-5 text-[12px] text-muted">
          <li>Encryption: AES-256-GCM per entry; key derivation: scrypt N={status.kdf?.N}, r={status.kdf?.r}, p={status.kdf?.p}.</li>
          <li>OS key store protection: {status.protection === 'kdf+safestorage' ? 'active (DPAPI on Windows)' : 'not active (master password only)'}.</li>
          <li>Autofill happens only after you pick a login from the key button, only on the exact website it was saved for, only in the main page.</li>
        </ul>
      </Card>
      <Card title="Delete the vault">
        <Warning>This permanently deletes the vault and every saved login. It cannot be undone.</Warning>
        <div className="flex gap-2">
          <input className={`${inputClass} w-40`} placeholder="Type DELETE" value={wipe} onChange={(e) => setWipe(e.target.value)} aria-label="Type DELETE to confirm" data-testid="wipe-confirm" />
          <Btn danger disabled={wipe !== 'DELETE'} data-testid="wipe-submit" onClick={() => api.wipe().then(() => { setWipe(''); reload(); }, (x: unknown) => setError(cleanError(x)))}>
            Delete vault
          </Btn>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ page
type Tab = 'logins' | 'generator' | 'backup' | 'settings';

function Vault() {
  const { data: status, error, reload } = useLoader(() => api.status());
  const [tab, setTab] = useState<Tab>('logins');
  const lastTouch = useRef(0);
  // User activity keeps the vault awake (main re-arms the idle timer); throttled to one call per 10 s.
  useEffect(() => {
    const onActivity = (): void => {
      const now = Date.now();
      if (now - lastTouch.current < 10_000) return;
      lastTouch.current = now;
      api.touch().catch(() => {});
    };
    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);
    return () => {
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, []);
  const tabBtn = (t: Tab, label: string) => (
    <button key={t} type="button" data-testid={`vtab-${t}`} onClick={() => setTab(t)} className={`rounded-lg px-3 py-1.5 text-[13px] hover:bg-hover ${tab === t ? 'bg-hover font-semibold' : ''}`}>
      {label}
    </button>
  );
  return (
    <PageShell
      title="DevVault"
      actions={
        status?.unlocked ? (
          <Btn onClick={() => api.lock().then(reload)} data-testid="vault-lock">
            <Lock size={13} className="mr-1 inline" />
            Lock now
          </Btn>
        ) : undefined
      }
    >
      <ErrorNote message={error} />
      {!status ? null : !status.initialized ? (
        <Setup status={status} onDone={reload} />
      ) : !status.unlocked ? (
        <Locked status={status} onUnlocked={reload} />
      ) : (
        <div data-testid="vault-unlocked">
          <ProtectionBadge s={status} onDetails={() => setTab('settings')} />
          <div className="mb-4 flex gap-1" role="tablist">
            {tabBtn('logins', `Logins (${status.entryCount ?? 0})`)}
            {tabBtn('generator', 'Generator')}
            {tabBtn('backup', 'Backup and import')}
            {tabBtn('settings', 'Settings')}
          </div>
          {tab === 'logins' && <Logins status={status} />}
          {tab === 'generator' && (
            <Card title="Password generator">
              <Generator />
            </Card>
          )}
          {tab === 'backup' && <Backup status={status} reload={reload} />}
          {tab === 'settings' && <Settings status={status} reload={reload} />}
        </div>
      )}
    </PageShell>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Vault />
  </StrictMode>,
);
