import { describe, expect, it } from 'vitest';
import { SEARCH_ENGINES, buildSearchUrl, getSearchEngine } from '../../shared/address-bar/search-engines';
import { resolveInput } from '../../shared/address-bar/resolve-input';
import { collectSuggestions, type SuggestionProvider } from '../../shared/address-bar/suggestions';

const ddg = getSearchEngine('duckduckgo');
const url = (s: string) => {
  const r = resolveInput(s, ddg);
  return r.kind === 'invalid' ? `invalid:${r.reason}` : r.url;
};

describe('search engines', () => {
  it('defaults to DuckDuckGo and lists Brave, Google, Bing (D6)', () => {
    expect(getSearchEngine('nonsense').id).toBe('duckduckgo');
    expect(SEARCH_ENGINES.map((e) => e.id)).toEqual(['duckduckgo', 'brave', 'google', 'bing']);
  });
  it('encodes the query', () => {
    expect(buildSearchUrl(ddg, 'a b&c=d')).toBe('https://duckduckgo.com/?q=a%20b%26c%3Dd');
  });
});

describe('resolveInput: URL vs search', () => {
  it('keeps explicit http/https URLs', () => {
    expect(url('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(url('http://example.com')).toBe('http://example.com/');
  });
  it('normalizes bare domains to https', () => {
    expect(url('example.com')).toBe('https://example.com/');
    expect(url('  www.example.co.uk/path ')).toBe('https://www.example.co.uk/path');
    expect(url('example.com:8443/x')).toBe('https://example.com:8443/x');
  });
  it('uses http for localhost and IPs', () => {
    expect(url('localhost:3000')).toBe('http://localhost:3000/');
    expect(url('localhost')).toBe('http://localhost/');
    expect(url('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x');
    expect(url('192.168.1.1')).toBe('http://192.168.1.1/');
    expect(url('[::1]:3000')).toBe('http://[::1]:3000/');
  });
  it('treats other text as search', () => {
    expect(url('hello world')).toBe('https://duckduckgo.com/?q=hello%20world');
    expect(url('cats')).toBe('https://duckduckgo.com/?q=cats');
    expect(url('what is 1.5 + 2')).toBe('https://duckduckgo.com/?q=what%20is%201.5%20%2B%202');
    expect(url('note: buy milk')).toBe('https://duckduckgo.com/?q=note%3A%20buy%20milk');
    expect(url('me@example.com')).toBe('https://duckduckgo.com/?q=me%40example.com');
  });
  it('uses the selected engine', () => {
    const r = resolveInput('cats', getSearchEngine('google'));
    expect(r).toEqual({ kind: 'search', query: 'cats', url: 'https://www.google.com/search?q=cats' });
  });
  it('allows known internal pages only', () => {
    expect(url('devbrowser://newtab')).toBe('devbrowser://newtab');
    expect(url('devbrowser://settings/privacy')).toBe('devbrowser://settings/privacy');
    expect(url('devbrowser://app/index.html')).toBe('invalid:blocked-scheme');
    expect(url('devbrowser://nonexistent')).toBe('invalid:blocked-scheme');
  });
});

describe('resolveInput: dangerous input', () => {
  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'file://C:/Windows/win.ini',
    'vbscript:msgbox(1)',
    'blob:https://example.com/uuid',
    'about:blank',
    'chrome://settings',
    'view-source:https://example.com',
    'ftp://example.com',
    'mailto:a@b.c',
    'ms-msdt:/id',
    'ws://example.com',
  ])('rejects %s', (input) => {
    expect(resolveInput(input, ddg)).toEqual({ kind: 'invalid', reason: 'blocked-scheme' });
  });
  it('rejects embedded credentials, control characters, empty and oversized input', () => {
    expect(url('https://google.com@evil.com')).toBe('invalid:embedded-credentials');
    expect(url('http://user:pw@example.com')).toBe('invalid:embedded-credentials');
    expect(url('')).toBe('invalid:empty');
    expect(url('   ')).toBe('invalid:empty');
    expect(url('exa\u0000mple.com')).toBe('invalid:control-characters');
    expect(url('a'.repeat(9000))).toBe('invalid:too-long');
  });
});

describe('suggestion provider interface', () => {
  const provider = (urls: string[], source: SuggestionProvider['source']): SuggestionProvider => ({
    source,
    suggest: async () => urls.map((u) => ({ source, title: u, url: u })),
  });
  it('merges, de-duplicates and limits', async () => {
    const out = await collectSuggestions([provider(['a', 'b'], 'history'), provider(['b', 'c'], 'bookmark')], 'x', 3);
    expect(out.map((s) => s.url)).toEqual(['a', 'b', 'c']);
  });
  it('ignores failing providers and empty queries', async () => {
    const bad: SuggestionProvider = { source: 'history', suggest: () => Promise.reject(new Error('x')) };
    expect(await collectSuggestions([bad, provider(['a'], 'bookmark')], 'x', 5)).toHaveLength(1);
    expect(await collectSuggestions([provider(['a'], 'bookmark')], '  ', 5)).toEqual([]);
  });
});
