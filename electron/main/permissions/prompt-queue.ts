import type { PromptAnswer, PromptRequest } from './permission-manager';

export interface QueuedPrompt extends PromptRequest {
  id: string;
}

export const PROMPT_TIMEOUT_MS = 120_000;

interface Item {
  prompt: QueuedPrompt;
  resolve(answer: PromptAnswer | null): void;
  timer: NodeJS.Timeout;
}

/**
 * Prompts of one window. Only prompts of the VISIBLE tab are shown (one at a time); others wait until their tab is
 * active. Every prompt ends with an answer or null: timeout (120 s), tab navigated/closed and window closed all
 * resolve null, which the PermissionManager treats as deny.
 */
export class PromptQueue {
  private items: Item[] = [];
  private visibleWc: number | null = null;
  private seq = 0;

  constructor(
    private readonly onChange: (current: QueuedPrompt | null, queued: number) => void,
    private readonly timeoutMs: number = PROMPT_TIMEOUT_MS,
  ) {}

  enqueue(req: PromptRequest): Promise<PromptAnswer | null> {
    return new Promise((resolve) => {
      this.seq += 1;
      const prompt: QueuedPrompt = { ...req, id: `p${this.seq}` };
      const timer = setTimeout(() => this.finish(prompt.id, null), this.timeoutMs);
      timer.unref?.();
      this.items.push({ prompt, resolve, timer });
      this.notify();
    });
  }

  /** The tab whose prompts may be shown (null = none visible). */
  setVisible(wcId: number | null): void {
    if (this.visibleWc === wcId) return;
    this.visibleWc = wcId;
    this.notify();
  }

  current(): QueuedPrompt | null {
    return this.items.find((i) => i.prompt.wcId === this.visibleWc)?.prompt ?? null;
  }

  answer(id: string, a: PromptAnswer): boolean {
    return this.finish(id, a);
  }

  /** Tab closed or navigated away: its pending prompts are denied. */
  cancelFor(wcId: number): void {
    for (const i of [...this.items]) if (i.prompt.wcId === wcId) this.finish(i.prompt.id, null);
  }

  cancelAll(): void {
    for (const i of [...this.items]) this.finish(i.prompt.id, null);
  }

  get size(): number {
    return this.items.length;
  }

  private finish(id: string, answer: PromptAnswer | null): boolean {
    const idx = this.items.findIndex((i) => i.prompt.id === id);
    if (idx < 0) return false;
    const [item] = this.items.splice(idx, 1);
    if (!item) return false;
    clearTimeout(item.timer);
    item.resolve(answer);
    this.notify();
    return true;
  }

  private notify(): void {
    const cur = this.current();
    const queued = this.items.filter((i) => i.prompt.wcId === this.visibleWc).length - (cur ? 1 : 0);
    this.onChange(cur, Math.max(0, queued));
  }
}

