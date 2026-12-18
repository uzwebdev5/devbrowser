export interface ClipboardLike {
  /** Electron 45's clipboard is promise-based; plain sync implementations work too. */
  readText(): string | Promise<string>;
  writeText(text: string): void | Promise<void>;
  clear(): void | Promise<void>;
}
export interface TimerLike {
  set(fn: () => void, ms: number): unknown;
  clear(t: unknown): void;
}

export const CLIPBOARD_CLEAR_MS = 30_000;

/**
 * Manual copy of a secret: writes it to the clipboard and clears it after 30 s ONLY if the clipboard still holds
 * exactly that value (so something the user copied meanwhile is never wiped). Also clearable on lock / quit.
 * Limitation: Windows clipboard history (Win+V) and cloud clipboard may keep a copy.
 */
export class ClipboardGuard {
  private timer: unknown = null;
  private copied: string | null = null;

  constructor(
    private readonly clipboard: ClipboardLike,
    private readonly timers: TimerLike = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as NodeJS.Timeout) },
    private readonly delayMs = CLIPBOARD_CLEAR_MS,
  ) {}

  async copy(secret: string): Promise<void> {
    this.cancel();
    await this.clipboard.writeText(secret);
    this.copied = secret;
    this.timer = this.timers.set(() => void this.clearIfUnchanged(), this.delayMs);
  }

  /** Clears the clipboard if (and only if) it still contains the value we copied. Returns whether it cleared. */
  async clearIfUnchanged(): Promise<boolean> {
    const mine = this.copied;
    this.cancel();
    if (mine === null) return false;
    let current = '';
    try {
      current = await this.clipboard.readText();
    } catch {
      return false;
    }
    if (current !== mine) return false;
    await this.clipboard.clear();
    return true;
  }

  private cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.copied = null;
  }

  /** Forget a pending copy without touching the clipboard. */
  dispose(): void {
    this.cancel();
  }
}
