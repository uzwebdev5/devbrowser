/**
 * Inactive-tab discard policy (Phase 6, SPEC 15). Pure: the tab manager feeds it facts and acts on the answer.
 * A discarded tab keeps its title, icon and address and reloads when it is activated; only the page process is freed.
 */
export interface DiscardFacts {
  active: boolean;
  pinned: boolean;
  /** webContents.isCurrentlyAudible() (also true shortly after sound stops). */
  audible: boolean;
  loading: boolean;
  url: string;
  /** Epoch ms the tab was last shown to the user. */
  lastActiveAt: number;
  /** The tab has no live page (restored but never shown) or is already discarded: nothing to free. */
  hasLivePage: boolean;
  /** The tab shows our error page (its real URL is kept elsewhere): leave it alone. */
  showingError: boolean;
  /** Page-side probe: the user has typed into a field and not submitted. `unknown` means the probe failed. */
  dirtyInput: boolean | 'unknown';
}

export type DiscardVerdict = { discard: true } | { discard: false; reason: string };

export function discardVerdict(f: DiscardFacts, now: number, idleMs: number): DiscardVerdict {
  if (f.active) return { discard: false, reason: 'active' };
  if (f.pinned) return { discard: false, reason: 'pinned' };
  if (f.audible) return { discard: false, reason: 'audible' };
  if (f.loading) return { discard: false, reason: 'loading' };
  if (!f.hasLivePage) return { discard: false, reason: 'no-live-page' };
  if (f.showingError) return { discard: false, reason: 'error-page' };
  if (!/^https?:\/\//i.test(f.url)) return { discard: false, reason: 'internal-page' };
  if (now - f.lastActiveAt < idleMs) return { discard: false, reason: 'recently-used' };
  if (f.dirtyInput !== false) return { discard: false, reason: f.dirtyInput === true ? 'unsaved-input' : 'input-unknown' };
  return { discard: true };
}

/** Runs in the page (read-only): true if any text-like field holds text the user typed and the page has not saved. */
export const DIRTY_INPUT_PROBE = `(() => {
  try {
    const fields = document.querySelectorAll('textarea, input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]):not([type=file]), [contenteditable=""], [contenteditable="true"]');
    for (const el of fields) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.value !== el.defaultValue && el.value.length > 0) return true;
      } else if (el.textContent && el.textContent.trim().length > 0) {
        return true;
      }
    }
    return false;
  } catch (e) {
    return true;
  }
})()`;
