import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CRASH_LOG_MAX_BYTES, CrashLog, formatCrashLine } from '../../electron/main/diagnostics/crash-log';
import { sadTabMessage } from '../../shared/browser/sad-tab';
import { errorPageHtml } from '../../electron/main/security/internal-pages';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'devbrowser-crash-'));
  dirs.push(d);
  return d;
};

describe('crash log', () => {
  it('writes one line per crash with no page data', () => {
    const file = join(tmp(), 'crash.log');
    const log = new CrashLog(file, () => new Date('2026-12-18T10:00:00Z'), () => undefined);
    log.record({ kind: 'GPU', reason: 'crashed', exitCode: 139 });
    log.record({ kind: 'Utility', reason: 'launch-failed', exitCode: 1, name: 'Network Service' });
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toEqual([
      '2026-12-18T10:00:00.000Z GPU reason=crashed exitCode=139',
      '2026-12-18T10:00:00.000Z Utility (Network Service) reason=launch-failed exitCode=1',
    ]);
  });
  it('sanitises odd input and never throws on an unwritable path', () => {
    expect(formatCrashLine({ kind: 'GPU\n<script>', reason: 'x'.repeat(500), exitCode: NaN }, new Date(0))).toMatch(/^1970-01-01T00:00:00.000Z GPU\?\?script\?/);
    expect(formatCrashLine({ kind: 'a', reason: 'b', exitCode: NaN }, new Date(0))).toContain('exitCode=-1');
    const log = new CrashLog(join(tmp(), 'no', 'such', 'dir', 'crash.log'), undefined, () => undefined);
    expect(() => log.record({ kind: 'GPU', reason: 'crashed', exitCode: 1 })).not.toThrow();
  });
  it('is capped', () => {
    const file = join(tmp(), 'crash.log');
    writeFileSync(file, 'old line\n'.repeat(CRASH_LOG_MAX_BYTES / 4));
    new CrashLog(file, undefined, () => undefined).record({ kind: 'GPU', reason: 'crashed', exitCode: 1 });
    expect(readFileSync(file, 'utf8').length).toBeLessThan(CRASH_LOG_MAX_BYTES);
    expect(readFileSync(file, 'utf8')).toContain('GPU reason=crashed');
  });
});

describe('sad tab', () => {
  it('explains the common reasons in plain language and still renders a Try again link for web pages', () => {
    expect(sadTabMessage('oom')).toMatch(/out of memory/);
    expect(sadTabMessage('crashed')).toBe('This page crashed');
    const html = errorPageHtml({ url: 'https://example.test/x', description: sadTabMessage('crashed'), code: 0 });
    expect(html).toContain('This page crashed');
    expect(html).toContain('Try again');
  });
});
