export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutInput {
  width: number;
  height: number;
  /** Chrome UI height above the page, reported by the renderer. */
  topInset: number;
  /** HTML5 fullscreen: page fills the window, chrome UI hidden. */
  htmlFullscreen: boolean;
}

export interface LayoutResult {
  chrome: Rect;
  content: Rect;
  chromeVisible: boolean;
}

/** Single source of truth for view geometry (ARCHITECTURE.md section 2). */
export function computeLayout(input: LayoutInput): LayoutResult {
  const width = Math.max(0, Math.floor(input.width));
  const height = Math.max(0, Math.floor(input.height));
  const chrome: Rect = { x: 0, y: 0, width, height };
  if (input.htmlFullscreen) {
    return { chrome, content: { x: 0, y: 0, width, height }, chromeVisible: false };
  }
  const top = Math.min(Math.max(0, Math.floor(input.topInset)), height);
  return { chrome, content: { x: 0, y: top, width, height: height - top }, chromeVisible: true };
}
