import { describe, expect, it } from 'vitest';
import { matchShortcut, type KeyInput } from '../../shared/browser/shortcuts';
import { ZOOM_STEPS, zoomIn, zoomOut, zoomPercent } from '../../shared/browser/zoom';
import { computeLayout } from '../../electron/main/browser/layout';
import { buildUiCsp } from '../../electron/main/security/csp';
import { mimeFor, resolveAssetPath } from '../../electron/main/security/asset-path';
import { errorPageHtml, errorPageUrl, escapeHtml } from '../../electron/main/security/internal-pages';

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  type: 'keyDown', key: k, control: false, shift: false, alt: false, meta: false, ...mods,
});
const ctrl = (k: string, shift = false) => matchShortcut(key(k, { control: true, shift }));

describe('keyboard shortcuts (SPEC section 4, Part A)', () => {
  it('maps the Part A shortcuts', () => {
    expect(ctrl('t')).toBe('new-tab');
    expect(ctrl('w')).toBe('close-tab');
    expect(ctrl('T', true)).toBe('reopen-closed-tab');
    expect(ctrl('Tab')).toBe('next-tab');
    expect(ctrl('Tab', true)).toBe('previous-tab');
    expect(ctrl('l')).toBe('focus-address');
    expect(ctrl('r')).toBe('reload');
    expect(ctrl('f')).toBe('find');
    expect(ctrl('+', true)).toBe('zoom-in');
    expect(ctrl('=')).toBe('zoom-in');
    expect(ctrl('-')).toBe('zoom-out');
    expect(ctrl('0')).toBe('zoom-reset');
  });
  it('maps the Phase 1B page shortcuts', () => {
    expect(ctrl('d')).toBe('bookmark-page');
    expect(ctrl('h')).toBe('open-history');
    expect(ctrl('j')).toBe('open-downloads');
    expect(ctrl('O', true)).toBe('open-bookmarks');
  });
  it('does not claim unrelated or later-phase keys', () => {
    expect(ctrl('N', true)).toBe('new-incognito-window');
    expect(ctrl('Q', true)).toBeNull();
    expect(ctrl('c')).toBeNull();
    expect(matchShortcut(key('t'))).toBeNull();
    expect(matchShortcut(key('t', { control: true, alt: true }))).toBeNull();
    expect(matchShortcut({ ...key('t', { control: true }), type: 'keyUp' })).toBeNull();
  });
  it('maps navigation and fullscreen helpers', () => {
    expect(matchShortcut(key('F11'))).toBe('toggle-fullscreen');
    expect(matchShortcut(key('F5'))).toBe('reload');
    expect(matchShortcut(key('ArrowLeft', { alt: true }))).toBe('back');
    expect(matchShortcut(key('ArrowRight', { alt: true }))).toBe('forward');
  });
});

describe('zoom steps', () => {
  it('steps in and out through the table and clamps', () => {
    expect(zoomIn(1)).toBe(1.1);
    expect(zoomOut(1)).toBe(0.9);
    expect(zoomIn(5)).toBe(5);
    expect(zoomOut(0.25)).toBe(0.25);
    expect(zoomIn(1.05)).toBe(1.1);
    expect(zoomOut(1.05)).toBe(1);
    expect(zoomPercent(1.25)).toBe(125);
    expect(ZOOM_STEPS).toContain(1);
  });
});

describe('layout', () => {
  it('places page content below the chrome inset', () => {
    const l = computeLayout({ width: 1000, height: 700, topInset: 80, htmlFullscreen: false });
    expect(l.content).toEqual({ x: 0, y: 80, width: 1000, height: 620 });
    expect(l.chrome).toEqual({ x: 0, y: 0, width: 1000, height: 700 });
    expect(l.chromeVisible).toBe(true);
  });
  it('fills the window and hides chrome in HTML fullscreen', () => {
    const l = computeLayout({ width: 1000, height: 700, topInset: 80, htmlFullscreen: true });
    expect(l.content).toEqual({ x: 0, y: 0, width: 1000, height: 700 });
    expect(l.chromeVisible).toBe(false);
  });
  it('docks the DevAI sidebar on the right and shrinks the page view', () => {
    const l = computeLayout({ width: 1000, height: 700, topInset: 80, htmlFullscreen: false, rightInset: 380 });
    expect(l.content).toEqual({ x: 0, y: 80, width: 620, height: 620 });
    expect(l.sidebar).toEqual({ x: 620, y: 80, width: 380, height: 620 });
    expect(computeLayout({ width: 1000, height: 700, topInset: 80, htmlFullscreen: true, rightInset: 380 }).sidebar.width).toBe(0);
    expect(computeLayout({ width: 400, height: 700, topInset: 80, htmlFullscreen: false, rightInset: 380 }).content.width).toBe(200);
  });
  it('never produces negative sizes', () => {
    const l = computeLayout({ width: 100, height: 50, topInset: 400, htmlFullscreen: false });
    expect(l.content.height).toBe(0);
  });
});

describe('security helpers', () => {
  it('prod CSP forbids remote scripts, eval, inline scripts and connections', () => {
    const csp = buildUiCsp({ dev: false });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
  it('dev CSP only adds the dev server origin', () => {
    const csp = buildUiCsp({ dev: true, devServerOrigin: 'http://localhost:5173' });
    expect(csp).toContain('http://localhost:5173');
    expect(csp).toContain('ws://localhost:5173');
  });
  it('asset paths reject traversal, absolute, encoded and NUL paths', () => {
    expect(resolveAssetPath('/')).toBe('index.html');
    expect(resolveAssetPath('/index.html')).toBe('index.html');
    expect(resolveAssetPath('/assets/a.js')).toBe('assets/a.js');
    for (const p of ['/../secret', '/a/../../b', '/%2e%2e/x', '/..%2fx', '/a%00b', '/a\\b', '//etc/passwd/..', '/%252e%252e/x', '/a//b']) {
      expect(resolveAssetPath(p)).toBeNull();
    }
    expect(mimeFor('assets/a.js')).toContain('javascript');
    expect(mimeFor('a.exe')).toBeNull();
  });
  it('internal pages escape dynamic content', () => {
    expect(escapeHtml('<img src=x onerror=1>"\'&')).toBe('&lt;img src=x onerror=1&gt;&quot;&#39;&amp;');
    const html = errorPageHtml({ url: 'https://a.com/"><script>1</script>', description: '<b>x</b>', code: -105 });
    expect(html).not.toContain('<script>1');
    expect(html).not.toContain('<b>x');
    expect(errorPageUrl('https://a.com', 'ERR_NAME_NOT_RESOLVED', -105)).toBe(
      'devbrowser://error/?url=https%3A%2F%2Fa.com&desc=ERR_NAME_NOT_RESOLVED&code=-105',
    );
  });
});
