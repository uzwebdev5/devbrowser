import { z } from 'zod';
import { checkFormAction, isFillEligibleOrigin, parseOrigin } from '../../../shared/vault/origin';

export interface ProbedForm {
  index: number;
  actions: string[];
  hasUsername: boolean;
}

export type FillRefusal = 'unsupported-page' | 'not-secure' | 'origin-mismatch' | 'no-form' | 'form-action' | 'incognito';

export type FillDecision =
  | { ok: true; formIndex: number; actions: string[] }
  | { ok: false; reason: FillRefusal; message: string };

export interface FillInput {
  /** URL of the tab's TOP frame right now (read by main from the frame, never taken from the page). */
  frameUrl: string;
  /** Origin the chosen entry was saved for. */
  entryOrigin: string;
  forms: readonly ProbedForm[];
  incognito: boolean;
  /** The user explicitly chose to fill in a private window (selected an account from the key menu). */
  incognitoExplicit: boolean;
}

/**
 * The policy for "may these credentials go into this page?" (SECURITY.md autofill rules). Pure. Callers must have
 * obtained `frameUrl` and `forms` from the live top frame at the time of the user's action.
 */
export function decideFill(i: FillInput): FillDecision {
  if (i.incognito && !i.incognitoExplicit) return { ok: false, reason: 'incognito', message: 'Autofill in a private window needs you to pick the account yourself.' };
  const origin = parseOrigin(i.frameUrl);
  if (!origin) return { ok: false, reason: 'unsupported-page', message: 'DevVault only fills web pages (http or https).' };
  if (!isFillEligibleOrigin(origin)) return { ok: false, reason: 'not-secure', message: 'DevVault does not fill on pages that are not https.' };
  if (origin !== i.entryOrigin) return { ok: false, reason: 'origin-mismatch', message: `This login is saved for ${i.entryOrigin}, not ${origin}.` };
  if (i.forms.length === 0) return { ok: false, reason: 'no-form', message: 'No login form with a password field was found on this page.' };
  let firstBad: string | null = null;
  for (const f of i.forms) {
    let bad: string | null = null;
    for (const a of f.actions) {
      const v = checkFormAction(origin, a);
      if (!v.ok) {
        bad = v.reason === 'downgrade' ? 'This form would send the password over an insecure connection.' : v.actionHost ? `This form sends the password to ${v.actionHost}, a different site.` : 'This form submits in an unsupported way.';
        break;
      }
    }
    if (bad === null) return { ok: true, formIndex: f.index, actions: f.actions };
    firstBad ??= bad;
  }
  return { ok: false, reason: 'form-action', message: `${firstBad ?? 'The form is not safe to fill.'} Nothing was filled.` };
}

// ------------------------------------------------------------ messages from the page script (UNTRUSTED payloads)
export const captureSchema = z.object({ username: z.string().max(320), password: z.string().min(1).max(1024), actions: z.array(z.string().max(2048)).max(8) }).strict();
export const probeReplySchema = z.object({
  requestId: z.string().min(1).max(64),
  forms: z.array(z.object({ index: z.number().int().min(0).max(64), actions: z.array(z.string().max(2048)).max(8), hasUsername: z.boolean() }).strict()).max(32),
}).strict();
export const fillReplySchema = z.object({ requestId: z.string().min(1).max(64), ok: z.boolean(), reason: z.string().max(200) }).strict();

export interface CaptureInput {
  /** What main knows about the sending frame. */
  sender: { isTabView: boolean; isTopFrame: boolean; frameUrl: string; incognito: boolean };
  payload: unknown;
  vaultInitialized: boolean;
  neverSave: readonly string[];
}
export type CaptureDecision =
  | { accept: true; origin: string; username: string; password: string; warning: string | null }
  | { accept: false; reason: string };

/**
 * Whether a captured login becomes a save prompt. The origin comes from main (`frameUrl` of the sending top frame),
 * never from the payload. Incognito never prompts (documented).
 */
export function evaluateCapture(i: CaptureInput): CaptureDecision {
  if (!i.sender.isTabView || !i.sender.isTopFrame) return { accept: false, reason: 'not-top-frame' };
  const parsed = captureSchema.safeParse(i.payload);
  if (!parsed.success) return { accept: false, reason: 'invalid-payload' };
  if (!i.vaultInitialized) return { accept: false, reason: 'no-vault' };
  if (i.sender.incognito) return { accept: false, reason: 'incognito' };
  const origin = parseOrigin(i.sender.frameUrl);
  if (!isFillEligibleOrigin(origin)) return { accept: false, reason: 'ineligible-origin' };
  if (i.neverSave.includes(origin)) return { accept: false, reason: 'never-save' };
  let warning: string | null = null;
  for (const a of parsed.data.actions) {
    const v = checkFormAction(origin, a);
    if (!v.ok) {
      warning = v.actionHost ? `This form sends your password to ${v.actionHost}, a different site.` : 'This form submits in an unusual way.';
      break;
    }
  }
  return { accept: true, origin, username: parsed.data.username, password: parsed.data.password, warning };
}

/** Request/response correlation for main -> page-script round trips (probe, fill). */
export class ReplyBroker<T> {
  private readonly pending = new Map<string, { frameKey: unknown; resolve: (v: T | null) => void; timer: unknown }>();
  private seq = 0;

  constructor(
    private readonly timeoutMs = 2000,
    private readonly timers: { set(fn: () => void, ms: number): unknown; clear(t: unknown): void } = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as NodeJS.Timeout) },
  ) {}

  /** Registers a request bound to `frameKey` (the exact frame the command is sent to). Resolves null on timeout. */
  begin(frameKey: unknown): { requestId: string; result: Promise<T | null> } {
    const requestId = `r${++this.seq}-${Math.random().toString(36).slice(2, 10)}`;
    const result = new Promise<T | null>((resolve) => {
      const timer = this.timers.set(() => {
        this.pending.delete(requestId);
        resolve(null);
      }, this.timeoutMs);
      this.pending.set(requestId, { frameKey, resolve, timer });
    });
    return { requestId, result };
  }

  /** A reply counts only if it comes from the very frame the request went to. */
  reply(requestId: string, frameKey: unknown, value: T): boolean {
    const p = this.pending.get(requestId);
    if (!p || p.frameKey !== frameKey) return false;
    this.pending.delete(requestId);
    this.timers.clear(p.timer);
    p.resolve(value);
    return true;
  }
}
