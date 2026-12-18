// Relative performance benchmark (container/CI; absolute numbers depend on the machine). Needs a build (`npm run build`)
// and a display (`xvfb-run -a npm run perf`). Prints a JSON result block.
//   1. History autocomplete query plan + timing over 100k synthetic visits (plain Node, better-sqlite3).
//   2. App: cold start to first paint, and total memory (all Electron processes) with 1 tab, 10 loaded tabs, 10 tabs after discard.
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { _electron as electron } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = {};

// ---- 1. database ----
{
  const db = new Database(':memory:');
  db.exec(readFileSync(join(ROOT, 'database/migrations/0001_core.sql'), 'utf8'));
  const ins = db.prepare("INSERT INTO history (id,url,host,title,visited_at,transition) VALUES (?,?,?,?,?,'link')");
  const N = 100_000;
  db.transaction(() => {
    for (let i = 0; i < N; i++) ins.run(`h${i}`, `https://site${i % 2000}.example.com/path/${i % 50}`, `site${i % 2000}.example.com`, `Page ${i % 500} title`, 1_700_000_000_000 + i);
  })();
  const AGG = `SELECT h.url AS url, h.host AS host,
    (SELECT t.title FROM history t WHERE t.url = h.url AND t.title IS NOT NULL AND t.title <> '' ORDER BY t.visited_at DESC LIMIT 1) AS title,
    COUNT(*) AS visit_count, SUM(CASE WHEN h.transition = 'typed' THEN 1 ELSE 0 END) AS typed_count, MAX(h.visited_at) AS last_visited_at FROM history h`;
  const q = `${AGG} WHERE h.url LIKE ? ESCAPE '\\' OR h.title LIKE ? ESCAPE '\\' GROUP BY h.url ORDER BY last_visited_at DESC LIMIT ?`;
  const time = (p) => {
    const st = db.prepare(q);
    st.all(p, p, 200);
    const t = performance.now();
    for (let i = 0; i < 5; i++) st.all(p, p, 200);
    return +((performance.now() - t) / 5).toFixed(1);
  };
  out.db = {
    rows: N,
    plan: db.prepare(`EXPLAIN QUERY PLAN ${q}`).all('%x%', '%x%', 200).map((r) => r.detail),
    msPerQuery: { prefix_like: time('site12%'), contains_like: time('%site12%'), rare_contains: time('%zzzz%') },
  };
  db.close();
}

// ---- 2. app ----
const fixture = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end(`<!doctype html><title>${req.url}</title><body><h1>${req.url}</h1>`);
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const port = fixture.address().port;
const mb = (b) => Math.round(b / 1048576);
let ctrl = 47900;

async function run(fn) {
  const userData = mkdtempSync(join(tmpdir(), 'devbrowser-perf-'));
  const controlPort = ctrl++;
  const t0 = performance.now();
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: ['--no-sandbox', join(ROOT, 'out/main/index.js'), `--user-data-dir=${userData}`],
    env: { ...process.env, DEVBROWSER_TEST: '1', DEVBROWSER_TEST_CONTROL_PORT: String(controlPort) },
    timeout: 60_000,
  });
  const control = async (path, body) => (await fetch(`http://127.0.0.1:${controlPort}${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) })).json();
  try {
    let page;
    for (let i = 0; i < 300 && !page; i++) {
      page = app.windows().find((w) => w.url().startsWith('devbrowser://app/index.html'));
      if (!page) await new Promise((r) => setTimeout(r, 50));
    }
    await page.waitForSelector('[data-testid="tab"]', { timeout: 30_000 });
    const firstPaintMs = Math.round(performance.now() - t0);
    const memory = async () => {
      await new Promise((r) => setTimeout(r, 2500));
      return app.evaluate(({ app: a }) => {
        const m = a.getAppMetrics();
        return { processes: m.length, workingSetBytes: m.reduce((s, p) => s + p.memory.workingSetSize * 1024, 0) };
      });
    };
    return await fn({ firstPaintMs, memory, control, app, page });
  } finally {
    await app.close().catch(() => undefined);
    rmSync(userData, { recursive: true, force: true });
  }
}

const starts = [];
for (let i = 0; i < 3; i++) starts.push(await run(async (c) => c.firstPaintMs));
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const mem = await run(async (c) => {
  const one = await c.memory();
  for (let i = 0; i < 9; i++) await c.page.evaluate(`(async () => window.devbrowser.tabs.create({ url: 'http://localhost:${port}/p${i}', activate: true }))()`);
  await new Promise((r) => setTimeout(r, 4000));
  const ten = await c.memory();
  await c.control('/discard', { idleMs: 0 });
  const discarded = await c.memory();
  return { one, ten, tenAfterDiscard: discarded };
});
out.app = { coldStartToFirstPaintMs: { runs: starts, median: median(starts) }, memory: Object.fromEntries(Object.entries(mem).map(([k, v]) => [k, { processes: v.processes, MB: mb(v.workingSetBytes) }])) };
fixture.close();
console.log(JSON.stringify(out, null, 2));
