import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';

export const ROOT = resolve(__dirname, '..', '..');

/** Local fixture web server: records every request path so tests can prove what was (not) fetched. */
export interface Fixture {
  port: number;
  hits: Map<string, number>;
  url(path: string, host?: string): string;
  close(): Promise<void>;
}

export async function startFixture(): Promise<Fixture> {
  const hits = new Map<string, number>();
  const page = (title: string, body = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const send = (type: string, body: string): void => {
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    if (path === '/ad-page') {
      // The "ad" is a third-party image on ads.localhost (blocked by the ads.txt fixture list); /ok.png is first party.
      const port = (server.address() as AddressInfo).port;
      return send('text/html', page('Ad Page', `<img src="http://ads.localhost:${port}/fixture-banner/banner.png" width="10" height="10"><img src="/ok.png" width="10" height="10">`));
    }
    if (path === '/form-page') return send('text/html', page('Form Page', '<form><input id="name" type="text"><textarea id="note"></textarea></form>'));
    if (path.endsWith('.png')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      return void res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
    }
    const m = /^\/page-(\w+)$/.exec(path);
    if (m) return send('text/html', page(`Page ${m[1]}`, `<p>fixture ${m[1]}</p>`));
    if (path === '/') return send('text/html', page('Fixture Home'));
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    hits,
    // `localhost` (not 127.0.0.1) so the pages are http://localhost:PORT, a regular secure-enough host for tests.
    url: (path, host = 'localhost') => `http://${host}:${port}${path}`,
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}

export interface Launched {
  app: ElectronApplication;
  userData: string;
  controlPort: number;
  /** The chrome UI window (tab strip + toolbar) of the first browser window. */
  chrome(): Promise<Page>;
  /** First tab page whose URL contains `fragment`. */
  tab(fragment: string): Promise<Page>;
  control<T = unknown>(path: string, body?: unknown): Promise<T>;
  /** Closes the app the orderly way (window close, clean-shutdown flag set). */
  quit(): Promise<void>;
  /** Kills the process the hard way (simulates a crash: no clean-shutdown flag). */
  crash(): Promise<void>;
}

const running = new Set<number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Kills a process AND its children (Electron's GPU/utility/renderer processes hold profile files open), then waits until it is gone. */
export async function killTree(pid: number): Promise<void> {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else {
      // Children first (pkill -P), then the parent.
      try {
        execFileSync('pkill', ['-KILL', '-P', String(pid)], { stdio: 'ignore' });
      } catch {
        /* no children */
      }
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  // Give the OS a moment to release the file handles of the dead tree.
  await new Promise((r) => setTimeout(r, process.platform === 'win32' ? 1500 : 200));
}

/** Kills every app still running (call from afterAll so nothing keeps the Playwright worker alive). */
export async function killAll(): Promise<void> {
  for (const pid of [...running]) {
    await killTree(pid);
    running.delete(pid);
  }
}

let nextPort = 47600 + Math.floor(Math.random() * 300);

export async function launch(opts: { userData?: string; env?: Record<string, string> } = {}): Promise<Launched> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'devbrowser-e2e-'));
  const controlPort = nextPort++;
  const app = await electron.launch({
    // require('electron') returns the binary path and downloads it first if it is missing.
    executablePath: createRequire(__filename)('electron') as unknown as string,
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), join(ROOT, 'out', 'main', 'index.js'), `--user-data-dir=${userData}`],
    env: {
      ...process.env,
      DEVBROWSER_TEST: '1',
      DEVBROWSER_TEST_CONTROL_PORT: String(controlPort),
      // Filter lists come from local fixture files, never the network (the app ignores this variable when packaged).
      DEVBROWSER_TEST_LISTS: JSON.stringify({
        'https://easylist.to/easylist/easylist.txt': join(ROOT, 'tests', 'fixtures', 'filters', 'ads.txt'),
        'https://easylist.to/easylist/easyprivacy.txt': join(ROOT, 'tests', 'fixtures', 'filters', 'trackers.txt'),
        'https://ublockorigin.github.io/uAssets/filters/badware.txt': join(ROOT, 'tests', 'fixtures', 'filters', 'malicious.txt'),
      }),
      ...opts.env,
    } as Record<string, string>,
    timeout: 60_000,
  });
  const appPid = app.process().pid;
  if (appPid) running.add(appPid);
  const findPage = async (match: (url: string) => boolean): Promise<Page> => {
    for (let i = 0; i < 100; i++) {
      const p = app.windows().find((w) => match(w.url()));
      if (p) return p;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('page not found');
  };
  const l: Launched = {
    app,
    userData,
    controlPort,
    chrome: () => findPage((u) => u.startsWith('devbrowser://app/index.html')),
    tab: (fragment) => findPage((u) => u.includes(fragment) && !u.startsWith('devbrowser://app/')),
    async control(path, body) {
      for (let i = 0; i < 50; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${controlPort}${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) });
          return (await r.json()) as never;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      throw new Error('control server unreachable');
    },
    async quit() {
      const proc = app.process();
      const exited = new Promise<void>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
        proc.once('exit', () => resolve());
        setTimeout(resolve, 20_000);
      });
      // Close the window through Electron so the 'close' handler (session snapshot + clean flag) runs.
      await app
        .evaluate(({ BaseWindow }) => {
          BaseWindow.getAllWindows().forEach((w) => w.close());
        })
        .catch(() => undefined);
      const t0 = Date.now();
      await exited;
      if (proc.pid) {
        if (alive(proc.pid)) await killTree(proc.pid);
        running.delete(proc.pid);
        await new Promise((r) => setTimeout(r, process.platform === 'win32' ? 1500 : 0));
      }
      if (process.env['E2E_DEBUG']) console.log('quit waited', Date.now() - t0, 'exitCode', proc.exitCode);
    },
    async crash() {
      const proc = app.process();
      const exited = new Promise<void>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
        proc.once('exit', () => resolve());
        setTimeout(resolve, 20_000);
      });
      if (proc.pid) {
        await killTree(proc.pid);
        running.delete(proc.pid);
      }
      await exited;
    },
  };
  return l;
}

/** Removes a profile directory. Never throws: a cleanup failure must not mask the real test result. */
export function cleanup(userData: string): void {
  try {
    rmSync(userData, { recursive: true, force: true, maxRetries: 30, retryDelay: 300 });
  } catch (e) {
    console.warn('e2e cleanup warning:', userData, e instanceof Error ? e.message : e);
  }
}

/** Read-only look into the profile database (use only after the app has quit, so WAL is checkpointed or readable). */
export function queryDb<T = Record<string, unknown>>(userData: string, sql: string, ...params: unknown[]): T[] {
  const db = new Database(join(userData, 'devbrowser.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

/** Runs `window.devbrowser` (chrome UI API) calls from the chrome page. */
export async function chromeApi<T>(chrome: Page, fn: string): Promise<T> {
  return chrome.evaluate(`(async () => { const api = window.devbrowser; return (${fn})(api); })()`) as Promise<T>;
}
