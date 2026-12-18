/** CSV parsing / writing for vault import and export (RFC 4180 with the usual browser quirks). Pure. */
import { isFillEligibleOrigin, parseOrigin } from './origin';

/** Parses CSV text. Handles a BOM, CRLF / LF / CR line ends, quoted fields with commas, quotes and newlines. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const endRow = (): void => {
    row.push(field);
    field = '';
    if (!(row.length === 1 && row[0] === '')) rows.push(row); // skip blank lines
    row = [];
  };
  while (i < text.length) {
    const c = text[i] as string;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') inQuotes = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      endRow();
    } else if (c === '\n') endRow();
    else field += c;
    i++;
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  const q = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}

export interface ImportRow {
  title: string;
  origin: string;
  username: string;
  password: string;
  notes: string;
}
export interface ImportResult {
  format: 'chrome' | 'firefox' | 'bitwarden' | 'generic';
  rows: ImportRow[];
  skipped: { line: number; reason: string }[];
}

/** Header names (lowercase) of each browser's export. */
function pick(header: string[], names: string[]): number {
  for (const n of names) {
    const i = header.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * Maps a parsed CSV to import rows. Recognised: Chrome/Edge (`name,url,username,password,note`), Firefox
 * (`url,username,password,httpRealm,formActionOrigin,guid,...`), Bitwarden (`login_uri,login_username,login_password,...`).
 * Rows without an http(s) origin or without a password are skipped with a reason. Origins are normalised.
 */
export function mapImportCsv(table: string[][], maxRows = 20_000): ImportResult {
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const urlI = pick(header, ['url', 'login_uri', 'origin', 'website', 'web site']);
  const userI = pick(header, ['username', 'login_username', 'user', 'login', 'email']);
  const passI = pick(header, ['password', 'login_password', 'pass']);
  const nameI = pick(header, ['name', 'title']);
  const noteI = pick(header, ['note', 'notes', 'extra']);
  const format: ImportResult['format'] = header.includes('login_uri')
    ? 'bitwarden'
    : header.includes('httprealm') || header.includes('formactionorigin')
      ? 'firefox'
      : header.includes('name') && header.includes('note')
        ? 'chrome'
        : 'generic';
  const out: ImportResult = { format, rows: [], skipped: [] };
  if (urlI < 0 || passI < 0) {
    out.skipped.push({ line: 1, reason: 'Missing url or password column' });
    return out;
  }
  for (let r = 1; r < table.length && out.rows.length < maxRows; r++) {
    const cells = table[r] as string[];
    const rawUrl = (cells[urlI] ?? '').trim();
    // Bitwarden may hold several newline-separated URIs; use the first.
    const first = (rawUrl.split(/[\r\n]+/)[0] ?? '').trim();
    const origin = parseOrigin(first.includes('://') ? first : `https://${first}`);
    const password = cells[passI] ?? '';
    if (!origin || !isFillEligibleOrigin(origin)) {
      out.skipped.push({ line: r + 1, reason: 'Not an https (or local http) website' });
      continue;
    }
    if (!password) {
      out.skipped.push({ line: r + 1, reason: 'No password' });
      continue;
    }
    const host = new URL(origin).hostname;
    out.rows.push({
      title: ((nameI >= 0 ? cells[nameI] : '') ?? '').trim() || host,
      origin,
      username: ((userI >= 0 ? cells[userI] : '') ?? '').trim(),
      password,
      notes: (noteI >= 0 ? cells[noteI] : '') ?? '',
    });
  }
  return out;
}
