import { describe, expect, it } from 'vitest';
import { ReplyBroker, decideFill, evaluateCapture, type ProbedForm } from '../../electron/main/vault/autofill';
import { ClipboardGuard } from '../../electron/main/vault/clipboard-guard';
import { charsetsFor, generatePassword } from '../../electron/main/vault/generator';
import { mapImportCsv, parseCsv, toCsv } from '../../shared/vault/csv';
import { checkFormAction, isFillEligibleOrigin, isLoopbackHost, parseOrigin, registrableDomain, sameOrigin } from '../../shared/vault/origin';
import { estimateStrength, masterPasswordProblem } from '../../shared/vault/strength';
import { GENERATOR_DEFAULTS } from '../../shared/vault/types';
import { matchShortcut } from '../../shared/browser/shortcuts';


describe('generator', () => {
  it('respects length and charset and always includes every selected class', () => {
    for (let i = 0; i < 200; i++) {
      const pw = generatePassword({ ...GENERATOR_DEFAULTS, length: 12 });
      expect(pw).toHaveLength(12);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/\d/);
      expect(pw).toMatch(/[^A-Za-z0-9]/);
    }
    expect(generatePassword({ ...GENERATOR_DEFAULTS, lower: false, upper: false, symbols: false, length: 30 })).toMatch(/^\d{30}$/);
    expect(generatePassword({ ...GENERATOR_DEFAULTS, avoidAmbiguous: true, symbols: false, length: 128 })).not.toMatch(/[Il1O0o]/);
  });
  it('rejects bad options', () => {
    expect(() => generatePassword({ ...GENERATOR_DEFAULTS, length: 7 })).toThrow(RangeError);
    expect(() => generatePassword({ ...GENERATOR_DEFAULTS, length: 129 })).toThrow(RangeError);
    expect(() => generatePassword({ ...GENERATOR_DEFAULTS, lower: false, upper: false, digits: false, symbols: false })).toThrow(RangeError);
    expect(charsetsFor({ ...GENERATOR_DEFAULTS, symbols: false })).toHaveLength(3);
  });
  it('is uniform: every character of a 10-symbol set appears about equally (no modulo bias)', () => {
    const counts = new Map<string, number>();
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      const pw = generatePassword({ length: 8, lower: false, upper: false, digits: true, symbols: false, avoidAmbiguous: false });
      for (const c of pw) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const expected = (n * 8) / 10;
    expect(counts.size).toBe(10);
    for (const c of counts.values()) expect(Math.abs(c - expected) / expected).toBeLessThan(0.05);
  });
  it('uses the injected randomness only through randomInt-style calls (shuffle and picks are in range)', () => {
    const seen: number[] = [];
    const pw = generatePassword({ ...GENERATOR_DEFAULTS, length: 8 }, (n) => {
      seen.push(n);
      return n - 1;
    });
    expect(pw).toHaveLength(8);
    expect(seen.every((n) => n >= 1)).toBe(true);
  });
});

describe('strength estimator', () => {
  it('ranks obvious cases', () => {
    expect(estimateStrength('').score).toBe(0);
    expect(estimateStrength('password').score).toBe(0);
    expect(estimateStrength('Password123').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('aaaaaaaaaaaaaaaa').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('qwertyuiop').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('abcdefghijkl').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('correct horse battery staple').score).toBeGreaterThanOrEqual(3);
    expect(estimateStrength('k9$Vq2!xLm#8Zr4@').score).toBe(4);
  });
  it('master password policy: length 12 and not trivially guessable', () => {
    expect(masterPasswordProblem('short1!')).toMatch(/12/);
    expect(masterPasswordProblem('passwordpassword')).toMatch(/easy to guess/);
    expect(masterPasswordProblem('aaaaaaaaaaaaaaaa')).toMatch(/easy to guess/);
    expect(masterPasswordProblem('correct horse battery staple 42')).toBeNull();
  });
});

