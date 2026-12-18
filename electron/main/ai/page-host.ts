import { extractInPage } from '../../../shared/ai/page-scripts';
import type { PageData } from './ai-service';

export interface PageInfo {
  /** Origin of the tab's MAIN FRAME as reported by the browser (not by page script). */
  origin: string;
  /** Main-frame URL without query string or fragment. */
  url: string;
  host: string;
}

/**
 * How main runs code inside a tab's page. Production: an isolated world of the tab's webContents; tests: a jsdom
 * window. Only http(s) main frames are readable (internal pages, file:, devtools etc. are never sent anywhere).
 */
export interface PageHost {
  info(tabId: string): PageInfo | null;
  run<A, R>(tabId: string, fn: (document: Document, window: Window, args: A) => R, args: A): Promise<R>;
}

export function pageInfoFromUrl(raw: string): PageInfo | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return { origin: u.origin, url: `${u.origin}${u.pathname}`, host: u.hostname.toLowerCase() };
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

export const PAGE_TEXT_MAX = 30_000;

/** Reads page text through the isolated world and tags it with the frame's real origin (main-side values only). */
export async function readPage(host: PageHost, tabId: string, maxChars = PAGE_TEXT_MAX): Promise<PageData | null> {
  const before = host.info(tabId);
  if (!before) return null;
  let r: unknown;
  try {
    r = await host.run(tabId, extractInPage, { maxChars });
  } catch {
    return null;
  }
  const after = host.info(tabId);
  if (!after || after.origin !== before.origin) return null; // navigated away mid-read: never mix origins
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  return {
    origin: before.origin,
    url: before.url,
    title: str(o['title'], 300),
    lang: str(o['lang'], 20),
    text: str(o['text'], maxChars),
    selection: str(o['selection'], maxChars),
    truncated: o['truncated'] === true,
  };
}
