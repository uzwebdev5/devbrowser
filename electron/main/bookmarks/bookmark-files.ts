import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dialog, type BaseWindow } from 'electron';
import { AppError } from '../../../database/errors';
import { MAX_IMPORT_BYTES, exportJson, exportNetscapeHtml, parseJson, parseNetscapeHtml } from '../../../shared/bookmarks/formats';
import type { ImportExportResult } from '../../../shared/ipc/api';
import type { BookmarkService } from './bookmark-service';

type Format = 'json' | 'html';

const FILTERS: Record<Format, Electron.FileFilter[]> = {
  json: [{ name: 'DevBrowser bookmarks (JSON)', extensions: ['json'] }],
  html: [{ name: 'Bookmarks HTML (Netscape)', extensions: ['html', 'htm'] }],
};

/** File dialogs run in main; the renderer never sees a path and never supplies one. */
export async function importBookmarks(win: BaseWindow, svc: BookmarkService, format: Format): Promise<ImportExportResult> {
  const picked = await dialog.showOpenDialog(win, { title: 'Import bookmarks', properties: ['openFile'], filters: FILTERS[format] });
  const file = picked.filePaths[0];
  if (picked.canceled || !file) return { done: false };
  if (statSync(file).size > MAX_IMPORT_BYTES) throw new AppError('INVALID', 'File is larger than 8 MB');
  const text = readFileSync(file, 'utf8');
  const parsed = format === 'json' ? parseJson(text) : parseNetscapeHtml(text);
  if (!parsed.ok) throw new AppError('INVALID', parsed.error);
  const summary = svc.importTree(parsed.children);
  return { done: true, ...summary, skipped: (parsed as { skipped?: number }).skipped ?? 0 };
}

export async function exportBookmarks(win: BaseWindow, svc: BookmarkService, format: Format): Promise<ImportExportResult> {
  const target = await dialog.showSaveDialog(win, {
    title: 'Export bookmarks',
    defaultPath: format === 'json' ? 'devbrowser-bookmarks.json' : 'devbrowser-bookmarks.html',
    filters: FILTERS[format],
  });
  if (target.canceled || !target.filePath) return { done: false };
  const tree = svc.exportTree();
  writeFileSync(target.filePath, format === 'json' ? exportJson(tree) : exportNetscapeHtml(tree), 'utf8');
  return { done: true, path: target.filePath };
}
