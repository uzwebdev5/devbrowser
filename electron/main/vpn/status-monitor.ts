import type { OsConnectionStatus } from './commands';

export interface MonitorTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: MonitorTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface MonitorOptions {
  /** Reads the OS connection status. May throw (PowerShell hiccup): that counts as a failed poll, not as "dropped". */
  poll: () => Promise<OsConnectionStatus | null>;
  onStatus: (s: OsConnectionStatus | null) => void;
  /** Normal period while healthy. */
  intervalMs?: number;
  /** Backoff ceiling after consecutive failed polls. */
  maxIntervalMs?: number;
  timers?: MonitorTimers;
}

/**
 * Polls the OS for the state of one connection. Healthy polls repeat every `intervalMs`; consecutive FAILED polls double
 * the wait up to `maxIntervalMs`, so a broken PowerShell never turns into a tight loop. `onStatus(null)` is reported
 * after three failures in a row (status unknown); a single failed poll never reports a drop.
 */
export class VpnStatusMonitor {
  private handle: unknown = null;
  private running = false;
  private failures = 0;
  private readonly interval: number;
  private readonly maxInterval: number;
  private readonly timers: MonitorTimers;

  constructor(private readonly o: MonitorOptions) {
    this.interval = o.intervalMs ?? 5000;
    this.maxInterval = o.maxIntervalMs ?? 60_000;
    this.timers = o.timers ?? realTimers;
  }

  get active(): boolean {
    return this.running;
  }

  /** Current wait before the next poll (exposed for tests). */
  nextDelay(): number {
    return Math.min(this.interval * 2 ** this.failures, this.maxInterval);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.failures = 0;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.handle !== null) this.timers.clearTimeout(this.handle);
    this.handle = null;
  }

  private schedule(): void {
    if (!this.running) return;
    this.handle = this.timers.setTimeout(() => void this.tick(), this.nextDelay());
  }

  private async tick(): Promise<void> {
    this.handle = null;
    if (!this.running) return;
    try {
      const s = await this.o.poll();
      if (!this.running) return;
      this.failures = 0;
      this.o.onStatus(s);
    } catch {
      this.failures = Math.min(this.failures + 1, 10);
      if (this.running && this.failures >= 3) this.o.onStatus(null);
    }
    this.schedule();
  }
}
