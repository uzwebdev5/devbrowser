import type { DownloadState } from '../data/types';

/** What the UI (chrome indicator, downloads page) sees. Actions are addressed by id only. */
export interface DownloadDto {
  id: string;
  url: string;
  filename: string;
  /** Shown for information; every action re-resolves the path in main from its own records. */
  savePath: string;
  mimeType: string | null;
  totalBytes: number | null;
  receivedBytes: number;
  state: DownloadState;
  canPause: boolean;
  canResume: boolean;
  error: string | null;
  startedAt: number;
  completedAt: number | null;
  /** Completed download whose file is no longer on disk. */
  fileMissing: boolean;
}

export interface DownloadsSummary {
  /** Downloads currently in progress or paused. */
  active: number;
  /** 0..1 over active downloads with a known size, or null if unknown. */
  progress: number | null;
  /** Downloads that finished since the downloads page was last opened. */
  completedUnseen: number;
}
