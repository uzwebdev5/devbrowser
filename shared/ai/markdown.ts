/**
 * Tiny, safe Markdown parser for model output. It produces a plain data tree that the UI renders with React
 * elements (text nodes only): there is no HTML pass-through anywhere, so raw HTML in an answer is shown as text.
 * Links are kept only for http(s) URLs (the UI opens them in a NEW tab through main); `javascript:`, `data:`,
 * `file:` and relative links become plain text; images are never rendered (no remote fetch, no exfiltration via
 * image URLs): they appear as "[image: alt]".
 */
export type Inline =
  | { t: 'text'; text: string }
  | { t: 'strong'; children: Inline[] }
  | { t: 'em'; children: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'link'; href: string; children: Inline[] };

export type Block =
  | { t: 'p'; inline: Inline[] }
  | { t: 'h'; level: 1 | 2 | 3 | 4; inline: Inline[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'ol'; items: Inline[][] }
  | { t: 'quote'; inline: Inline[] }
  | { t: 'hr' };

export function safeHref(raw: string): string | null {
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s) || s.length > 2048 || /[\s\u0000-\u001f]/.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = (): void => {
    if (buf) out.push({ t: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^`([^`\n]+)`/.exec(rest))) {
      flush();
      out.push({ t: 'code', text: m[1] as string });
      i += m[0].length;
    } else if ((m = /^!\[([^\]\n]*)\]\(([^)\n]*)\)/.exec(rest))) {
      buf += `[image: ${m[1] || 'omitted'}]`;
      i += m[0].length;
    } else if ((m = /^\[([^\]\n]+)\]\(([^)\n]*)\)/.exec(rest))) {
      const href = safeHref(m[2] as string);
      if (href && depth < 3) {
        flush();
        out.push({ t: 'link', href, children: parseInline(m[1] as string, depth + 1) });
      } else buf += m[1] as string;
      i += m[0].length;
    } else if (depth < 4 && (m = /^\*\*([^*\n]+?)\*\*/.exec(rest))) {
      flush();
      out.push({ t: 'strong', children: parseInline(m[1] as string, depth + 1) });
      i += m[0].length;
    } else if (depth < 4 && (m = /^(?:\*([^*\s][^*\n]*?)\*|_([^_\s][^_\n]*?)_)/.exec(rest)) && (i === 0 || /[\s(]/.test(src[i - 1] as string))) {
      flush();
      out.push({ t: 'em', children: parseInline((m[1] ?? m[2]) as string, depth + 1) });
      i += m[0].length;
    } else if ((m = /^https?:\/\/[^\s<>()\]]+/i.exec(rest))) {
      const href = safeHref(m[0].replace(/[.,;:!?]+$/, ''));
      const shown = m[0].replace(/[.,;:!?]+$/, '');
      if (href) {
        flush();
        out.push({ t: 'link', href, children: [{ t: 'text', text: shown }] });
      } else buf += shown;
      i += shown.length;
    } else {
      buf += src[i];
      i++;
    }
  }
  flush();
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = (): void => {
    if (para.length) blocks.push({ t: 'p', inline: parseInline(para.join('\n')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    let m: RegExpExecArray | null;
    if ((m = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line))) {
      flushPara();
      const fence = m[1] as string;
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] as string).trim().startsWith(fence)) code.push(lines[i++] as string);
      blocks.push({ t: 'code', lang: (m[2] as string).slice(0, 20), text: code.join('\n') });
    } else if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      flushPara();
      blocks.push({ t: 'h', level: (m[1] as string).length as 1 | 2 | 3 | 4, inline: parseInline(m[2] as string) });
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      blocks.push({ t: 'hr' });
    } else if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: Inline[][] = [];
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/).test(lines[i] as string)) {
        items.push(parseInline((lines[i] as string).replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/, '')));
        i++;
      }
      i--;
      blocks.push({ t: ordered ? 'ol' : 'ul', items });
    } else if (/^\s*>\s?/.test(line)) {
      flushPara();
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] as string)) q.push((lines[i++] as string).replace(/^\s*>\s?/, ''));
      i--;
      blocks.push({ t: 'quote', inline: parseInline(q.join('\n')) });
    } else if (line.trim() === '') {
      flushPara();
    } else {
      para.push(line);
    }
  }
  flushPara();
  return blocks;
}
