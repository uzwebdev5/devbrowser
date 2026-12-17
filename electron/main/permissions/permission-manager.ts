import type { PermissionStore } from '../../../database/repositories';
import { exactOrigin } from '../../../shared/privacy/origin';
import {
  PERMISSION_DEFAULTS,
  evaluate,
  mapElectronPermission,
  requestOrigin,
  type PermissionKind,
  type PermissionSetting,
} from '../../../shared/privacy/permissions';

export interface PromptRequest {
  origin: string;
  kinds: PermissionKind[];
  wcId: number;
  incognito: boolean;
}
export interface PromptAnswer {
  decision: 'allow' | 'deny';
  remember: boolean;
}
/** Shows the prompt UI. Resolves null when nobody answered (timeout, tab closed, window closed): that means deny. */
export interface PermissionPrompter {
  ask(req: PromptRequest): Promise<PromptAnswer | null>;
}

export interface RequestInput {
  /** Electron permission name (`media`, `geolocation`, ...). */
  permission: string;
  mediaTypes?: readonly string[] | undefined;
  requestingUrl: string | undefined;
  securityOrigin?: string | undefined;
  isMainFrame: boolean;
  wcId: number;
  /** URL of the tab's top-level document. */
  topUrl: string | undefined;
}

export interface CheckInput {
  permission: string;
  /** `video` | `audio` | `unknown` for `media` checks. */
  mediaType?: string | undefined;
  /** Origin string Electron passes to the check handler. */
  requestingOrigin: string | undefined;
  requestingUrl?: string | undefined;
  isMainFrame: boolean;
  topUrl: string | undefined;
}

/**
 * Permission decisions for one session (or one incognito window). Pure and Electron-free; the Electron glue
 * only translates handler arguments into RequestInput / CheckInput.
 *
 *  - Decisions are keyed by EXACT origin (scheme + host + port); see shared/privacy/origin.ts.
 *  - `store` is SQLite for persistent sessions and a MemoryPermissionStore for incognito: remembered incognito
 *    choices therefore never reach the disk and vanish with the window.
 *  - No UI answer (no prompter, timeout, closed tab) means DENY, and nothing is remembered.
 *  - Sub-frame requests are only honoured for frames of the SAME origin as the top-level page.
 */
export class PermissionManager {
  private readonly inflight = new Map<string, Promise<boolean>>();

  constructor(
    readonly store: PermissionStore,
    private readonly opts: { incognito: boolean; prompter: PermissionPrompter | null },
  ) {}

  get incognito(): boolean {
    return this.opts.incognito;
  }

  private frameAllowed(origin: string, isMainFrame: boolean, topUrl: string | undefined): boolean {
    const top = exactOrigin(topUrl);
    if (isMainFrame) return top === null || top === origin; // main-frame requests must come from the page being shown
    return top !== null && top === origin;
  }

  /** `setPermissionRequestHandler`: may prompt. Resolves true to grant. */
  async request(input: RequestInput): Promise<boolean> {
    const mapped = mapElectronPermission(input.permission, input.mediaTypes);
    if (mapped.kind === 'deny') return false;
    const origin = requestOrigin(input.requestingUrl, input.securityOrigin);
    if (!origin) return false;
    if (mapped.kind === 'always') return true;
    if (!this.frameAllowed(origin, input.isMainFrame, input.topUrl)) return false;

    const verdict = evaluate((k) => this.store.get(origin, k), mapped.kinds);
    if (verdict.result === 'allow') return true;
    if (verdict.result === 'deny') return false;
    const prompter = this.opts.prompter;
    if (!prompter) return false;

    const key = `${input.wcId}\u0000${origin}\u0000${verdict.kinds.join(',')}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const run = (async (): Promise<boolean> => {
      let answer: PromptAnswer | null = null;
      try {
        answer = await prompter.ask({ origin, kinds: verdict.kinds, wcId: input.wcId, incognito: this.opts.incognito });
      } catch {
        answer = null;
      }
      if (!answer) return false;
      if (answer.remember) {
        const setting: PermissionSetting = answer.decision;
        for (const k of verdict.kinds) this.store.set(origin, k, setting);
      }
      return answer.decision === 'allow';
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  /** `setPermissionCheckHandler`: synchronous, never prompts. True only when allowed right now. */
  check(input: CheckInput): boolean {
    const media = input.mediaType === 'video' ? ['video'] : input.mediaType === 'audio' ? ['audio'] : undefined;
    const mapped = mapElectronPermission(input.permission, media);
    if (mapped.kind === 'deny') return false;
    const origin = exactOrigin(input.requestingUrl) ?? exactOrigin(input.requestingOrigin);
    if (!origin) return false;
    if (input.requestingOrigin && exactOrigin(input.requestingOrigin) !== origin) return false;
    if (mapped.kind === 'always') return true;
    if (!this.frameAllowed(origin, input.isMainFrame, input.topUrl)) return false;
    return evaluate((k) => this.store.get(origin, k), mapped.kinds).result === 'allow';
  }

  // ---------- pop-ups ----------
  /** Stored pop-up decision for an origin: allow, deny or undefined (default: only after a user gesture). */
  popupSetting(origin: string | null): PermissionSetting | undefined {
    return origin ? this.store.get(origin, 'popups') : undefined;
  }

  // ---------- management (settings page, shield popup) ----------
  setDecision(origin: string, kind: PermissionKind, setting: PermissionSetting): void {
    const o = exactOrigin(origin);
    if (!o) throw new Error('Not a valid website address');
    this.store.set(o, kind, setting);
  }

  list(): { origin: string; permission: PermissionKind; setting: PermissionSetting }[] {
    return this.store.list().map((r) => ({ origin: r.origin, permission: r.permission, setting: r.setting }));
  }

  revoke(origin: string, kind: PermissionKind): void {
    this.store.delete(origin, kind);
  }

  revokeOrigin(origin: string): void {
    this.store.deleteOrigin(origin);
  }

  clearAll(): void {
    this.store.clearAll();
  }

  defaultFor(kind: PermissionKind): string {
    return PERMISSION_DEFAULTS[kind];
  }
}

/** Pop-up decision. A page-opened window is allowed after a recent user gesture, or when the site is allowed. */
export const POPUP_GESTURE_WINDOW_MS = 3000;

export class PopupGate {
  private readonly gestures = new Map<string, number>();

  constructor(
    private readonly manager: () => PermissionManager | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Call on mouse-down / key-down in a tab. */
  recordGesture(tabKey: string): void {
    this.gestures.set(tabKey, this.now());
  }

  forget(tabKey: string): void {
    this.gestures.delete(tabKey);
  }

  decide(tabKey: string, openerUrl: string): 'allow' | 'block' {
    const origin = exactOrigin(openerUrl);
    const stored = this.manager()?.popupSetting(origin);
    if (stored === 'allow') return 'allow';
    if (stored === 'deny') return 'block';
    const last = this.gestures.get(tabKey);
    return last !== undefined && this.now() - last <= POPUP_GESTURE_WINDOW_MS ? 'allow' : 'block';
  }
}
