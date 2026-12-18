import { expect, test } from '@playwright/test';
import { chromeApi, cleanup, killAll, launch, startFixture, type Fixture, type Launched } from './helpers';

let fx: Fixture;
test.beforeAll(async () => {
  fx = await startFixture();
});
test.afterAll(async () => {
  await killAll();
  await fx.close();
});

type State = { activeTab: string; tabs: { id: string; url: string; title: string; discarded: boolean; pinned: boolean }[] };
const state = (l: Launched): Promise<State> => l.control<State>('/state');
const create = (l: Launched, url: string, extra = ''): Promise<{ id: string }> =>
  l.chrome().then((c) => chromeApi(c, `(api) => api.tabs.create({ url: ${JSON.stringify(url)}, activate: true ${extra} })`));

test('DevShield blocks a fixture ad request and lets the first-party one through', async () => {
  const app = await launch();
  try {
    await create(app, 'devbrowser://settings/privacy');
    const settings = await app.tab('devbrowser://settings/privacy');
    // Lists are loaded from the local fixture files (never the network).
    await expect
      .poll(() => settings.evaluate(`window.devbrowserPage.shield.getSettings().then((s) => s.activeRules)`), { timeout: 30_000 })
      .toBeGreaterThan(0);
    await create(app, fx.url('/ad-page'));
    await expect.poll(() => fx.hits.get('/ok.png') ?? 0).toBeGreaterThan(0);
    // Give the blocked request every chance to show up before asserting it never did.
    await new Promise((r) => setTimeout(r, 500));
    expect(fx.hits.get('/fixture-banner/banner.png') ?? 0).toBe(0);
    const chrome = await app.chrome();
    await expect(chrome.getByTestId('shield-count')).toHaveText(/[1-9]/);
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});

test('DevVault: set up, lock, reject a wrong password, unlock', async () => {
  const app = await launch();
  try {
    await create(app, 'devbrowser://vault');
    const vault = await app.tab('devbrowser://vault');
    // A made-up test password, never a real secret.
    const pw = 'e2e-Test-Vault-Passphrase-7391!';
    const setup = (await vault.evaluate(`window.devbrowserPage.vault.setup(${JSON.stringify(pw)})`)) as { recoveryKey: string };
    expect(setup.recoveryKey.length).toBeGreaterThan(10);
    expect(await vault.evaluate(`window.devbrowserPage.vault.status().then((s) => ({ i: s.initialized, u: s.unlocked }))`)).toEqual({ i: true, u: true });
    await vault.evaluate(`window.devbrowserPage.vault.lock()`);
    expect(await vault.evaluate(`window.devbrowserPage.vault.status().then((s) => s.unlocked)`)).toBe(false);
    const wrong = await vault.evaluate(`window.devbrowserPage.vault.unlock('definitely-the-wrong-password').then(() => 'unlocked', (e) => 'rejected')`);
    expect(wrong).toBe('rejected');
    expect(await vault.evaluate(`window.devbrowserPage.vault.status().then((s) => s.unlocked)`)).toBe(false);
    await vault.evaluate(`window.devbrowserPage.vault.unlock(${JSON.stringify(pw)})`);
    expect(await vault.evaluate(`window.devbrowserPage.vault.status().then((s) => s.unlocked)`)).toBe(true);
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});

test('inactive tabs are discarded, never the active, pinned or half-filled ones, and come back on activation', async () => {
  const app = await launch();
  try {
    const chrome = await app.chrome();
    const a = await create(app, fx.url('/page-a'));
    await app.tab('/page-a');
    // Navigate so the tab has back/forward history that must survive the discard.
    await chromeApi(chrome, `(api) => api.nav.navigate(${JSON.stringify(a.id)}, ${JSON.stringify(fx.url('/page-a2'))})`);
    await expect.poll(async () => (await state(app)).tabs.find((t) => t.id === a.id)?.url).toContain('/page-a2');
    const pinned = await create(app, fx.url('/page-pinned'));
    await chromeApi(chrome, `(api) => api.tabs.pin(${JSON.stringify(pinned.id)}, true)`);
    const form = await create(app, fx.url('/form-page'));
    const formPage = await app.tab('/form-page');
    await formPage.fill('#name', 'half typed text');
    const active = await create(app, fx.url('/page-active'));
    await app.tab('/page-active');
    const hitsBefore = fx.hits.get('/page-a2') ?? 0;

    const r = await app.control<{ discarded: number }>('/discard', { idleMs: 0 });
    expect(r.discarded).toBe(1);
    const st = await state(app);
    const by = (id: string) => st.tabs.find((t) => t.id === id)!;
    expect(by(a.id).discarded).toBe(true);
    expect(by(a.id).url).toContain('/page-a2'); // address, title kept
    expect(by(a.id).title).toBe('Page a2');
    expect(by(pinned.id).discarded).toBe(false);
    expect(by(form.id).discarded).toBe(false); // unsaved typed text
    expect(by(active.id).discarded).toBe(false);
    expect(st.activeTab).toBe(active.id);

    // Activation reloads the page and keeps the back list.
    await chromeApi(chrome, `(api) => api.tabs.activate(${JSON.stringify(a.id)})`);
    await expect.poll(() => fx.hits.get('/page-a2') ?? 0).toBeGreaterThan(hitsBefore);
    await expect.poll(async () => (await state(app)).tabs.find((t) => t.id === a.id)?.discarded).toBe(false);
    const snap = await chromeApi<{ tabs: { id: string; canGoBack: boolean }[] }>(chrome, `(api) => api.tabs.list()`);
    await expect.poll(async () => (await chromeApi<{ tabs: { id: string; canGoBack: boolean }[] }>(chrome, `(api) => api.tabs.list()`)).tabs.find((t) => t.id === a.id)?.canGoBack).toBe(true);
    expect(snap.tabs.length).toBeGreaterThan(3);
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});

test('turning the setting off stops discarding', async () => {
  const app = await launch();
  try {
    await create(app, fx.url('/page-x'));
    await create(app, 'devbrowser://settings/performance');
    const perf = await app.tab('devbrowser://settings/performance');
    await perf.evaluate(`window.devbrowserPage.tabsSettings.set({ discardEnabled: false })`);
    await create(app, fx.url('/page-y'));
    await app.tab('/page-y');
    const r = await app.control<{ discarded: number }>('/discard', { idleMs: 0 });
    expect(r.discarded).toBe(0);
    await perf.evaluate(`window.devbrowserPage.tabsSettings.set({ discardEnabled: true, discardMinutes: 5 })`);
    expect(await perf.evaluate(`window.devbrowserPage.tabsSettings.get()`)).toEqual({ discardEnabled: true, discardMinutes: 5 });
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});

test('after a crash the next start shows the recovery bar and the tabs are back', async () => {
  const first = await launch();
  try {
    await create(first, fx.url('/page-crash1'));
    await first.tab('/page-crash1');
    // Let the debounced session snapshot reach the database before the "crash".
    await new Promise((r) => setTimeout(r, 3500));
    await first.crash();
    const second = await launch({ userData: first.userData });
    try {
      const chrome = await second.chrome();
      await expect(chrome.getByTestId('recovery-bar')).toBeVisible();
      await expect(chrome.getByTestId('recovery-text')).toContainText("didn't shut down correctly");
      expect((await state(second)).tabs.map((t) => t.url)).toContain(fx.url('/page-crash1'));
      await chrome.getByTestId('recovery-dismiss').click();
      await expect(chrome.getByTestId('recovery-bar')).toHaveCount(0);
    } finally {
      await second.quit();
    }
  } finally {
    cleanup(first.userData);
  }
});

test('startup = new tab: the recovery bar offers the tabs and restores them on request', async () => {
  const first = await launch();
  try {
    await create(first, fx.url('/page-offer1'));
    await first.tab('/page-offer1');
    await create(first, 'devbrowser://settings/performance');
    await new Promise((r) => setTimeout(r, 3500));
    await first.quit();
    // Simulate "startup = open a New Tab" and an unclean last exit by editing the closed profile database.
    const Database = (await import('better-sqlite3')).default;
    const { join } = await import('node:path');
    const db = new Database(join(first.userData, 'devbrowser.db'));
    db.prepare(`insert into browser_settings (id, workspace_id, key, value_json, created_at, updated_at) values (lower(hex(randomblob(16))), null, 'startup.mode', '"newtab"', 1, 1)`).run();
    db.prepare(`update browser_settings set value_json = 'false' where key = 'session.clean_shutdown'`).run();
    db.close();
    const second = await launch({ userData: first.userData });
    try {
      const chrome = await second.chrome();
      await expect(chrome.getByTestId('recovery-bar')).toHaveAttribute('data-kind', 'offer');
      expect((await state(second)).tabs.map((t) => t.url.replace(/\/$/, ''))).toEqual(['devbrowser://newtab']);
      await chrome.getByTestId('recovery-restore').click();
      await expect.poll(async () => (await state(second)).tabs.map((t) => t.url)).toContain(fx.url('/page-offer1'));
      await expect(chrome.getByTestId('recovery-bar')).toHaveCount(0);
    } finally {
      await second.quit();
    }
  } finally {
    cleanup(first.userData);
  }
});

test('a crashed page shows the sad-tab page, is logged without page data, and other tabs keep working', async () => {
  const app = await launch();
  try {
    await create(app, fx.url('/page-keep'));
    await app.tab('/page-keep');
    await create(app, fx.url('/page-sad'));
    await app.tab('/page-sad');
    await app.app.evaluate(({ webContents }) => {
      webContents.getAllWebContents().find((w) => w.getURL().includes('/page-sad'))?.forcefullyCrashRenderer();
    });
    // (Playwright keeps the crashed target marked as crashed, so read the page text through the main process.)
    await expect
      .poll(() =>
        app.app.evaluate(({ webContents }) => {
          const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith('devbrowser://error'));
          return w ? w.executeJavaScript('document.body.innerText') : '';
        }),
      )
      .toContain('This page crashed');
    // The other tab still answers.
    const keep = await app.tab('/page-keep');
    expect(await keep.evaluate('1 + 1')).toBe(2);
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    await expect.poll(() => readFileSync(join(app.userData, 'crash.log'), 'utf8')).toMatch(/renderer reason=crashed/);
    expect(readFileSync(join(app.userData, 'crash.log'), 'utf8')).not.toContain('page-sad');
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});
