/** Chromium-like zoom steps (factor, 1 = 100%). */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
export const DEFAULT_ZOOM = 1;

function nearestIndex(current: number): number {
  let best = 0;
  let bestDiff = Infinity;
  ZOOM_STEPS.forEach((step, i) => {
    const diff = Math.abs(step - current);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  });
  return best;
}

export function zoomIn(current: number): number {
  const i = nearestIndex(current);
  const step = ZOOM_STEPS[i] ?? DEFAULT_ZOOM;
  // If current sits between steps, nearestIndex may already be above it.
  const idx = step > current + 1e-9 ? i : Math.min(i + 1, ZOOM_STEPS.length - 1);
  return ZOOM_STEPS[idx] ?? DEFAULT_ZOOM;
}

export function zoomOut(current: number): number {
  const i = nearestIndex(current);
  const step = ZOOM_STEPS[i] ?? DEFAULT_ZOOM;
  const idx = step < current - 1e-9 ? i : Math.max(i - 1, 0);
  return ZOOM_STEPS[idx] ?? DEFAULT_ZOOM;
}

export function zoomPercent(factor: number): number {
  return Math.round(factor * 100);
}
