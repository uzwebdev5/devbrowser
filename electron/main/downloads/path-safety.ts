import nodePath from 'node:path';

/** Pure path rules for downloads (no Electron, no fs): unit tested for both path flavours. */
type PathImpl = Pick<typeof nodePath, 'resolve' | 'join' | 'relative' | 'isAbsolute' | 'sep' | 'dirname' | 'basename'>;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_NAME = 180;

/**
 * Turns a server- or user-supplied file name into a safe single path component:
 * no separators or traversal, no control characters, no characters Windows forbids, no reserved device names,
 * no trailing dots/spaces, bounded length (extension preserved). Never returns an empty string.
 */
export function sanitizeFilename(input: string, fallback = 'download'): string {
  // Only the last path segment of whatever was supplied counts.
  let name = (input ?? '').split(/[\\/]/).pop() ?? '';
  name = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .replace(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/g, '') // bidi / zero-width tricks
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '');
  if (name === '' || /^\.+$/.test(name)) name = fallback;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  let ext = dot > 0 ? name.slice(dot) : '';
  if (WINDOWS_RESERVED.test(stem.trim())) name = `_${name}`;
  if (name.length > MAX_NAME) {
    ext = ext.slice(0, 20);
    name = stem.slice(0, MAX_NAME - ext.length) + ext;
  }
  return name.replace(/[. ]+$/, '') || fallback;
}

/** True if `candidate` is `root` itself or lies inside it after normalisation (no `..` escape, same drive). */
export function isPathInside(root: string, candidate: string, p: PathImpl = nodePath): boolean {
  if (!p.isAbsolute(root) || !p.isAbsolute(candidate)) return false;
  // path.win32.relative already compares case-insensitively (drive letter and folders).
  const rel = p.relative(p.resolve(root), p.resolve(candidate));
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel);
}

/** `name (1).ext`, `name (2).ext`, ... until `exists` is false. */
export function uniqueName(dir: string, filename: string, exists: (fullPath: string) => boolean, p: PathImpl = nodePath): string {
  if (!exists(p.join(dir, filename))) return filename;
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  for (let i = 1; i < 10_000; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!exists(p.join(dir, candidate))) return candidate;
  }
  throw new Error('Could not find a free file name');
}

export class UnsafePathError extends Error {}

/**
 * Chooses the destination for a new download inside `dir`: sanitised name, collision suffix, and a final check
 * that the result is directly inside `dir`.
 */
export function resolveDownloadTarget(dir: string, suggestedName: string, exists: (fullPath: string) => boolean, p: PathImpl = nodePath): { filename: string; savePath: string } {
  const safe = sanitizeFilename(suggestedName);
  const filename = uniqueName(dir, safe, exists, p);
  const savePath = p.join(dir, filename);
  if (!isPathInside(dir, savePath, p) || p.dirname(p.resolve(savePath)) !== p.resolve(dir) || p.basename(savePath) !== filename) {
    throw new UnsafePathError('Download target escapes the downloads folder');
  }
  return { filename, savePath };
}

/**
 * Validates a stored download path before the shell touches it (open / show in folder): absolute, inside the
 * downloads folder, and a plain file name (no traversal segments left after normalisation).
 */
export function validateStoredPath(downloadsDir: string, savePath: string, p: PathImpl = nodePath): string {
  if (typeof savePath !== 'string' || savePath.includes('\0') || !p.isAbsolute(savePath)) throw new UnsafePathError('Invalid path');
  const resolved = p.resolve(savePath);
  if (!isPathInside(downloadsDir, resolved, p) || resolved === p.resolve(downloadsDir)) throw new UnsafePathError('Path is outside the downloads folder');
  return resolved;
}

const DANGEROUS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'lnk', 'hta', 'cpl', 'msc', 'jar',
  'js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'reg', 'dll', 'sh', 'appx', 'msix', 'apk', 'dmg', 'app',
]);

/** Executable / script types: opening them requires an explicit user confirmation (never automatic). */
export function isDangerousFile(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return filename.includes('.') && DANGEROUS.has(ext);
}
