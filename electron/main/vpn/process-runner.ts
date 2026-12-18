import { spawn } from 'node:child_process';

export interface RunOptions {
  /** Written to the child's stdin, then stdin is closed. Used for the PowerShell parameter JSON. */
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface RunResult {
  /** Exit code, or null when the process was killed or could not start. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the executable could not be started at all (missing file, not Windows). */
  spawnError: string | null;
}

/**
 * The only way DevVPN starts a process. Implementations take the executable and an ARGUMENT ARRAY: there is no
 * shell and no command string, so nothing a server list or a user types can be interpreted as shell syntax.
 * Tests replace this with a fake; the product uses `childProcessRunner`.
 */
export interface ProcessRunner {
  run(file: string, args: readonly string[], opts: RunOptions): Promise<RunResult>;
}

const MAX_OUTPUT = 512 * 1024;

export const childProcessRunner: ProcessRunner = {
  run(file, args, opts) {
    return new Promise<RunResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let child: ReturnType<typeof spawn>;
      const finish = (r: Omit<RunResult, 'stdout' | 'stderr' | 'timedOut' | 'aborted'>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        resolve({ ...r, stdout, stderr, timedOut, aborted });
      };
      const kill = (): void => {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs);
      const onAbort = (): void => {
        aborted = true;
        kill();
      };
      try {
        child = spawn(file, [...args], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) {
        clearTimeout(timer);
        resolve({ code: null, stdout: '', stderr: '', timedOut: false, aborted: false, spawnError: err instanceof Error ? err.message : 'spawn failed' });
        return;
      }
      if (opts.signal) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        if (stdout.length < MAX_OUTPUT) stdout += d;
      });
      child.stderr?.on('data', (d: string) => {
        if (stderr.length < MAX_OUTPUT) stderr += d;
      });
      child.on('error', (err) => finish({ code: null, spawnError: err.message }));
      child.on('close', (code) => finish({ code, spawnError: null }));
      child.stdin?.on('error', () => {
        /* the child exited before reading stdin */
      });
      if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
      else child.stdin?.end();
    });
  },
};
