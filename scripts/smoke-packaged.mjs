// Packaged-app smoke run (CI install job, and `npm run dist:dir` checks). Usage:
//   node scripts/smoke-packaged.mjs <path to DevBrowser executable> [extra args...]
// Starts the packaged app with DEVBROWSER_SMOKE_QUIT=1 (it writes smoke-ok.json into its user-data folder after the window
// is up, then quits) in a fresh profile. It ALSO sets the unpackaged-only test variables and checks that the app ignores
// them: the test control port must never open. Exit 0 = launched, wrote the marker and exited by itself.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exe = process.argv[2];
if (!exe) {
  console.error('usage: node scripts/smoke-packaged.mjs <exe> [args...]');
  process.exit(2);
}
const extra = process.argv.slice(3);
const userData = mkdtempSync(join(tmpdir(), 'devbrowser-smoke-'));
const controlPort = 47900 + Math.floor(Math.random() * 90);
const child = spawn(exe, [`--user-data-dir=${userData}`, ...extra], {
  env: { ...process.env, DEVBROWSER_SMOKE_QUIT: '1', DEVBROWSER_TEST: '1', DEVBROWSER_TEST_CONTROL_PORT: String(controlPort) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));

const portOpen = () =>
  new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: controlPort });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

let controlPortWasOpen = false;
const poll = setInterval(async () => {
  if (await portOpen()) controlPortWasOpen = true;
}, 500);

const code = await new Promise((resolve) => {
  const t = setTimeout(() => {
    child.kill('SIGKILL');
    resolve('timeout');
  }, 90_000);
  child.once('exit', (c) => (clearTimeout(t), resolve(c)));
});
clearInterval(poll);

const marker = join(userData, 'smoke-ok.json');
const okMarker = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null;
rmSync(userData, { recursive: true, force: true });

const problems = [];
if (code !== 0) problems.push(`exit code ${code}`);
if (!okMarker?.ok) problems.push('smoke-ok.json missing');
if (okMarker && okMarker.packaged !== true) problems.push('app did not report packaged=true');
if (controlPortWasOpen) problems.push('TEST CONTROL PORT WAS OPEN in a packaged build');
if (problems.length) {
  console.error(`SMOKE FAILED: ${problems.join('; ')}\n${log.split('\n').filter((l) => !/dbus|gvt1/.test(l)).slice(-20).join('\n')}`);
  process.exit(1);
}
console.log(`SMOKE OK: DevBrowser ${okMarker.version} (Electron ${okMarker.electron}) started, wrote the marker and exited; test control port stayed closed.`);
