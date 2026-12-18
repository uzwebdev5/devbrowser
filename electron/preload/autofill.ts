/**
 * DevVault page-side script (runs in the preload's ISOLATED world of the top frame of every tab).
 *
 * Trust model: the page cannot call into this script (nothing is exposed with contextBridge), cannot read what it
 * sends (ipcRenderer is not reachable from the page world) and cannot learn about the commands main sends it. It
 * reports only {username, password, form-action URLs}. It never reports an origin: main derives the origin from the
 * frame it received the message from. Reading `getAttribute` / `getComputedStyle` goes through the isolated world's
 * own bindings, so page scripts that patch prototypes cannot change what is read.
 *
 * Limits (documented): fields are filled in the same top frame only; the page can read a filled value afterwards
 * (inherent to autofill); logins made with fetch() without a form submit are not captured.
 */
import { ipcRenderer } from 'electron';

/* The preload tsconfig has no DOM lib: the few DOM members used here are typed loosely on purpose. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as unknown as { window: any; document: any; location: { protocol: string }; getComputedStyle: (e: unknown) => any };

interface LoginForm {
  root: any;
  password: any;
  username: any | null;
  actions: string[];
}

const isWebTopFrame = (() => {
  try {
    return g.window.top === g.window && (g.location.protocol === 'https:' || g.location.protocol === 'http:');
  } catch {
    return false;
  }
})();

function visible(el: any): boolean {
  try {
    if (!el || el.type === 'hidden') return false;
    if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
    const cs = g.getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) !== 0;
  } catch {
    return false;
  }
}

function resolve(raw: string | null): string {
  if (raw === null || raw === '') return '';
  try {
    return new URL(raw, g.document.baseURI).href;
  } catch {
    return 'invalid:';
  }
}

/** Every form-ish root with a VISIBLE password field, in document order. Fields outside any <form> form one pseudo-form. */
function findLoginForms(): LoginForm[] {
  const out: LoginForm[] = [];
  const pwFields: any[] = Array.from(g.document.querySelectorAll('input[type="password"]')).filter(visible);
  for (const pw of pwFields) {
    const form = pw.form ?? null;
    const root = form ?? g.document;
    if (out.some((f) => f.root === root)) continue;
    const inputs: any[] = Array.from(root.querySelectorAll('input')).filter((i: any) => visible(i) && ['text', 'email', 'tel', ''].includes((i.getAttribute('type') ?? '').toLowerCase()));
    const before = inputs.filter((i) => (i.compareDocumentPosition(pw) & 4) !== 0); // 4 = pw follows i
    const username = [...before].reverse().find((i) => /user|email|login/i.test(`${i.getAttribute('autocomplete') ?? ''} ${i.name ?? ''}`)) ?? before[before.length - 1] ?? null;
    const actions: string[] = [];
    if (form) {
      // getAttribute, not form.action: an <input name="action"> would shadow the property (DOM clobbering).
      actions.push(resolve(form.getAttribute('action')));
      for (const b of Array.from(form.querySelectorAll('[formaction]')) as any[]) actions.push(resolve(b.getAttribute('formaction')));
    } else actions.push('');
    out.push({ root, password: pw, username, actions: [...new Set(actions)] });
  }
  return out;
}

function setValue(el: any, value: string): void {
  const proto = Object.getPrototypeOf(el);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  for (const type of ['input', 'change']) el.dispatchEvent(new (g.window.Event as any)(type, { bubbles: true }));
}

if (isWebTopFrame) {
  // ---- capture: a trusted submit of a form with a filled password field ----
  g.document.addEventListener(
    'submit',
    (e: any) => {
      try {
        if (!e.isTrusted) return;
        const form = e.target;
        const pw = Array.from(form.querySelectorAll('input[type="password"]')).find((i: any) => i.value) as any;
        if (!pw) return;
        const lf = findLoginForms().find((f) => f.root === form);
        const inputs: any[] = Array.from(form.querySelectorAll('input')).filter((i: any) => ['text', 'email', 'tel', ''].includes((i.getAttribute('type') ?? '').toLowerCase()) && i.value);
        const before = inputs.filter((i) => (i.compareDocumentPosition(pw) & 4) !== 0);
        const user = lf?.username?.value ? lf.username : before[before.length - 1];
        const actions = [resolve(form.getAttribute('action')), ...(Array.from(form.querySelectorAll('[formaction]')) as any[]).map((b) => resolve(b.getAttribute('formaction')))];
        ipcRenderer.send('vault:captured', { username: String(user?.value ?? '').slice(0, 320), password: String(pw.value).slice(0, 1024), actions: [...new Set(actions)].slice(0, 8) });
      } catch {
        /* never let the capture script break the page */
      }
    },
    true,
  );

  // ---- commands from main ----
  ipcRenderer.on('vault:probe', (_e, msg: { requestId: string }) => {
    const forms = findLoginForms().map((f, index) => ({ index, actions: f.actions, hasUsername: f.username !== null }));
    ipcRenderer.send('vault:probe-reply', { requestId: String(msg.requestId), forms });
  });

  ipcRenderer.on('vault:fill', (_e, msg: { requestId: string; formIndex: number; actions: string[]; username: string; password: string }) => {
    let ok = false;
    let reason = 'No login form found';
    try {
      const f = findLoginForms()[msg.formIndex];
      if (f) {
        // The page may have changed the form since the probe: refuse unless it still posts where main checked.
        if (JSON.stringify(f.actions) !== JSON.stringify(msg.actions)) reason = 'The form changed';
        else {
          if (f.username && msg.username) setValue(f.username, msg.username);
          setValue(f.password, msg.password);
          ok = true;
          reason = '';
        }
      }
    } catch {
      reason = 'Could not fill the form';
    }
    ipcRenderer.send('vault:fill-reply', { requestId: String(msg.requestId), ok, reason });
  });
}
