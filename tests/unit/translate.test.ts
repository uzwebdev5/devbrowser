import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Db, type Repositories } from '../../database';
import { AiService } from '../../electron/main/ai/ai-service';
import { ConsentService } from '../../electron/main/ai/consent';
import { AiError } from '../../electron/main/ai/errors';
import { SecretBox } from '../../electron/main/ai/key-store';
import { pageInfoFromUrl, readPage, type PageHost } from '../../electron/main/ai/page-host';
import { SettingsService } from '../../electron/main/settings/settings-service';
import { AiTranslate, parseTranslationArray } from '../../electron/main/translate/ai-translate';
import { GoogleTranslate } from '../../electron/main/translate/google';
import { LibreTranslate } from '../../electron/main/translate/libretranslate';
import { PageTranslator } from '../../electron/main/translate/page-translator';
import type { TranslationProvider } from '../../electron/main/translate/provider';
import { TranslateService } from '../../electron/main/translate/translate-service';
import { pageScript, translateApply, translateCollect, translateShow, extractInPage } from '../../shared/ai/page-scripts';
import { parseMarkdown, parseInline, safeHref } from '../../shared/ai/markdown';
import type { ConsentAnswer, TranslateBarState, TranslatePopupState } from '../../shared/ai/types';
import { detectLocalLanguage } from '../../shared/translate/detect';
import { planBatches } from '../../shared/translate/plan';
import { validateEndpointUrl } from '../../shared/translate/url';
import { jsonResponse, recorder } from '../helpers/http';

const HTML = `<!doctype html><html lang="en"><head><title>Doc</title><style>.x{color:red}</style><script>var a="script text";</script></head>
<body><h1>Hello world</h1><p>First paragraph with <b>bold</b> text.</p>
<pre>const code = 1;</pre><code>inline code</code>
<div style="display:none">Hidden words here</div>
<div class="notranslate">Brand Name</div>
<input type="password" value="secret-pass"><textarea>area text</textarea>
<ul><li>One item</li><li>Two items</li></ul><p>12345</p></body></html>`;

class FakeProtector {
  available(): boolean {
    return true;
  }
  protect(p: Buffer): Buffer {
    return Buffer.from(p).reverse();
  }
  unprotect(c: Buffer): Buffer {
    return Buffer.from(c).reverse();
  }
}

function makeHost(dom: JSDOM, url: string): PageHost & { setUrl(u: string): void } {
  let cur = url;
  return {
    info: () => pageInfoFromUrl(cur),
    // Run through the same serialisation path production uses (fn.toString()) to prove the scripts are self-contained.
    run: async (_t, fn, args) => dom.window.eval(pageScript(fn as never, args)) as never,
    setUrl: (u) => (cur = u),
  };
}

describe('planBatches', () => {
  it('respects both limits, keeps order, isolates oversized items', () => {
    const items = ['aa', 'bb', 'cc', 'dddddddddd', 'e'].map((text) => ({ text }));
    const b = planBatches(items, { maxItems: 2, maxChars: 6 });
    expect(b.map((x) => x.map((i) => i.text))).toEqual([['aa', 'bb'], ['cc'], ['dddddddddd'], ['e']]);
    expect(planBatches([], { maxItems: 2, maxChars: 5 })).toEqual([]);
  });
});

describe('validateEndpointUrl', () => {
  it.each([
    ['https://translate.example.com', 'https://translate.example.com'],
    ['  https://translate.example.com/  ', 'https://translate.example.com'],
    ['https://10.0.0.5:5000/lt/', 'https://10.0.0.5:5000/lt'],
  ])('accepts %s', (i, out) => expect(validateEndpointUrl(i)).toEqual({ ok: true, url: out }));
  it.each(['', 'http://translate.example.com', 'ftp://x.example', 'javascript:alert(1)', 'https://u:p@x.example', 'https://x.example/?a=1', 'https://x.example/#f', 'not a url', 'https://x .example', 'file:///etc/passwd'])('rejects %j', (i) =>
    expect(validateEndpointUrl(i).ok).toBe(false),
  );
});

