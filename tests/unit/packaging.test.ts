import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MANAGED_NAME_RE } from '../../shared/vpn/validate';

const root = join(__dirname, '..', '..');
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string; scripts: Record<string, string>; dependencies: Record<string, string>; devDependencies: Record<string, string> };

describe('electron-builder config', () => {
  const yml = read('electron-builder.yml');
  it('uses the approved app id, product name and GitHub feed, and never publishes by itself', () => {
    expect(yml).toMatch(/^appId: com\.devbrowser\.app/m);
    expect(yml).toMatch(/^productName: DevBrowser$/m);
    expect(yml).toMatch(/provider: github\s+owner: uzwebdev5\s+repo: devbrowser/);
    expect(pkg.scripts['dist:win']).toContain('--publish never');
    expect(pkg.scripts['dist:dir']).toContain('--publish never');
  });
  it('packs into asar with the native module unpacked, and rebuilds natives', () => {
    expect(yml).toMatch(/^asar: true$/m);
    expect(yml).toMatch(/asarUnpack:\s+- '\*\*\/node_modules\/better-sqlite3\/\*\*\/\*\.node'/);
    expect(yml).toMatch(/^npmRebuild: true$/m);
  });
  it('flips the security fuses', () => {
    expect(yml).toMatch(/runAsNode: false/);
    expect(yml).toMatch(/enableNodeOptionsEnvironmentVariable: false/);
    expect(yml).toMatch(/enableNodeCliInspectArguments: false/);
    expect(yml).toMatch(/enableEmbeddedAsarIntegrityValidation: true/);
    expect(yml).toMatch(/onlyLoadAppFromAsar: true/);
    expect(yml).toMatch(/enableCookieEncryption: true/);
  });
  it('contains no signing secrets and keeps files minimal', () => {
    expect(yml).not.toMatch(/^\s*(cscLink|cscKeyPassword|certificatePassword|password)\s*:/im);
    expect(yml).toMatch(/files:\s+- out\/\*\*\/\*\s+- package\.json/);
    expect(yml).toContain("'!**/*.map'");
  });
  it('NSIS is an assisted per-user installer with shortcuts that keeps user data by default', () => {
    expect(yml).toMatch(/oneClick: false/);
    expect(yml).toMatch(/perMachine: false/);
    expect(yml).toMatch(/allowToChangeInstallationDirectory: true/);
    expect(yml).toMatch(/createDesktopShortcut: always/);
    expect(yml).toMatch(/createStartMenuShortcut: true/);
    expect(yml).toMatch(/deleteAppDataOnUninstall: false/);
  });
  it('pins the packaging and updater versions exactly', () => {
    expect(pkg.devDependencies['electron-builder']).toBe('26.18.0');
    expect(pkg.dependencies['electron-updater']).toBe('6.8.11');
    expect(pkg.devDependencies['@playwright/test']).toBe('1.66.1');
  });
  it('ships only runtime dependencies (renderer libraries are bundled by Vite)', () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@anthropic-ai/sdk', '@ghostery/adblocker', 'better-sqlite3', 'electron-updater', 'zod']);
  });
});

describe('NSIS uninstall VPN cleanup', () => {
  const nsh = read('assets/branding/installer.nsh');
  // The encoded command is built from the LF form; normalise so a CRLF checkout (Windows autocrlf) cannot change the comparison.
  const ps = read('assets/branding/uninstall-vpn.ps1').replace(/\r\n/g, '\n');
  const b64 = /-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(nsh)?.[1] ?? '';
  const decoded = Buffer.from(b64, 'base64').toString('utf16le');

  it('runs exactly the reviewed fixed script', () => {
    expect(decoded).toBe(ps);
  });
  it('only touches profiles with the DevBrowser-generated name pattern and takes no input', () => {
    const m = /-cmatch '([^']+)'/.exec(ps);
    expect(m?.[1]).toBe(MANAGED_NAME_RE.source);
    expect(ps).not.toMatch(/\$args|\$input|Read-Host|param\(/i);
    expect(ps).not.toMatch(/Invoke-Expression|iex |Start-Process|Download/i);
    expect(nsh).not.toMatch(/\$\{?(Get)?Parameters|\$R0.*-EncodedCommand/);
  });
  it('asks before removing anything, defaults to keep, and skips silent runs and updates', () => {
    expect(nsh).toContain('MB_DEFBUTTON2');
    expect(nsh).toContain('/SD IDNO');
    expect(nsh).toContain('${ifNot} ${isUpdated}');
    expect(nsh).toContain('${ifNot} ${Silent}');
  });
});

describe('guarded packaged smoke switch', () => {
  it('is honoured only by a packaged app', () => {
    const src = read('electron/main/index.ts');
    expect(src).toMatch(/return app\.isPackaged && process\.env\['DEVBROWSER_SMOKE_QUIT'\] === '1'/);
  });
});
