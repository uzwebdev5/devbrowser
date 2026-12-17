import { z } from 'zod';
import { normalizeBookmarkUrl } from './url';

/** Import/export interchange tree. No ids: ids are regenerated on import. */
export interface TreeFolder {
  type: 'folder';
  name: string;
  children: TreeNode[];
}
export interface TreeLink {
  type: 'bookmark';
  title: string;
  url: string;
  /** Unix ms; informational only (Netscape ADD_DATE). */
  addedAt?: number;
}
export type TreeNode = TreeFolder | TreeLink;

export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
export const MAX_IMPORT_BOOKMARKS = 50_000;
export const MAX_IMPORT_DEPTH = 24;

export const JSON_FORMAT = 'devbrowser-bookmarks';
export const JSON_VERSION = 1;

// ---------------------------------------------------------------- JSON
const NodeSchema: z.ZodType<TreeNode> = z.lazy(() =>
  z.union([
    z.object({ type: z.literal('folder'), name: z.string().min(1).max(256), children: z.array(NodeSchema).max(MAX_IMPORT_BOOKMARKS) }).strict(),
    z
      .object({ type: z.literal('bookmark'), title: z.string().max(1024), url: z.string().min(1).max(8192), addedAt: z.number().int().positive().optional() })
      .strict(),
  ]),
);
const FileSchema = z
  .object({ format: z.literal(JSON_FORMAT), version: z.literal(JSON_VERSION), exportedAt: z.string().optional(), children: z.array(NodeSchema) })
  .strict();

export function exportJson(children: readonly TreeNode[], now: Date = new Date()): string {
  return JSON.stringify({ format: JSON_FORMAT, version: JSON_VERSION, exportedAt: now.toISOString(), children }, null, 2);
}

export type ParseResult = { ok: true; children: TreeNode[] } | { ok: false; error: string };

export function parseJson(text: string): ParseResult {
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, error: 'File too large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Not valid JSON' };
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'Not a DevBrowser bookmarks file' };
  return { ok: true, children: parsed.data.children };
}

// ---------------------------------------------------------------- Netscape HTML
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => {
    const l = e.toLowerCase();
    if (l === 'amp') return '&';
    if (l === 'lt') return '<';
    if (l === 'gt') return '>';
    if (l === 'quot') return '"';
    if (l === 'apos') return "'";
    if (l === 'nbsp') return ' ';
    const code = l.startsWith('#x') ? Number.parseInt(l.slice(2), 16) : Number.parseInt(l.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
    try {
      return String.fromCodePoint(code);
    } catch {
      return m;
    }
  });
}

export function exportNetscapeHtml(children: readonly TreeNode[]): string {
  const lines: string[] = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file. It will be read and overwritten. DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];
  const walk = (nodes: readonly TreeNode[], depth: number): void => {
    const pad = '    '.repeat(depth);
    for (const n of nodes) {
      if (n.type === 'folder') {
        lines.push(`${pad}<DT><H3>${escapeHtml(n.name)}</H3>`, `${pad}<DL><p>`);
        walk(n.children, depth + 1);
        lines.push(`${pad}</DL><p>`);
      } else {
        const add = n.addedAt ? ` ADD_DATE="${Math.floor(n.addedAt / 1000)}"` : '';
        lines.push(`${pad}<DT><A HREF="${escapeHtml(n.url)}"${add}>${escapeHtml(n.title)}</A>`);
      }
    }
  };
  walk(children, 1);
  lines.push('</DL><p>', '');
  return lines.join('\n');
}

const TOKEN = /<h3\b[^>]*>([\s\S]*?)<\/h3\s*>|<a\b([^>]*)>([\s\S]*?)<\/a\s*>|<dl\b[^>]*>|<\/dl\s*>/gi;

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

const cleanText = (s: string): string => decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/**
 * Tolerant Netscape bookmark file parser (Chrome, Firefox, Edge exports). Only `<H3>`, `<A>` and `<DL>`
 * structure is interpreted; scripts and everything else are ignored, never executed or rendered. Links that
 * are not http(s) are dropped and counted in `skipped`.
 */
export function parseNetscapeHtml(html: string): ParseResult & { skipped?: number } {
  if (html.length > MAX_IMPORT_BYTES) return { ok: false, error: 'File too large' };
  if (!/<dl\b/i.test(html)) return { ok: false, error: 'Not a bookmarks HTML file' };
  const root: TreeFolder = { type: 'folder', name: 'root', children: [] };
  const stack: TreeFolder[] = [];
  let pending: TreeFolder | null = null;
  let depth = 0;
  let count = 0;
  let skipped = 0;
  const top = (): TreeFolder => stack[stack.length - 1] ?? root;
  for (const m of html.matchAll(TOKEN)) {
    const tag = m[0].toLowerCase();
    if (tag.startsWith('<h3')) {
      const name = cleanText(m[1] ?? '').slice(0, 256) || 'Untitled folder';
      const f: TreeFolder = { type: 'folder', name, children: [] };
      top().children.push(f);
      pending = f;
    } else if (tag.startsWith('<a')) {
      const href = attr(m[2] ?? '', 'href');
      const url = href ? normalizeBookmarkUrl(decodeEntities(href).trim()) : null;
      if (!url || count >= MAX_IMPORT_BOOKMARKS) {
        skipped += 1;
        continue;
      }
      const link: TreeLink = { type: 'bookmark', title: cleanText(m[3] ?? '').slice(0, 1024) || url, url };
      const add = Number.parseInt(attr(m[2] ?? '', 'add_date') ?? '', 10);
      if (Number.isFinite(add) && add > 0) link.addedAt = add * 1000;
      top().children.push(link);
      count += 1;
    } else if (tag.startsWith('<dl')) {
      if (depth >= MAX_IMPORT_DEPTH) return { ok: false, error: 'Folders nested too deeply' };
      stack.push(pending ?? top());
      pending = null;
      depth += 1;
    } else if (depth > 0) {
      stack.pop();
      depth -= 1;
    }
  }
  return { ok: true, children: root.children, skipped };
}

export function countBookmarks(nodes: readonly TreeNode[]): number {
  let n = 0;
  for (const x of nodes) n += x.type === 'bookmark' ? 1 : countBookmarks(x.children);
  return n;
}
