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
  /** Width of the docked DevAI sidebar on the right (0 = closed). */
  rightInset?: number;
}

export interface LayoutResult {
  chrome: Rect;
  content: Rect;
  /** Docked sidebar (width 0 when closed or in HTML fullscreen). */
  sidebar: Rect;
  chromeVisible: boolean;
}

/** Single source of truth for view geometry (ARCHITECTURE.md section 2). */
export function computeLayout(input: LayoutInput): LayoutResult {
  const width = Math.max(0, Math.floor(input.width));
  const height = Math.max(0, Math.floor(input.height));
  const chrome: Rect = { x: 0, y: 0, width, height };
  if (input.htmlFullscreen) {
    return { chrome, content: { x: 0, y: 0, width, height }, sidebar: { x: width, y: 0, width: 0, height }, chromeVisible: false };
  }
  const top = Math.min(Math.max(0, Math.floor(input.topInset)), height);
  const side = Math.min(Math.max(0, Math.floor(input.rightInset ?? 0)), Math.max(0, width - 200));
  return {
    chrome,
    content: { x: 0, y: top, width: width - side, height: height - top },
    sidebar: { x: width - side, y: top, width: side, height: height - top },
    chromeVisible: true,
  };
}
