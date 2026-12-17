import type { WebContents } from 'electron';

/** What the registry needs from a window (BrowserCore implements it). */
export interface WindowLike {
  owns(wc: WebContents): boolean;
  readonly incognito: boolean;
}

/**
 * All open browser windows. IPC handlers, permission prompts and download hooks are global (one registration per
 * app), so each call finds its window from the sender's webContents instead of capturing a single window.
 */
export class CoreRegistry<T extends WindowLike> {
  private readonly cores = new Set<T>();

  add(core: T): void {
    this.cores.add(core);
  }

  remove(core: T): void {
    this.cores.delete(core);
  }

  all(): T[] {
    return [...this.cores];
  }

  forWebContents(wc: WebContents | null | undefined): T | undefined {
    if (!wc) return undefined;
    for (const c of this.cores) if (c.owns(wc)) return c;
    return undefined;
  }

  get size(): number {
    return this.cores.size;
  }
}