describe('ClipboardGuard', () => {
  const setup = (delay = 30_000) => {
    let text = '';
    const timers: { fn: () => void; ms: number; live: boolean }[] = [];
    const clip = { readText: () => text, writeText: (t: string) => void (text = t), clear: () => void (text = '') };
    const guard = new ClipboardGuard(clip, { set: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.length - 1), clear: (i) => void (timers[i as number]!.live = false) }, delay);
    return { guard, clip, timers, get text() { return text; }, set text(v: string) { text = v; } };
  };
  it('clears after 30 s only when the clipboard still holds the copied value', async () => {
    const c = setup();
    await c.guard.copy('s3cret');
    expect(c.text).toBe('s3cret');
    expect(c.timers[0]?.ms).toBe(30_000);
    c.timers[0]!.fn();
    await Promise.resolve();
    await Promise.resolve();
    expect(c.text).toBe('');
  });
  it('never wipes something the user copied afterwards', async () => {
    const c = setup();
    await c.guard.copy('s3cret');
    c.text = 'something else';
    expect(await c.guard.clearIfUnchanged()).toBe(false);
    expect(c.text).toBe('something else');
  });
  it('a second copy replaces the pending clear; dispose forgets', async () => {
    const c = setup();
    await c.guard.copy('one');
    await c.guard.copy('two');
    expect(c.timers[0]!.live).toBe(false);
    expect(c.timers[1]!.live).toBe(true);
    c.guard.dispose();
    expect(await c.guard.clearIfUnchanged()).toBe(false);
    expect(c.text).toBe('two');
  });
});

describe('origin matching', () => {
  it('normalises to scheme + host + port', () => {
    expect(parseOrigin('https://Example.COM/a/b?q#f')).toBe('https://example.com');
    expect(parseOrigin('https://example.com:443/')).toBe('https://example.com');
    expect(parseOrigin('http://example.com:80')).toBe('http://example.com');
    expect(parseOrigin('https://example.com:8443/x')).toBe('https://example.com:8443');
    expect(parseOrigin('https://user:pw@example.com/')).toBe('https://example.com');
  });
  it('rejects non-web frames', () => {
    for (const u of ['about:blank', 'data:text/html,<form>', 'blob:https://example.com/uuid', 'file:///etc/passwd', 'devbrowser://settings', 'javascript:alert(1)', '', 'not a url', 'ftp://example.com']) expect(parseOrigin(u), u).toBeNull();
  });
  it('http vs https, ports and subdomains are different origins', () => {
    const o = (u: string) => parseOrigin(u);
    expect(sameOrigin(o('https://example.com'), o('http://example.com'))).toBe(false);
    expect(sameOrigin(o('https://example.com'), o('https://example.com:8443'))).toBe(false);
    expect(sameOrigin(o('https://example.com'), o('https://www.example.com'))).toBe(false);
    expect(sameOrigin(o('https://example.com'), o('https://example.com.evil.test'))).toBe(false);
    expect(sameOrigin(o('https://example.com'), o('https://example.com.'))).toBe(false); // trailing dot is another host
    expect(sameOrigin(o('https://example.com'), o('https://notexample.com'))).toBe(false);
    expect(sameOrigin(o('https://example.com'), o('https://EXAMPLE.com:443/x'))).toBe(true);
    expect(sameOrigin(null, null)).toBe(false);
  });
  it('punycode: unicode and ASCII forms are the same origin, look-alikes are not', () => {
    expect(parseOrigin('https://münchen.de')).toBe('https://xn--mnchen-3ya.de');
    expect(sameOrigin(parseOrigin('https://münchen.de'), parseOrigin('https://xn--mnchen-3ya.de'))).toBe(true);
    expect(sameOrigin(parseOrigin('https://аpple.com'), parseOrigin('https://apple.com'))).toBe(false); // Cyrillic a
    expect(parseOrigin('https://аpple.com')).toMatch(/xn--/);
  });
  it('only https (or loopback http) is eligible for fill and save', () => {
    expect(isFillEligibleOrigin('https://example.com')).toBe(true);
    expect(isFillEligibleOrigin('http://example.com')).toBe(false);
    expect(isFillEligibleOrigin('http://localhost:3000')).toBe(true);
    expect(isFillEligibleOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isFillEligibleOrigin('http://127.0.0.1.evil.test')).toBe(false);
    expect(isFillEligibleOrigin('http://app.localhost')).toBe(true);
    expect(isFillEligibleOrigin('http://localhost.evil.test')).toBe(false);
    expect(isFillEligibleOrigin('https://example.com/path')).toBe(false); // must be a bare origin
    expect(isFillEligibleOrigin(null)).toBe(false);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('128.0.0.1')).toBe(false);
  });
});

