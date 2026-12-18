import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CHROME_INVOKE_CHANNELS,
  INVOKE_CHANNELS,
  OVERLAY_INVOKE_CHANNELS,
  PAGE_CHANNEL_HOSTS,
  PAGE_HOSTS,
  PAGE_INVOKE_CHANNELS,
  PANEL_INVOKE_CHANNELS,
  SIDEBAR_INVOKE_CHANNELS,
  accessFor,
} from '../../shared/ipc/channels';
import { invokeSchemas } from '../../shared/ipc/contract';
import { buildUiCsp, INTERNAL_PAGE_CSP } from '../../electron/main/security/csp';
import { resolveAssetPath } from '../../electron/main/security/asset-path';

const root = join(__dirname, '..', '..');
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}
const mainFiles = [...walk('electron'), ...walk('shared')];

// ---------------------------------------------------------------- IPC enumeration (SECURITY-REVIEW.md, IPC section)
describe('IPC audit: every channel has a strict schema and an allowed sender class', () => {
  const registered = new Set([...read('electron/main/ipc/handlers.ts').matchAll(/reg\.handle\('([^']+)'/g)].map((m) => m[1]!));

  it('every contract channel is registered exactly once, and nothing else is', () => {
    const contract = new Set<string>(INVOKE_CHANNELS);
    expect([...contract].filter((c) => !registered.has(c))).toEqual([]);
    expect([...registered].filter((c) => !contract.has(c))).toEqual([]);
    const all = [...read('electron/main/ipc/handlers.ts').matchAll(/reg\.handle\('([^']+)'/g)].map((m) => m[1]);
    expect(all.length).toBe(new Set(all).size);
    // The channel lists have no overlap between sender classes.
    expect(INVOKE_CHANNELS.length).toBe(new Set(INVOKE_CHANNELS).size);
  });

  /** Strict = every object level rejects unknown keys (catchall never) so a renderer cannot smuggle extra fields. */
  function isStrict(schema: z.ZodType): boolean {
    const def = (schema as unknown as { _zod: { def: { type: string; catchall?: z.ZodType; options?: z.ZodType[] } } })._zod.def;
    if (def.type === 'object') return (def.catchall as unknown as { _zod: { def: { type: string } } } | undefined)?._zod.def.type === 'never';
    if (def.type === 'union') return (def.options ?? []).every(isStrict);
    return false;
  }

  it('every channel has a strict top-level schema', () => {
    const loose = INVOKE_CHANNELS.filter((c) => !isStrict(invokeSchemas[c] as z.ZodType));
    expect(loose).toEqual([]);
  });

  it('every channel has an access class; page channels list at least one known host', () => {
    for (const c of INVOKE_CHANNELS) {
      const a = accessFor(c);
      expect(a, c).not.toBeNull();
      if (a?.kind === 'page') {
        expect(a.hosts.length, c).toBeGreaterThan(0);
        for (const h of a.hosts) expect(PAGE_HOSTS as readonly string[], `${c} -> ${h}`).toContain(h);
      }
    }
    expect(Object.keys(PAGE_CHANNEL_HOSTS).sort()).toEqual([...PAGE_INVOKE_CHANNELS].sort());
  });

  it('each preload exposes only channels of its own sender class', () => {
    const used = (file: string): string[] => [...read(file).matchAll(/call\('([^']+)'/g)].map((m) => m[1]!);
    const within = (file: string, allowed: readonly string[]): void => {
      const bad = used(file).filter((c) => !allowed.includes(c));
      expect(bad, file).toEqual([]);
    };
    within('electron/preload/index.ts', CHROME_INVOKE_CHANNELS);
    within('electron/preload/overlay.ts', OVERLAY_INVOKE_CHANNELS);
    within('electron/preload/panel.ts', PANEL_INVOKE_CHANNELS);
    within('electron/preload/sidebar.ts', SIDEBAR_INVOKE_CHANNELS);
    within('electron/preload/pages.ts', PAGE_INVOKE_CHANNELS);
  });

  it('the only ipcMain.on channels are the three DevVault page-script channels, each validated with zod and a tab-top-frame check', () => {
    const hits: string[] = [];
    for (const f of mainFiles) for (const m of read(f).matchAll(/ipcMain\.(?:on|once|addListener)\('([^']+)'/g)) hits.push(m[1]!);
    expect(hits.sort()).toEqual(['vault:captured', 'vault:fill-reply', 'vault:probe-reply']);
    const src = read('electron/main/vault/vault-controller.ts');
    expect(src).toMatch(/probeReplySchema\.safeParse/);
    expect(src).toMatch(/fillReplySchema\.safeParse/);
    expect(src).toMatch(/isTopFrameOfTab/);
    expect(src).toMatch(/evaluateCapture/);
  });

  it('the registry checks the sender before the schema, and the sender check requires the exact frame and origin', () => {
    const reg = read('electron/main/ipc/registry.ts');
    expect(reg.indexOf('isTrustedSender(event, channel)')).toBeGreaterThan(-1);
    expect(reg.indexOf('isTrustedSender(event, channel)')).toBeLessThan(reg.indexOf('schema.safeParse'));
    const h = read('electron/main/ipc/handlers.ts');
    expect(h).toMatch(/frame === \(sender\.mainFrame as unknown\)/);
    expect(h).toMatch(/originOf\(frame\.url \?\? ''\) === trustedUiOrigin/);
  });
});

// ---------------------------------------------------------------- Electron checklist
describe('Electron checklist (static)', () => {
  it('every WebContentsView / BaseWindow is created with sandbox, contextIsolation, no nodeIntegration, no webviewTag', () => {
    let count = 0;
    for (const f of mainFiles) {
      const src = read(f);
      for (const m of src.matchAll(/new (WebContentsView|BrowserWindow)\(\{/g)) {
        count++;
        const block = src.slice(m.index!, m.index! + 900);
        const prefs = /webPreferences:\s*\{([\s\S]*?)\n\s{4,8}\},?\n/.exec(block)?.[1] ?? block;
        expect(prefs, `${relative(root, join(root, f))}`).toMatch(/sandbox:\s*true/);
        expect(prefs, f).toMatch(/contextIsolation:\s*true/);
        expect(prefs, f).toMatch(/nodeIntegration:\s*false/);
        expect(prefs, f).toMatch(/webviewTag:\s*false/);
      }
    }
    expect(count).toBe(5); // chrome, tab, suggest overlay, panel overlay, AI sidebar
  });

  it('no dangerous webPreferences, remote module, openExternal, eval or string timers anywhere in main/preload', () => {
    const banned: [RegExp, string][] = [
      [/webSecurity:\s*false/, 'webSecurity false'],
      [/allowRunningInsecureContent:\s*true/, 'allowRunningInsecureContent'],
      [/nodeIntegrationInSubFrames:\s*true/, 'nodeIntegrationInSubFrames'],
      [/nodeIntegration:\s*true/, 'nodeIntegration true'],
      [/contextIsolation:\s*false/, 'contextIsolation false'],
      [/sandbox:\s*false/, 'sandbox false'],
      [/webviewTag:\s*true/, 'webviewTag true'],
      [/enableRemoteModule|@electron\/remote|require\('electron'\)\.remote/, 'remote module'],
      [/shell\.openExternal/, 'shell.openExternal'],
      [/\beval\(/, 'eval'],
      [/new Function\(/, 'new Function'],
      [/setTimeout\(\s*['"`]/, 'string timer'],
      [/--no-sandbox|disable-web-security|ignore-certificate-errors|allow-running-insecure-content/, 'dangerous switch'],
    ];
    const offenders: string[] = [];
    for (const f of walk('electron')) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const [re, name] of banned) if (re.test(src)) offenders.push(`${f}: ${name}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the global guards cover will-navigate, redirects, sub-frames, window.open and webviews', () => {
    const g = read('electron/main/security/guards.ts');
    for (const s of ["wc.setWindowOpenHandler(() => ({ action: 'deny' }))", "'will-attach-webview'", "'will-navigate'", "'will-redirect'", "'will-frame-navigate'"]) expect(g).toContain(s);
  });

  it('every session gets permission handlers (hardenSession) and web sessions also the DevShield/permission pipeline', () => {
    const h = read('electron/main/sessions/harden.ts');
    for (const s of ['setPermissionRequestHandler', 'setPermissionCheckHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler']) expect(h).toContain(s);
    const idx = read('electron/main/index.ts');
    // default-deny safety net for sessions nobody attached explicitly, plus the explicit ui/browsing/workspace/incognito ones
    expect(idx).toMatch(/app\.on\('session-created'/);
    expect((idx.match(/hardenSession\(/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });

  it('page code is never evaluated with data from outside, except the fixed read-only scripts', () => {
    const calls = mainFiles.flatMap((f) => [...read(f).matchAll(/\.executeJavaScript\(([^)]{0,80})/g)].map((m) => `${f}: ${m[1]}`));
    // Every call passes a named constant/builder (fixed script text), never a template literal built from page data.
    for (const c of calls) expect(c, c).not.toMatch(/`[^`]*\$\{[^}]*(url|title|text|value|input)/i);
  });
});

// ---------------------------------------------------------------- CSP and protocol handlers
describe('CSP and the devbrowser:// protocol', () => {
  it('the packaged chrome UI CSP allows no inline/eval script and no network', () => {
    const csp = buildUiCsp({ dev: false });
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
  it('internal pages: scripts from self only, no network, no framing', () => {
    expect(INTERNAL_PAGE_CSP).toContain("script-src 'self'");
    expect(INTERNAL_PAGE_CSP).not.toMatch(/script-src[^;]*unsafe/);
    expect(INTERNAL_PAGE_CSP).toContain("connect-src 'none'");
    expect(INTERNAL_PAGE_CSP).toContain("frame-ancestors 'none'");
  });
  it('every HTML response of the protocol handlers carries a CSP', () => {
    const p = read('electron/main/security/protocol.ts');
    expect(p).toMatch(/'Content-Security-Policy': INTERNAL_PAGE_CSP/);
    expect(p).toMatch(/headers\['Content-Security-Policy'\] = uiCsp/);
  });
  it('path traversal and encoding tricks never resolve', () => {
    for (const bad of ['/../secret', '/a/../../b', '/%2e%2e/x', '/%252e%252e/x', '/a%2fb', '/a\\b', '/a/%00', '//x/../y', '/.', '/a//b', '/%5c..%5cx']) {
      expect(resolveAssetPath(bad), bad).toBeNull();
    }
    expect(resolveAssetPath('/assets/index-abc.js')).toBe('assets/index-abc.js');
  });
});
