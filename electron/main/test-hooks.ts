import { createServer } from 'node:http';
import { app } from 'electron';
import type { BrowserCore } from './browser/browser-core';
import type { CoreRegistry } from './windows/core-registry';
import type { AppServices } from './services';
import type { VaultController } from './vault/vault-controller';

/**
 * TEST-ONLY control channel for the container smoke test (`DEVBROWSER_TEST=1`, unpackaged builds only; a packaged
 * app never starts it). Listens on 127.0.0.1 and exposes what native UI (menus, panels) would otherwise hide from a
 * CDP-driven test: the key-menu fill, the pending save prompt and the tab/partition map. It cannot read secrets.
 */
export function installTestHooks(o: { cores: CoreRegistry<BrowserCore>; services: AppServices; vaultCtl: VaultController; mainCore: BrowserCore }): void {
  const port = Number(process.env['DEVBROWSER_TEST_CONTROL_PORT'] ?? 0);
  if (app.isPackaged || process.env['DEVBROWSER_TEST'] !== '1' || !port) return;
  const send = (res: import('node:http').ServerResponse, code: number, body: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      void (async () => {
        try {
          const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          const core = o.mainCore;
          if (req.url === '/state') {
            const snap = core.tabs.snapshot();
            return send(res, 200, {
              activeTab: snap.activeId,
              tabs: snap.tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, discarded: t.discarded === true, pinned: t.pinned })),
              partition: core.tabs.currentPartition,
              workspaces: core.workspacesState(),
              vault: o.vaultCtl.statusDto(),
              pending: o.vaultCtl.pendingFor(core),
            });
          }
          if (req.url === '/shortcut') {
            // Native key handling happens before the renderer, which CDP-injected keys never reach: trigger the command directly.
            core.onShortcut(body['command'] as never);
            return send(res, 200, { ok: true });
          }
          if (req.url === '/discard') {
            // Runs one discard sweep now with the given idle threshold (default 0 = every eligible background tab).
            const n = await core.tabs.sweepInactive(Date.now() + 1, Number(body['idleMs'] ?? 0));
            return send(res, 200, { discarded: n });
          }
          if (req.url === '/vault-fill') {
            const tabId = core.tabs.activeTabId();
            const tab = tabId ? core.tabs.getTab(tabId) : undefined;
            if (!tabId || !tab) return send(res, 200, { ok: false, message: 'no tab' });
            const origin = new URL(tab.url).origin;
            const entry = o.services.vault.unlocked ? o.services.vault.list().find((e) => e.origin === (body['origin'] ?? origin)) : undefined;
            if (!entry) return send(res, 200, { ok: false, message: 'no entry for origin' });
            const r = await o.vaultCtl.fill(core, tabId, entry.id);
            return send(res, 200, { ok: r.ok, message: r.message, reason: r.decision && !r.decision.ok ? r.decision.reason : null });
          }
          if (req.url === '/panel') {
            const p = o.vaultCtl.pendingFor(core);
            if (!p) return send(res, 200, { ok: false, message: 'no pending prompt' });
            await o.vaultCtl.handlePanelAction(core, { type: body['type'] as 'login-save', id: p.id, ...(typeof body['masterPassword'] === 'string' ? { masterPassword: body['masterPassword'] } : {}) });
            return send(res, 200, { ok: true });
          }
          if (req.url === '/vault-fill-entry') {
            const tabId = core.tabs.activeTabId();
            const r = await o.vaultCtl.fill(core, tabId as string, String(body['id']));
            return send(res, 200, { ok: r.ok, message: r.message, reason: r.decision && !r.decision.ok ? r.decision.reason : null });
          }
          send(res, 404, { error: 'unknown' });
        } catch (err) {
          send(res, 500, { error: err instanceof Error ? err.message : 'failed' });
        }
      })();
    });
  });
  server.listen(port, '127.0.0.1');
  app.on('before-quit', () => server.close());
}
