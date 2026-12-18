export interface BatchLimits {
  maxItems: number;
  maxChars: number;
}

/** Groups items into ordered batches under both limits; an oversized single item gets a batch of its own. */
export function planBatches<T extends { text: string }>(items: readonly T[], limits: BatchLimits): T[][] {
  const batches: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  for (const it of items) {
    const len = it.text.length;
    if (cur.length && (cur.length >= limits.maxItems || chars + len > limits.maxChars)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += len;
  }
  if (cur.length) batches.push(cur);
  return batches;
}
