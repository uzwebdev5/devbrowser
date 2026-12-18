import type { WebContents } from 'electron';
import { pageScript } from '../../../shared/ai/page-scripts';
import { pageInfoFromUrl, type PageHost, type PageInfo } from './page-host';

/** Isolated world id used for every DevAI / DevTranslate page script (any value in 1..536870911; 999 is Electron's own). */
export const ISOLATED_WORLD_ID = 7421;

export class WebContentsPageHost implements PageHost {
  constructor(private readonly wcFor: (tabId: string) => WebContents | null) {}

  info(tabId: string): PageInfo | null {
    const wc = this.wcFor(tabId);
    if (!wc || wc.isDestroyed()) return null;
    return pageInfoFromUrl(wc.mainFrame.url);
  }

  async run<A, R>(tabId: string, fn: (document: Document, window: Window, args: A) => R, args: A): Promise<R> {
    const wc = this.wcFor(tabId);
    if (!wc || wc.isDestroyed()) throw new Error('Tab is gone');
    return (await wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: pageScript(fn, args) }])) as R;
  }
}