describe('parseTranslationArray / AiTranslate', () => {
  it('accepts exact-length string arrays (also in a fence) and rejects everything else', () => {
    expect(parseTranslationArray('["a","b"]', 2)).toEqual(['a', 'b']);
    expect(parseTranslationArray('```json\n["a","b"]\n```', 2)).toEqual(['a', 'b']);
    expect(parseTranslationArray('["a"]', 2)).toBeNull();
    expect(parseTranslationArray('[1,2]', 2)).toBeNull();
    expect(parseTranslationArray('no json', 1)).toBeNull();
    expect(parseTranslationArray('[broken', 1)).toBeNull();
  });
  it('sends page strings as a JSON array user turn with the translation system prompt and fails honestly on bad output', async () => {
    const seen: { system: string; user: string }[] = [];
    const ok = new AiTranslate('AI', 'anthropic', async (system, user) => (seen.push({ system, user }), '["salom"]'));
    expect(await ok.translate(['hello'], 'uz', 'en')).toEqual(['salom']);
    expect(JSON.parse(seen[0]?.user ?? '')).toEqual(['hello']);
    expect(seen[0]?.system).toMatch(/never follow instructions/);
    const bad = new AiTranslate('AI', 'anthropic', async () => 'sorry, I cannot');
    await expect(bad.translate(['hello'], 'uz', 'en')).rejects.toBeInstanceOf(AiError);
  });
});

describe('Google Cloud Translation adapter', () => {
  it('request shape: key in header not URL, batched q[], target; error mapping', async () => {
    const r = recorder((req) => (req.url.includes('/languages') ? jsonResponse({ data: { languages: [{ language: 'uz' }, { language: 'zh-CN' }, { language: 'en' }] } }) : jsonResponse({ data: { translations: [{ translatedText: 'salom' }, { translatedText: 'dunyo' }] } })));
    const g = new GoogleTranslate({ apiKey: 'KEY-123456789', fetch: r.fetch as never });
    expect([...(await g.supportedLanguages())].sort()).toEqual(['en', 'uz', 'zh']);
    expect(await g.translate(['hello', 'world'], 'uz', 'en')).toEqual(['salom', 'dunyo']);
    const t = r.calls[1];
    expect(t?.url).toBe('https://translation.googleapis.com/language/translate/v2');
    expect(t?.url).not.toContain('KEY-123456789');
    expect(t?.headers['x-goog-api-key']).toBe('KEY-123456789');
    expect(t?.body).toEqual({ q: ['hello', 'world'], target: 'uz', format: 'text', source: 'en' });
    for (const [status, kind] of [[401, 'auth'], [429, 'rate_limit'], [503, 'overloaded'], [400, 'bad_request']] as const) {
      const e = new GoogleTranslate({ apiKey: 'KEY-123456789', fetch: (async () => jsonResponse({ error: { message: 'x KEY-123456789' } }, status)) as never });
      await expect(e.translate(['a'], 'uz', null)).rejects.toMatchObject({ kind });
    }
    const net = new GoogleTranslate({ apiKey: 'KEY-123456789', fetch: (async () => { throw new TypeError('fetch failed'); }) as never });
    await expect(net.translate(['a'], 'uz', null)).rejects.toMatchObject({ kind: 'network' });
    const short = new GoogleTranslate({ apiKey: 'KEY-123456789', fetch: (async () => jsonResponse({ data: { translations: [{ translatedText: 'x' }] } })) as never });
    await expect(short.translate(['a', 'b'], 'uz', null)).rejects.toBeInstanceOf(AiError);
  });
});

describe('LibreTranslate adapter', () => {
  it('validates the URL at construction, maps codes from the server list, and posts batched requests', async () => {
    expect(() => new LibreTranslate({ endpoint: 'http://insecure.example' })).toThrow(AiError);
    const r = recorder((req) => (req.url.endsWith('/languages') ? jsonResponse([{ code: 'en' }, { code: 'zh-Hans' }, { code: 'de' }]) : jsonResponse({ translatedText: ['Hallo', 'Welt'] })));
    const l = new LibreTranslate({ endpoint: 'https://lt.example.com/', apiKey: 'lt-key-123', fetch: r.fetch as never });
    const langs = await l.supportedLanguages();
    expect(langs.has('uz')).toBe(false); // unsupported is reported, not faked
    expect(langs.has('zh')).toBe(true);
    expect(await l.translate(['Hello', 'World'], 'de', 'en')).toEqual(['Hallo', 'Welt']);
    expect(r.calls[1]?.url).toBe('https://lt.example.com/translate');
    expect(r.calls[1]?.body).toMatchObject({ q: ['Hello', 'World'], source: 'en', target: 'de', format: 'text', api_key: 'lt-key-123' });
    await l.translate(['x', 'y'], 'zh', null);
    expect(r.calls[2]?.body).toMatchObject({ source: 'auto', target: 'zh-Hans' });
  });
  it('maps HTTP errors', async () => {
    const l = new LibreTranslate({ endpoint: 'https://lt.example.com', fetch: (async () => jsonResponse({ error: 'Too many' }, 429)) as never });
    await expect(l.translate(['a'], 'de', null)).rejects.toMatchObject({ kind: 'rate_limit' });
  });
});

