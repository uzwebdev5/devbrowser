// Generates assets/branding/icon-<size>.png and icon.ico from assets/branding/icon.svg.
// Run: `npm run icons` (uses the Electron already installed as a dev dependency to rasterise the SVG, so no extra
// image dependency is needed). Output files are committed; this script is only needed when the logo changes.
// The ICO stores each size as an embedded PNG (the Vista+ format), which Windows 10/11 and electron-builder accept.
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const dir = join(__dirname, '..', 'assets', 'branding');
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const pngs = new Map();
  const win = new BrowserWindow({ show: false, width: 512, height: 512, useContentSize: true, transparent: true, frame: false, webPreferences: { offscreen: true, sandbox: true } });
  win.on('close', (e) => e.preventDefault());
  for (const size of [...SIZES, 512]) {
    win.setContentSize(size, size);
    const html = `<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:transparent;overflow:hidden}img{display:block;width:${size}px;height:${size}px}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`;
    writeFileSync(join(tmpdir(), 'devbrowser-icon.html'), html);
    await win.loadFile(join(tmpdir(), 'devbrowser-icon.html'));
    await new Promise((r) => setTimeout(r, 300));
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
    const buf = img.resize({ width: size, height: size, quality: 'best' }).toPNG();
    pngs.set(size, buf);
    writeFileSync(join(dir, `icon-${size}.png`), buf);
  }
  // ICO: ICONDIR (6 bytes) + 16-byte entries + PNG payloads. Width/height 0 means 256.
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(SIZES.length, 4);
  let offset = 6 + 16 * SIZES.length;
  const entries = [];
  const payloads = [];
  for (const s of SIZES) {
    const png = pngs.get(s);
    const e = Buffer.alloc(16);
    e.writeUInt8(s === 256 ? 0 : s, 0);
    e.writeUInt8(s === 256 ? 0 : s, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
    payloads.push(png);
  }
  writeFileSync(join(dir, 'icon.ico'), Buffer.concat([head, ...entries, ...payloads]));
  writeFileSync(join(dir, 'icon.png'), pngs.get(512));
  console.log('icons written to', dir);
  app.exit(0);
});
