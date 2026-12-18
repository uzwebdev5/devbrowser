import type { ConsentAnswer, ConsentPromptState } from '../../../shared/ai/types';

export interface ConsentStore {
  hasConsent(origin: string, provider: string): boolean;
  addConsent(origin: string, provider: string): void;
}

export type AskConsent = (prompt: Omit<ConsentPromptState, 'id'>) => Promise<ConsentAnswer>;

export interface ConsentRequest {
  origin: string;
  /** AI provider kind or translation provider id; the consent key together with the origin. */
  provider: string;
  providerName: string;
  scope: 'page' | 'selection';
  chars: number;
  incognito: boolean;
  selfHosted?: boolean;
  ask: AskConsent;
}

/**
 * Gate in front of every send of page content to an external provider. State machine:
 *   remembered "always" (normal window only)  -> granted without asking
 *   otherwise                                 -> ask: once / always / cancel
 *   always in a private window                -> treated as "once" (never stored); a stored decision is not
 *                                                honoured there either: private windows always ask.
 * No request leaves the device unless this returns true.
 */
export class ConsentService {
  constructor(private readonly store: ConsentStore) {}

  async ensure(r: ConsentRequest): Promise<boolean> {
    if (!r.incognito && this.store.hasConsent(r.origin, r.provider)) return true;
    const answer = await r.ask({ origin: r.origin, providerName: r.providerName, scope: r.scope, chars: r.chars, incognito: r.incognito, selfHosted: r.selfHosted ?? false });
    if (answer === 'cancel') return false;
    if (answer === 'always' && !r.incognito) this.store.addConsent(r.origin, r.provider);
    return true;
  }
}