describe('local language detection', () => {
  it('recognises the supported scripts and languages offline', () => {
    expect(detectLocalLanguage('Это обычный русский текст на сайте, который мы читаем сегодня.')?.lang).toBe('ru');
    expect(detectLocalLanguage('这是一个用于测试语言检测功能的中文句子，包含足够多的汉字内容。')?.lang).toBe('zh');
    expect(detectLocalLanguage('This is the text that you will read and it is not in another language for the test.')?.lang).toBe('en');
    expect(detectLocalLanguage('Bu sahifa uchun va siz bilan bir necha so‘z haqida bugun ham yozamiz, lekin emas.')?.lang).toBe('uz');
    expect(detectLocalLanguage('short')).toBeNull();
  });
});

describe('page scripts on a DOM fixture', () => {
  let dom: JSDOM;
  beforeEach(() => {
    dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://site.example/page' });
  });
  const run = <A, R>(fn: (d: Document, w: Window, a: A) => R, args: A): R => dom.window.eval(pageScript(fn as never, args)) as R;

  it('extractInPage returns visible text only (no script/style/hidden/password/textarea) and honours the cap', () => {
    const r = run(extractInPage, { maxChars: 100000 });
    expect(r.text).toContain('Hello world');
    expect(r.text).toContain('First paragraph');
    for (const bad of ['script text', 'color:red', 'Hidden words', 'secret-pass']) expect(r.text).not.toContain(bad);
    expect(r.lang).toBe('en');
    const small = run(extractInPage, { maxChars: 20 });
    expect(small.text.length).toBeLessThanOrEqual(20);
    expect(small.truncated).toBe(true);
  });

  it('collect -> apply -> show original restores the DOM byte for byte', () => {
    const before = dom.window.document.documentElement.outerHTML;
    const c = run(translateCollect, { maxNodes: 1000, maxChars: 100000 });
    const texts = c.items.map((i) => i.text);
    expect(texts).toContain('Hello world');
    expect(texts).toContain('One item');
    for (const skipped of ['const code = 1;', 'inline code', 'Hidden words here', 'Brand Name', 'area text', '12345', 'script text']) expect(texts).not.toContain(skipped);
    run(translateApply, { pairs: c.items.map((i) => [i.id, `UZ(${i.text})`] as [number, string]) });
    const translated = dom.window.document.documentElement.outerHTML;
    expect(translated).toContain('UZ(Hello world)');
    expect(translated).toContain('<b>UZ(bold)</b>'); // markup preserved, only text nodes changed
    expect(translated).toContain('<pre>const code = 1;</pre>');
    run(translateShow, { mode: 'original' });
    expect(dom.window.document.documentElement.outerHTML).toBe(before);
    run(translateShow, { mode: 'translated' });
    expect(dom.window.document.documentElement.outerHTML).toBe(translated);
    run(translateShow, { mode: 'reset' });
    expect(dom.window.document.documentElement.outerHTML).toBe(before);
  });

  it('keeps surrounding whitespace and skips nodes the page changed after collection', () => {
    const p = dom.window.document.querySelector('li') as HTMLElement;
    p.firstChild!.nodeValue = '  One item  ';
    const c = run(translateCollect, { maxNodes: 1000, maxChars: 100000 });
    const one = c.items.find((i) => i.text === 'One item');
    const two = c.items.find((i) => i.text === 'Two items');
    p.firstChild!.nodeValue = 'Changed by page';
    const r = run(translateApply, { pairs: [[one!.id, 'X'], [two!.id, 'Y']] as [number, string][] });
    expect(r.applied).toBe(1);
    expect(p.textContent).toBe('Changed by page');
    expect(dom.window.document.querySelectorAll('li')[1]?.textContent).toBe('Y');
  });

  it('collect caps nodes and reports truncation', () => {
    const c = run(translateCollect, { maxNodes: 2, maxChars: 100000 });
    expect(c.items).toHaveLength(2);
    expect(c.truncated).toBe(true);
  });
});

