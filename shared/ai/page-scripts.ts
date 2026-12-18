/// <reference lib="dom" />
/**
 * Functions that run INSIDE a page, in an Electron isolated world (`executeJavaScriptInIsolatedWorld`): the page's
 * own scripts cannot see or alter them or their state. Each one is fully self-contained (no outer references) so it
 * can be serialised with `toString()`; they take `document` / `window` as parameters so unit tests can run them in
 * jsdom. They return plain JSON-serialisable data only; main re-validates and caps everything it receives.
 */

export interface ExtractArgs {
  maxChars: number;
}
export interface ExtractResult {
  title: string;
  lang: string;
  text: string;
  truncated: boolean;
  selection: string;
}

/** Readability-style visible text of the page (no scripts, hidden elements, form fields or passwords). */
export function extractInPage(document: Document, window: Window, args: ExtractArgs): ExtractResult {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED', 'SELECT', 'OPTION', 'OPTGROUP', 'TEXTAREA', 'INPUT', 'DATALIST', 'HEAD', 'META', 'LINK', 'AUDIO', 'VIDEO', 'MAP']);
  const INLINE = new Set(['inline', 'inline-block', 'inline-flex', 'inline-grid', 'contents', 'ruby', 'ruby-text', 'inline-table']);
  const max = args.maxChars;
  const main = document.querySelector('article, main, [role="main"]');
  const root: Element = main && (main.textContent ?? '').trim().length >= 400 ? main : (document.body ?? document.documentElement);
  const rootIsBody = root === document.body || root === document.documentElement;
  let out = '';
  let truncated = false;
  let visited = 0;

  const push = (s: string): void => {
    if (truncated || !s) return;
    if (out.length + s.length > max) {
      out += s.slice(0, max - out.length);
      truncated = true;
    } else out += s;
  };

  const hiddenStyle = (el: Element): CSSStyleDeclaration | null => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return null;
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return null;
    if (cs.opacity !== '' && parseFloat(cs.opacity) === 0) return null;
    if (cs.fontSize !== '' && parseFloat(cs.fontSize) === 0) return null;
    if (cs.textIndent !== '' && parseFloat(cs.textIndent) <= -999) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && (cs.overflow === 'hidden' || cs.position === 'absolute') && (el.textContent ?? '').length > 0 && el.children.length === 0) return null;
    if (r.right + window.scrollX < -500 || r.bottom + window.scrollY < -500) return null;
    const bg = cs.backgroundColor;
    if (cs.color !== '' && cs.color === bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return null;
    return cs;
  };

  const walk = (node: Node): void => {
    if (truncated) return;
    if (++visited > 40000) {
      truncated = true;
      return;
    }
    if (node.nodeType === 3) {
      const t = (node.nodeValue ?? '').replace(/\s+/g, ' ');
      if (t.trim()) push(t);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (SKIP.has(tag)) return;
    if (rootIsBody && (tag === 'NAV' || tag === 'FOOTER' || tag === 'ASIDE')) return;
    const cs = hiddenStyle(el);
    if (!cs) return;
    if (tag === 'BR') {
      push('\n');
      return;
    }
    if (tag === 'TD' || tag === 'TH') push(' | ');
    const block = !INLINE.has(cs.display) && tag !== 'TD' && tag !== 'TH' && tag !== 'SPAN' && tag !== 'A' && tag !== 'B' && tag !== 'I' && tag !== 'EM' && tag !== 'STRONG';
    if (block) push('\n');
    for (let c = el.firstChild; c; c = c.nextSibling) walk(c);
    if (block || tag === 'TR') push('\n');
  };
  walk(root);

  const text = out
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^ \| /gm, '')
    .trim();
  const sel = window.getSelection?.()?.toString() ?? '';
  return { title: (document.title ?? '').slice(0, 300), lang: (document.documentElement.getAttribute('lang') ?? '').slice(0, 20), text, truncated, selection: sel.slice(0, max) };
}

// ---------------------------------------------------------------- page translation
export interface CollectArgs {
  maxNodes: number;
  maxChars: number;
}
export interface CollectResult {
  items: { id: number; text: string }[];
  truncated: boolean;
  lang: string;
}

/**
 * Finds translatable text nodes and remembers them (with their original values) in the isolated world. Only
 * `nodeValue` is ever written later, so markup, layout and event handlers are untouched.
 */
