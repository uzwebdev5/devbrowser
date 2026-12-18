import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';

export const CRASH_LOG_MAX_BYTES = 128 * 1024;

export interface CrashEvent {
  /** `renderer` (a tab's page process) or the Chromium child-process type (GPU, Utility, ...). */
  kind: string;
  reason: string;
  exitCode: number;
  /** Process display name when Chromium gives one (utility processes). */
  name?: string;
}

/**
 * One line per crash in `<userData>/crash.log`: time, kind, reason and exit code. No URLs, titles or page content are
 * ever written (privacy), and the file is capped. Used for renderer, GPU and utility process exits.
 */
export function formatCrashLine(e: CrashEvent, now: Date): string {
  const clean = (s: string): string => s.replace(/[^\w .:/()-]/g, '?').slice(0, 80);
  return `${now.toISOString()} ${clean(e.kind)}${e.name ? ` (${clean(e.name)})` : ''} reason=${clean(e.reason)} exitCode=${Number.isFinite(e.exitCode) ? e.exitCode : -1}\n`;
}

export class CrashLog {
  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
    private readonly echo: (line: string) => void = (l) => console.error(`[crash] ${l.trim()}`),
  ) {}

  record(e: CrashEvent): void {
    const line = formatCrashLine(e, this.now());
    this.echo(line);
    try {
      if (existsSync(this.file) && statSync(this.file).size > CRASH_LOG_MAX_BYTES) {
        const keep = readFileSync(this.file, 'utf8').slice(-CRASH_LOG_MAX_BYTES / 2);
        writeFileSync(this.file, keep.slice(keep.indexOf('\n') + 1));
      }
      appendFileSync(this.file, line);
    } catch {
      /* logging must never take the browser down */
    }
  }
}