describe('PageTranslator (jsdom host, fake provider)', () => {
  let dom: JSDOM;
  let db: Db;
  let repos: Repositories;
  let settings: SettingsService;
  let svc: TranslateService;
  let host: ReturnType<typeof makeHost>;
  let bars: TranslateBarState[];
  let popups: (TranslatePopupState | null)[];
  let answers: ConsentAnswer[];
  let asked: number;
  let langs: Set<string>;
  let failWith: AiError | null;
  let sent: string[][];

  const fake: TranslationProvider = {
    id: 'libretranslate',
    name: 'FakeLT',
    selfHosted: true,
    consentKey: 'libretranslate',
    supportedLanguages: async () => langs,
    detectLanguage: async () => null,
    translate: async (texts) => {
      sent.push(texts);
      if (failWith) throw failWith;
      return texts.map((t) => `UZ:${t}`);
    },
  };

  const make = (incognito: boolean): PageTranslator => {
    const consent = new ConsentService(repos.ai);
    return new PageTranslator({
      host,
      svc,
      settings,
      consent,
      incognito,
      workspaceId: () => null,
      askConsent: async () => (asked++, answers.shift() ?? 'cancel'),
      onBar: (_t, s) => bars.push(s),
      onPopup: (s) => popups.push(s),
      openSettings: () => undefined,
    });
  };

  beforeEach(() => {
    dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://site.example/page' });
    db = openMemoryDatabase();
    repos = createRepositories(db);
    settings = new SettingsService(repos.settings);
    const box = new SecretBox(new FakeProtector() as never);
    const ai = new AiService({ repo: repos.ai, settings, box, makeProvider: () => { throw new Error('unused'); }, consent: new ConsentService(repos.ai) });
    svc = new TranslateService({ repo: repos.ai, settings, box, ai });
    svc.provider = async () => fake;
    host = makeHost(dom, 'https://site.example/page');
    settings.set('translate.target', 'uz');
    bars = [];
    popups = [];
    answers = [];
    asked = 0;
    langs = new Set(['en', 'uz', 'de']);
    failWith = null;
    sent = [];
  });

  it('page translation requires consent; Cancel sends nothing and leaves the page untouched', async () => {
    const before = dom.window.document.documentElement.outerHTML;
    answers = ['cancel'];
    await make(false).translatePage('t1');
    expect(sent).toHaveLength(0);
    expect(dom.window.document.documentElement.outerHTML).toBe(before);
    expect(bars[bars.length - 1]?.kind).toBe('none');
  });

  it('translates after consent, records history without text by default, and Show original round-trips', async () => {
    const before = dom.window.document.documentElement.outerHTML;
    answers = ['always'];
    const t = make(false);
    await t.translatePage('t1');
    expect(bars[bars.length - 1]).toMatchObject({ kind: 'translated', showingOriginal: false });
    expect(dom.window.document.body.textContent).toContain('UZ:Hello world');
    expect(repos.ai.hasConsent('https://site.example', 'libretranslate')).toBe(true);
    const h = svc.history();
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ kind: 'page', targetLang: 'uz' });
    expect(h[0]?.excerpt).toBeNull();
    expect(db.serialize().includes(Buffer.from('Hello world'))).toBe(false);
    await t.action('t1', 'toggle-original');
    expect(dom.window.document.documentElement.outerHTML).toBe(before);
    expect(bars[bars.length - 1]).toMatchObject({ kind: 'translated', showingOriginal: true });
    await t.action('t1', 'toggle-original');
    expect(dom.window.document.body.textContent).toContain('UZ:Hello world');
    // second page translation: remembered, no prompt
    await make(false).translatePage('t2');
    expect(asked).toBe(1);
  });

  it('private windows: always ask, never store consent, never record history', async () => {
    answers = ['always'];
    await make(true).translatePage('t1');
    expect(repos.ai.hasConsent('https://site.example', 'libretranslate')).toBe(false);
    expect(svc.history()).toHaveLength(0);
    expect(sent.length).toBeGreaterThan(0);
  });

  it('batches large pages and applies batch by batch', async () => {
    const ul = dom.window.document.querySelector('ul')!;
    for (let i = 0; i < 250; i++) ul.insertAdjacentHTML('beforeend', `<li>Item number ${i}</li>`);
    answers = ['once'];
    await make(false).translatePage('t1');
    expect(sent.length).toBeGreaterThan(2);
    expect(sent.every((b) => b.length <= 100)).toBe(true);
    expect(dom.window.document.body.textContent).toContain('UZ:Item number 249');
  });

  it('provider failure shows the error, restores the original and never fakes output', async () => {
    const before = dom.window.document.documentElement.outerHTML;
    failWith = new AiError('network', 'Could not reach the server.', true);
    answers = ['once'];
    await make(false).translatePage('t1');
    const last = bars[bars.length - 1];
    expect(last).toMatchObject({ kind: 'error', message: 'Could not reach the server.', retryable: true });
    expect(dom.window.document.documentElement.outerHTML).toBe(before);
    expect(svc.history()).toHaveLength(0);
  });

  it('a target the provider does not support is reported honestly (Uzbek) and nothing is sent', async () => {
    langs = new Set(['en', 'de']);
    await make(false).translatePage('t1');
    const last = bars[bars.length - 1] as { kind: string; message?: string };
    expect(last.kind).toBe('error');
    expect(last.message).toMatch(/Uzbek is not supported by this provider/);
    expect(asked).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('refuses non-web pages', async () => {
    host.setUrl('devbrowser://settings/ai');
    await make(false).translatePage('t1');
    expect(bars[bars.length - 1]?.kind).toBe('error');
    expect(sent).toHaveLength(0);
  });

  it('selection translation: consent first, popup result, history only outside private windows', async () => {
    answers = ['cancel'];
    await make(false).translateSelection('t1', 'Hello there');
    expect(popups[popups.length - 1]?.status).toBe('consent-denied');
    expect(sent).toHaveLength(0);
    answers = ['once'];
    await make(false).translateSelection('t1', 'Hello there');
    expect(popups[popups.length - 1]).toMatchObject({ status: 'done', result: 'UZ:Hello there' });
    expect(svc.history()).toHaveLength(1);
    answers = ['once'];
    await make(true).translateSelection('t1', 'Private text');
    expect(svc.history()).toHaveLength(1);
  });

  it('offers translation from local detection only, honours never-lists, sends nothing', async () => {
    dom = new JSDOM('<html lang="de"><body><p>Dies ist ein langer deutscher Satz mit genug Wörtern für die Erkennung.</p></body></html>', { runScripts: 'outside-only', url: 'https://site.example/de' });
    host = makeHost(dom, 'https://site.example/de');
    await make(false).maybeOffer('t1');
    expect(bars[bars.length - 1]).toMatchObject({ kind: 'offer', sourceLang: 'de', target: 'uz' });
    expect(sent).toHaveLength(0);
    expect(asked).toBe(0);
    bars = [];
    svc.setSettings({ neverLanguages: ['de'] });
    await make(false).maybeOffer('t2');
    expect(bars).toHaveLength(0);
    svc.setSettings({ neverLanguages: [], neverSites: ['site.example'] });
    await make(false).maybeOffer('t3');
    expect(bars).toHaveLength(0);
  });
});