export function translateCollect(document: Document, window: Window, args: CollectArgs): CollectResult {
  const KEY = '__devbrowserTranslate';
  const w = window as unknown as Record<string, unknown>;
  interface St {
    nodes: Text[];
    originals: string[];
    current: string[];
    translated: (string | null)[];
    lead: string[];
    trail: string[];
  }
  const prev = w[KEY] as St | undefined;
  if (prev) {
    prev.nodes.forEach((n, i) => {
      if (n.isConnected && n.nodeValue === prev.current[i]) n.nodeValue = prev.originals[i] ?? '';
    });
  }
  const st: St = { nodes: [], originals: [], current: [], translated: [], lead: [], trail: [] };
  w[KEY] = st;

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'KBD', 'SAMP', 'HEAD', 'TITLE']);
  const okCache = new Map<Element, boolean>();
  const elementOk = (el: Element | null): boolean => {
    if (!el) return true;
    const hit = okCache.get(el);
    if (hit !== undefined) return hit;
    let ok = true;
    if (SKIP.has(el.tagName.toUpperCase())) ok = false;
    else if (el.getAttribute('translate') === 'no' || el.classList.contains('notranslate')) ok = false;
    else if (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') ok = false;
    else if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') ok = false;
    else {
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') ok = false;
    }
    if (ok) ok = elementOk(el.parentElement);
    okCache.set(el, ok);
    return ok;
  };

  const items: { id: number; text: string }[] = [];
  let chars = 0;
  let truncated = false;
  const walker = document.createTreeWalker(document.body ?? document.documentElement, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const value = n.nodeValue ?? '';
    const core = value.trim();
    if (!core || !/\p{L}/u.test(core)) continue;
    if (!elementOk(n.parentElement)) continue;
    if (items.length >= args.maxNodes || chars + core.length > args.maxChars) {
      truncated = true;
      break;
    }
    const lead = value.slice(0, value.indexOf(core));
    const id = st.nodes.length;
    st.nodes.push(n as Text);
    st.originals.push(value);
    st.current.push(value);
    st.translated.push(null);
    st.lead.push(lead);
    st.trail.push(value.slice(lead.length + core.length));
    items.push({ id, text: core });
    chars += core.length;
  }
  return { items, truncated, lang: (document.documentElement.getAttribute('lang') ?? '').slice(0, 20) };
}

/** Writes translated strings into the remembered nodes (text only). Nodes the page changed meanwhile are skipped. */
export function translateApply(_document: Document, window: Window, args: { pairs: [number, string][] }): { applied: number } {
  const st = (window as unknown as Record<string, unknown>)['__devbrowserTranslate'] as { nodes: Text[]; current: string[]; translated: (string | null)[]; lead: string[]; trail: string[] } | undefined;
  if (!st) return { applied: 0 };
  let applied = 0;
  for (const [id, text] of args.pairs) {
    const node = st.nodes[id];
    if (!node || !node.isConnected || node.nodeValue !== st.current[id]) continue;
    const v = (st.lead[id] ?? '') + text + (st.trail[id] ?? '');
    node.nodeValue = v;
    st.current[id] = v;
    st.translated[id] = v;
    applied++;
  }
  return { applied };
}

/** Switches every translated node between its original and translated value ("Show original"). */
export function translateShow(_document: Document, window: Window, args: { mode: 'original' | 'translated' | 'reset' }): { changed: number } {
  const KEY = '__devbrowserTranslate';
  const w = window as unknown as Record<string, unknown>;
  const st = w[KEY] as { nodes: Text[]; originals: string[]; current: string[]; translated: (string | null)[] } | undefined;
  if (!st) return { changed: 0 };
  let changed = 0;
  st.nodes.forEach((node, i) => {
    const t = st.translated[i];
    if (t === null || t === undefined || !node.isConnected) return;
    const want = args.mode === 'translated' ? t : (st.originals[i] ?? '');
    if (node.nodeValue === st.current[i] && node.nodeValue !== want) {
      node.nodeValue = want;
      st.current[i] = want;
      changed++;
    }
  });
  if (args.mode === 'reset') delete w[KEY];
  return { changed };
}

/** Source text for `executeJavaScriptInIsolatedWorld`: calls `fn(document, window, args)`. */
export function pageScript<A>(fn: (document: Document, window: Window, args: A) => unknown, args: A): string {
  return `(${fn.toString()})(document, window, ${JSON.stringify(args)})`;
}
