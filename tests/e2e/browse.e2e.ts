import { expect, test } from '@playwright/test';
import { chromeApi, cleanup, launch, queryDb, startFixture, type Fixture, type Launched } from './helpers';

let fx: Fixture;
test.beforeAll(async () => {
  fx = await startFixture();
});
test.afterAll(async () => {
  await fx.close();
});

type State = { activeTab: string; tabs: { id: string; url: string; title: string; discarded: boolean; pinned: boolean }[] };
const state = (l: Launched): Promise<State> => l.control<State>('/state');

test('open a tab, bookmark it, see it in history, restart restores the session', async () => {
  const app = await launch();
  try {
    const chrome = await app.chrome();
    const url = fx.url('/page-one');
    await chromeApi(chrome, `(api) => api.tabs.create({ url: ${JSON.stringify(url)}, activate: true })`);
    const page = await app.tab('/page-one');
    await expect(page).toHaveTitle('Page one');

    // Bookmark through the real toolbar star.
    await chrome.getByTestId('bookmark-star').click();
    await expect(chrome.getByTestId('bookmark-star')).toHaveAttribute('data-bookmarked', 'true');

    // History page lists the visit.
    await chromeApi(chrome, `(api) => api.tabs.create({ url: 'devbrowser://history', activate: true })`);
    const history = await app.tab('devbrowser://history');
    await expect(history.getByText('Page one').first()).toBeVisible();

    // Bookmarks page lists it too.
    await chromeApi(chrome, `(api) => api.tabs.create({ url: 'devbrowser://bookmarks', activate: true })`);
    const bookmarks = await app.tab('devbrowser://bookmarks');
    await expect(bookmarks.getByText('Page one').first()).toBeVisible();

    await app.quit();
    const rows = queryDb<{ url: string }>(app.userData, 'select url from history where url like ?', `%/page-one`);
    expect(rows.length).toBeGreaterThan(0);
    expect(queryDb(app.userData, 'select id from bookmarks where url like ?', '%/page-one')).toHaveLength(1);

    // Restart on the same profile: the session comes back.
    const again = await launch({ userData: app.userData });
    try {
      await expect.poll(async () => (await state(again)).tabs.map((t) => t.url.replace(/\/$/, ''))).toEqual(expect.arrayContaining([url, 'devbrowser://history', 'devbrowser://bookmarks']));
      // A clean shutdown shows no recovery bar.
      const chrome2 = await again.chrome();
      await expect(chrome2.getByTestId('recovery-bar')).toHaveCount(0);
    } finally {
      await again.quit();
    }
  } finally {
    if (!process.env['E2E_KEEP']) cleanup(app.userData);
  }
});

test('the settings pages open, including About and Performance', async () => {
  const app = await launch();
  try {
    const chrome = await app.chrome();
    for (const [route, title] of [
      ['privacy', 'Privacy and security'],
      ['permissions', 'Site permissions'],
      ['workspaces', 'Workspaces'],
      ['ai', 'AI and translation'],
      ['vpn', 'DevVPN'],
      ['performance', 'Performance'],
      ['about', 'About and updates'],
    ] as const) {
      await chromeApi(chrome, `(api) => api.tabs.create({ url: 'devbrowser://settings/${route}', activate: true })`);
      const page = await app.tab(`devbrowser://settings/${route}`);
      await expect(page.getByTestId('route-title')).toHaveText(title);
    }
    // About: versions, and updates are disabled in a development build; nothing is an error popup.
    const about = await app.tab('devbrowser://settings/about');
    await expect(about.getByTestId('about-version')).not.toBeEmpty();
    await expect(about.getByTestId('about-electron')).toContainText('45.');
    await expect(about.getByTestId('update-status')).toHaveAttribute('data-phase', 'disabled');
    await expect(about.getByTestId('update-check')).toBeDisabled();
  } finally {
    await app.quit();
    cleanup(app.userData);
  }
});

test('a private window leaves nothing in history', async () => {
  const app = await launch();
    const chrome = await app.chrome();
    const before = new Set(app.app.windows());
    await app.control('/shortcut', { command: 'new-incognito-window' });
    // The new window has its own chrome page (?incognito=1).
    await expect.poll(() => app.app.windows().some((w) => w.url().includes('index.html?incognito=1'))).toBe(true);
    const priv = app.app.windows().find((w) => w.url().includes('index.html?incognito=1'))!;
    expect(before.has(priv)).toBe(false);
    await chromeApi(priv, `(api) => api.tabs.create({ url: ${JSON.stringify(fx.url('/page-secret'))}, activate: true })`);
    const page = await app.tab('/page-secret');
    await expect(page).toHaveTitle('Page secret');
    expect(fx.hits.get('/page-secret')).toBeGreaterThan(0);
  } finally {
    await app.quit();
  }
  try {
    expect(queryDb(app.userData, 'select id from history where url like ?', '%page-secret%')).toHaveLength(0);
  } finally {
    cleanup(app.userData);
  }
});
