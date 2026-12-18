/**
 * Keyboard shortcut table (SPEC section 4, Phase 1A subset). Pure: the main
 * process feeds it `before-input-event` data so shortcuts work even when a page
 * view has keyboard focus.
 */
export type ShortcutCommand =
  | 'new-tab'
  | 'close-tab'
  | 'reopen-closed-tab'
  | 'next-tab'
  | 'previous-tab'
  | 'focus-address'
  | 'reload'
  | 'find'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'back'
  | 'forward'
  | 'toggle-fullscreen'
  | 'bookmark-page'
  | 'open-history'
  | 'open-downloads'
  | 'open-bookmarks'
  | 'new-incognito-window'
  | 'toggle-ai'
  | `workspace-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

export interface KeyInput {
  type: string;
  key: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  isAutoRepeat?: boolean;
  /** Physical key (`Digit1`...): layout independent, used for Ctrl+Shift+digit. */
  code?: string;
}

export function matchShortcut(input: KeyInput): ShortcutCommand | null {
  if (input.type !== 'keyDown') return null;
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;

  if (input.key === 'F11' && !input.control && !input.alt && !input.shift) return 'toggle-fullscreen';
  if (input.key === 'F5' && !input.alt && !input.shift) return 'reload';

  if (input.alt && !input.control && !input.meta && !input.shift) {
    if (input.key === 'ArrowLeft') return 'back';
    if (input.key === 'ArrowRight') return 'forward';
    return null;
  }

  if (!input.control || input.alt || input.meta) return null;

  if (input.key === 'Tab') return input.shift ? 'previous-tab' : 'next-tab';

  if (input.shift) {
    // Ctrl+Shift+1..9: switch to the n-th workspace (physical digit keys, whatever symbol Shift produces).
    const digit = /^Digit([1-9])$/.exec(input.code ?? '');
    if (digit) return `workspace-${digit[1]}` as ShortcutCommand;
    if (key === 't') return 'reopen-closed-tab';
    if (key === 'r') return 'reload';
    if (key === 'o') return 'open-bookmarks';
    if (key === 'n') return 'new-incognito-window';
    if (key === 'y') return 'toggle-ai';
    if (key === '+' || key === '=') return 'zoom-in';
    return null;
  }

  switch (key) {
    case 't':
      return 'new-tab';
    case 'w':
      return 'close-tab';
    case 'l':
      return 'focus-address';
    case 'r':
      return 'reload';
    case 'f':
      return 'find';
    case 'd':
      return 'bookmark-page';
    case 'h':
      return 'open-history';
    case 'j':
      return 'open-downloads';
    case '+':
    case '=':
      return 'zoom-in';
    case '-':
    case '_':
      return 'zoom-out';
    case '0':
      return 'zoom-reset';
    default:
      return null;
  }
}