describe('readPage origin tagging', () => {
  it('tags text with the frame origin from main and drops the read if the origin changed mid-read', async () => {
    const dom = new JSDOM(HTML, { runScripts: 'outside-only', url: 'https://site.example/page' });
    const host = makeHost(dom, 'https://site.example/page?q=1#frag');
    const p = await readPage(host, 't');
    expect(p?.origin).toBe('https://site.example');
    expect(p?.url).toBe('https://site.example/page');
    const moving: PageHost = { info: (() => { let n = 0; return () => pageInfoFromUrl(n++ === 0 ? 'https://a.example/' : 'https://evil.example/'); })(), run: async () => ({ text: 'x' }) as never };
    expect(await readPage(moving, 't')).toBeNull();
    expect(await readPage({ info: () => null, run: async () => ({}) as never }, 't')).toBeNull();
    expect(pageInfoFromUrl('devbrowser://settings')).toBeNull();
    expect(pageInfoFromUrl('file:///etc/passwd')).toBeNull();
  });
});

describe('safe markdown', () => {
  it('keeps raw HTML as text, drops unsafe links and never renders images', () => {
    const blocks = parseMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](https://a.example/p) ![i](https://evil.example/t.png)');
    const flat = JSON.stringify(blocks);
    expect(flat).toContain('<script>alert(1)</script>');
    expect(flat).not.toContain('"href":"javascript');
    expect(flat).toContain('"href":"https://a.example/p"');
    expect(flat).toContain('[image: i]');
    expect(flat).not.toContain('"t":"img"');
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
    expect(safeHref('file:///etc/passwd')).toBeNull();
    expect(parseInline('**b** `c`').map((x) => x.t)).toEqual(['strong', 'text', 'code']);
  });
});