describe('form action check', () => {
  const page = 'https://shop.example.com';
  it('allows same origin, empty action and same registrable domain', () => {
    expect(checkFormAction(page, '')).toEqual({ ok: true });
    expect(checkFormAction(page, null)).toEqual({ ok: true });
    expect(checkFormAction(page, 'https://shop.example.com/login')).toEqual({ ok: true });
    expect(checkFormAction(page, 'https://accounts.example.com/sso')).toEqual({ ok: true });
  });
  it('refuses another domain, a downgrade and odd schemes', () => {
    expect(checkFormAction(page, 'https://evil.test/steal')).toMatchObject({ ok: false, reason: 'cross-domain', actionHost: 'evil.test' });
    expect(checkFormAction(page, 'https://example.com.evil.test/')).toMatchObject({ ok: false, reason: 'cross-domain' });
    expect(checkFormAction(page, 'http://shop.example.com/login')).toMatchObject({ ok: false, reason: 'downgrade' });
    expect(checkFormAction(page, 'javascript:void(0)')).toMatchObject({ ok: false, reason: 'unsupported' });
    expect(checkFormAction(page, 'invalid:')).toMatchObject({ ok: false, reason: 'unsupported' });
  });
  it('treats multi-part public suffixes and hosting suffixes as boundaries', () => {
    expect(registrableDomain('login.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('a.b.example.com')).toBe('example.com');
    expect(registrableDomain('alice.github.io')).toBe('alice.github.io');
    expect(registrableDomain('127.0.0.1')).toBe('127.0.0.1');
    expect(checkFormAction('https://alice.github.io', 'https://mallory.github.io/x')).toMatchObject({ ok: false });
    expect(checkFormAction('https://a.example.co.uk', 'https://b.other.co.uk/x')).toMatchObject({ ok: false });
  });
});

const form = (actions: string[] = [''], index = 0): ProbedForm => ({ index, actions, hasUsername: true });

describe('decideFill (autofill policy)', () => {
  const base = { frameUrl: 'https://example.com/login', entryOrigin: 'https://example.com', forms: [form()], incognito: false, incognitoExplicit: true };
  it('fills on the exact origin', () => {
    expect(decideFill(base)).toMatchObject({ ok: true, formIndex: 0 });
  });
  it('refuses another origin (subdomain, scheme, port, lookalike)', () => {
    for (const frameUrl of ['https://www.example.com/', 'http://example.com/', 'https://example.com:8443/', 'https://example.com.evil.test/', 'https://exampIe.com/']) {
      expect(decideFill({ ...base, frameUrl }), frameUrl).toMatchObject({ ok: false });
    }
    expect(decideFill({ ...base, frameUrl: 'https://www.example.com/' })).toMatchObject({ reason: 'origin-mismatch' });
  });
  it('refuses about:blank, data:, insecure and non-web frames', () => {
    expect(decideFill({ ...base, frameUrl: 'about:blank' })).toMatchObject({ reason: 'unsupported-page' });
    expect(decideFill({ ...base, frameUrl: 'data:text/html,x' })).toMatchObject({ reason: 'unsupported-page' });
    expect(decideFill({ ...base, frameUrl: 'http://example.com/', entryOrigin: 'http://example.com' })).toMatchObject({ reason: 'not-secure' });
  });
  it('allows loopback http for developers', () => {
    expect(decideFill({ ...base, frameUrl: 'http://127.0.0.1:5000/login', entryOrigin: 'http://127.0.0.1:5000' })).toMatchObject({ ok: true });
    expect(decideFill({ ...base, frameUrl: 'http://127.0.0.1:5001/login', entryOrigin: 'http://127.0.0.1:5000' })).toMatchObject({ reason: 'origin-mismatch' });
  });
  it('warns instead of filling when the form posts to another domain', () => {
    const r = decideFill({ ...base, forms: [form(['https://evil.test/collect'])] });
    expect(r).toMatchObject({ ok: false, reason: 'form-action' });
    expect(!r.ok && r.message).toContain('evil.test');
    // a second, safe form is still usable
    expect(decideFill({ ...base, forms: [form(['https://evil.test/c'], 0), form([''], 1)] })).toMatchObject({ ok: true, formIndex: 1 });
    // a submit button with formaction to another site counts too
    expect(decideFill({ ...base, forms: [form(['', 'https://evil.test/c'])] })).toMatchObject({ ok: false });
  });
  it('refuses when there is no form, and in private windows unless the user picked the account', () => {
    expect(decideFill({ ...base, forms: [] })).toMatchObject({ reason: 'no-form' });
    expect(decideFill({ ...base, incognito: true, incognitoExplicit: false })).toMatchObject({ reason: 'incognito' });
    expect(decideFill({ ...base, incognito: true, incognitoExplicit: true })).toMatchObject({ ok: true });
  });
});

describe('evaluateCapture (save-login prompt)', () => {
  const ok = { isTabView: true, isTopFrame: true, frameUrl: 'https://example.com/login', incognito: false };
  const payload = { username: 'alice', password: 'pw', actions: [''] };
  const input = { sender: ok, payload, vaultInitialized: true, neverSave: [] as string[] };
  it('uses the origin of the sending frame, never one from the payload', () => {
    expect(evaluateCapture(input)).toMatchObject({ accept: true, origin: 'https://example.com', username: 'alice' });
    // a page-supplied origin field is rejected by the strict schema
    expect(evaluateCapture({ ...input, payload: { ...payload, origin: 'https://bank.test' } })).toMatchObject({ accept: false, reason: 'invalid-payload' });
  });
  it('ignores subframes, non-tab senders, junk payloads, no vault, incognito, never-list and ineligible origins', () => {
    expect(evaluateCapture({ ...input, sender: { ...ok, isTopFrame: false } })).toMatchObject({ accept: false });
    expect(evaluateCapture({ ...input, sender: { ...ok, isTabView: false } })).toMatchObject({ accept: false });
    expect(evaluateCapture({ ...input, payload: { username: 1 } })).toMatchObject({ accept: false });
    expect(evaluateCapture({ ...input, payload: { ...payload, password: '' } })).toMatchObject({ accept: false });
    expect(evaluateCapture({ ...input, payload: { ...payload, password: 'x'.repeat(2000) } })).toMatchObject({ accept: false });
    expect(evaluateCapture({ ...input, vaultInitialized: false })).toMatchObject({ reason: 'no-vault' });
    expect(evaluateCapture({ ...input, sender: { ...ok, incognito: true } })).toMatchObject({ reason: 'incognito' });
    expect(evaluateCapture({ ...input, neverSave: ['https://example.com'] })).toMatchObject({ reason: 'never-save' });
    for (const frameUrl of ['http://example.com/', 'about:blank', 'data:text/html,x', 'devbrowser://settings']) expect(evaluateCapture({ ...input, sender: { ...ok, frameUrl } }), frameUrl).toMatchObject({ accept: false });
  });
  it('warns when the form posts to another site but still lets the user decide', () => {
    const r = evaluateCapture({ ...input, payload: { ...payload, actions: ['https://evil.test/c'] } });
    expect(r).toMatchObject({ accept: true });
    expect(r.accept && r.warning).toContain('evil.test');
  });
});

describe('ReplyBroker', () => {
  const fakeTimers = () => {
    const t: { fn: () => void; live: boolean }[] = [];
    return { t, impl: { set: (fn: () => void) => (t.push({ fn, live: true }), t.length - 1), clear: (i: unknown) => void (t[i as number]!.live = false) } };
  };
  it('accepts only the reply from the frame the request went to', async () => {
    const { impl } = fakeTimers();
    const b = new ReplyBroker<string>(2000, impl);
    const frame = {};
    const { requestId, result } = b.begin(frame);
    expect(b.reply(requestId, {}, 'evil')).toBe(false); // another frame
    expect(b.reply('other-id', frame, 'x')).toBe(false);
    expect(b.reply(requestId, frame, 'ok')).toBe(true);
    expect(await result).toBe('ok');
    expect(b.reply(requestId, frame, 'again')).toBe(false);
  });
  it('times out with null', async () => {
    const { t, impl } = fakeTimers();
    const b = new ReplyBroker<string>(2000, impl);
    const { result } = b.begin({});
    t[0]!.fn();
    expect(await result).toBeNull();
  });
});

describe('CSV', () => {
  it('parses quotes, commas, embedded newlines, BOM and every line ending', () => {
    const text = '\ufeffname,url,username,password,note\r\n"Ex, Inc","https://example.com","al""ice","p,w","line1\nline2"\r\nplain,https://b.test,bob,pw2,\n\n';
    expect(parseCsv(text)).toEqual([
      ['name', 'url', 'username', 'password', 'note'],
      ['Ex, Inc', 'https://example.com', 'al"ice', 'p,w', 'line1\nline2'],
      ['plain', 'https://b.test', 'bob', 'pw2', ''],
    ]);
    expect(parseCsv('a,b\rc,d')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('a,"b')).toEqual([['a', 'b']]); // unterminated quote: no crash
  });
  it('round-trips through toCsv', () => {
    const rows = [['a', 'b,c', 'd"e', 'f\ng'], ['', '1', '2', '3']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it('maps Chrome, Firefox and Bitwarden exports and reports skipped rows', () => {
    const chrome = mapImportCsv(parseCsv('name,url,username,password,note\nEx,https://example.com/login,al,pw1,hi\nBad,chrome://x,u,p,\nNoPw,https://e.test,u,,\nPlain,http://insecure.test,u,p,\n'));
    expect(chrome.format).toBe('chrome');
    expect(chrome.rows).toEqual([{ title: 'Ex', origin: 'https://example.com', username: 'al', password: 'pw1', notes: 'hi' }]);
    expect(chrome.skipped.map((s) => s.line)).toEqual([3, 4, 5]);
    const ff = mapImportCsv(parseCsv('"url","username","password","httpRealm","formActionOrigin","guid"\n"https://ff.test","u","p",,"https://ff.test","{x}"\n'));
    expect(ff.format).toBe('firefox');
    expect(ff.rows[0]).toMatchObject({ origin: 'https://ff.test', title: 'ff.test' });
    const bw = mapImportCsv(parseCsv('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,0,login,Site,"n",,0,https://bw.test/a,me,pw,\n'));
    expect(bw.format).toBe('bitwarden');
    expect(bw.rows[0]).toMatchObject({ title: 'Site', origin: 'https://bw.test', username: 'me', password: 'pw', notes: 'n' });
    expect(mapImportCsv(parseCsv('foo,bar\n1,2')).rows).toEqual([]);
  });
});

describe('workspace shortcut', () => {
  it('Ctrl+Shift+digit selects a workspace by physical key', () => {
    const k = { type: 'keyDown', key: '!', code: 'Digit1', control: true, shift: true, alt: false, meta: false };
    expect(matchShortcut(k)).toBe('workspace-1');
    expect(matchShortcut({ ...k, key: '(', code: 'Digit9' })).toBe('workspace-9');
    expect(matchShortcut({ ...k, shift: false })).toBeNull();
    expect(matchShortcut({ ...k, code: 'Digit0' })).toBeNull();
    expect(matchShortcut({ ...k, alt: true })).toBeNull();
    expect(matchShortcut({ type: 'keyDown', key: 'T', control: true, shift: true, alt: false, meta: false })).toBe('reopen-closed-tab');
  });
});

describe('vault page navigation policy', () => {
  it('the user can open devbrowser://vault but a web page cannot navigate to it', async () => {
    const { isAllowedUserNavigation, isAllowedPageNavigation } = await import('../../shared/address-bar/url-policy');
    expect(isAllowedUserNavigation('devbrowser://vault')).toBe(true);
    expect(isAllowedPageNavigation('devbrowser://vault')).toBe(false);
  });
});
