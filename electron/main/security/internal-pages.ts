/** Static HTML for internal devbrowser:// pages. Pure; all dynamic text is escaped. */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BASE_CSS = `
:root{color-scheme:dark light;--bg:#14161c;--fg:#e6e8ee;--muted:#9aa1b2;--accent:#4c8dff}
@media (prefers-color-scheme: light){:root{--bg:#f6f7fb;--fg:#1b1e27;--muted:#5c6477;--accent:#2a6df4}}
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font:15px/1.5 "Segoe UI",system-ui,sans-serif}
main{max-width:520px;padding:32px;text-align:center}
h1{font-size:22px;margin:0 0 8px}
p{color:var(--muted);margin:6px 0;word-break:break-word}
a{color:var(--accent)}
code{font-family:ui-monospace,Consolas,monospace}
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${BASE_CSS}</style></head><body><main>${body}</main></body></html>`;
}

/**
 * STUB (Phase 1A). The real New Tab content (search box, speed dial,
 * bookmarks) is Phase 1B; this page only proves the internal scheme works.
 */
export function newTabHtml(): string {
  return page(
    'New Tab',
    '<h1>DevBrowser</h1><p>New Tab page placeholder. Type a URL or a search into the address bar.</p><p>(Full New Tab content ships in Phase 1B.)</p>',
  );
}

export function errorPageHtml(opts: { url: string; description: string; code: number }): string {
  const link = /^https?:\/\//i.test(opts.url) ? `<p><a href="${escapeHtml(opts.url)}">Try again</a></p>` : '';
  return page(
    'Page could not be loaded',
    `<h1>This page could not be loaded</h1><p><code>${escapeHtml(opts.url)}</code></p><p>${escapeHtml(opts.description)} (error ${opts.code})</p>${link}`,
  );
}

/** Builds devbrowser://error?... for a failed load. */
export function errorPageUrl(failedUrl: string, description: string, code: number): string {
  const q = new URLSearchParams({ url: failedUrl, desc: description, code: String(code) });
  return `devbrowser://error/?${q.toString()}`;
}
