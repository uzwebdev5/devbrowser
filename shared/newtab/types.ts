import type { SpeedDialEntry } from '../schemas/settings';

export interface NewTabSite {
  title: string;
  url: string;
}

export interface NewTabData {
  speedDial: SpeedDialEntry[];
  recent: NewTabSite[];
  bookmarks: NewTabSite[];
  /** `devbrowser://newtab/background/<file>` or null. */
  backgroundUrl: string | null;
  searchEngineName: string;
}
