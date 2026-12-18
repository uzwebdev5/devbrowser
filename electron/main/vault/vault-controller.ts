import { randomBytes } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Menu, dialog, ipcMain, type MenuItemConstructorOptions, type WebContents } from 'electron';
import type { BrowserCore } from '../browser/browser-core';
import type { SettingsService } from '../settings/settings-service';
import type { CoreRegistry } from '../windows/core-registry';
import { IpcHandlerError } from '../ipc/registry';
import { roleOf } from '../security/guards';
import { isFillEligibleOrigin, parseOrigin } from '../../../shared/vault/origin';
import { mapImportCsv, parseCsv, type ImportRow } from '../../../shared/vault/csv';
import { BACKUP_REMINDER_DAYS, type SaveLoginPromptState, type VaultImportPreviewDto, type VaultStatusDto } from '../../../shared/vault/types';
import type { PanelAction } from '../../../shared/privacy/types';
import { ReplyBroker, decideFill, evaluateCapture, fillReplySchema, probeReplySchema, type FillDecision, type ProbedForm } from './autofill';
import type { ClipboardGuard } from './clipboard-guard';
import { VaultError, type VaultService } from './vault-service';

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const PENDING_TTL_MS = 5 * 60_000;

interface PendingLogin {
  id: string;
  origin: string;
  username: string;
  password: string;
  warning: string | null;
  createdAt: number;
  error: string | null;
}

export interface FillOutcome {
  ok: boolean;
  decision?: FillDecision;
  message: string;
}

/** Maps VaultError to a message the UI can show; anything unexpected stays an internal error. */
export async function vaultCall<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof VaultError) throw new IpcHandlerError(err.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_ARGUMENT', err.message);
    throw err;
  }
}

/**
 * Electron glue of DevVault: page-script messages (capture / probe / fill replies), the save-login prompt, the key
 * menu, file dialogs for import/export and the lock triggers. All policy lives in pure modules (autofill.ts,
 * vault-service.ts); this class only moves data between them and Electron.
 */
export class VaultController {
  private readonly pending = new Map<BrowserCore, PendingLogin>();
  private readonly probes = new ReplyBroker<ProbedForm[]>();
  private readonly fills = new ReplyBroker<{ ok: boolean; reason: string }>();
  private imports = new Map<string, { rows: ImportRow[]; format: string; createdAt: number }>();
  private lastCaptureAt = new WeakMap<WebContents, number>();

  constructor(
    private readonly vault: VaultService,
    private readonly settings: SettingsService,
    private readonly cores: CoreRegistry<BrowserCore>,
    private readonly clipboard: ClipboardGuard,
  ) {
    vault.onLockChange((unlocked) => {
      if (!unlocked) {
        void this.clipboard.clearIfUnchanged();
        this.imports.clear();
      }
      this.notifyPages();
    });
    vault.onDataChange(() => this.notifyPages());
  }

  /** Registers the page-script channels. They are `send`-style (not invoke) and validated here. */
  registerPageScriptHandlers(): void {
    ipcMain.on('vault:captured', (event, payload) => this.onCaptured(event, payload));
    ipcMain.on('vault:probe-reply', (event, payload) => {
      const p = probeReplySchema.safeParse(payload);
      if (p.success && this.isTopFrameOfTab(event)) this.probes.reply(p.data.requestId, event.senderFrame, p.data.forms);
    });
    ipcMain.on('vault:fill-reply', (event, payload) => {
      const p = fillReplySchema.safeParse(payload);
      if (p.success && this.isTopFrameOfTab(event)) this.fills.reply(p.data.requestId, event.senderFrame, { ok: p.data.ok, reason: p.data.reason });
    });
  }

  private isTopFrameOfTab(event: { sender: WebContents; senderFrame?: unknown }): boolean {
    return roleOf(event.sender) === 'tab' && !!event.senderFrame && event.senderFrame === (event.sender.mainFrame as unknown);
  }

  notifyPages(): void {
    for (const c of this.cores.all()) c.tabs.sendToInternalPages(['vault'], 'data:changed', 'vault');
  }

  // ------------------------------------------------------------------ status
  statusDto(): VaultStatusDto {
    const s = this.vault.status();
    const last = this.settings.get('vault.last_backup_at');
    const due = (s.entryCount ?? 0) > 0 && (last === null || Date.now() - last > BACKUP_REMINDER_DAYS * 86_400_000);
    return {
      ...s,
      autoLockMinutes: this.settings.get('vault.autolock_minutes'),
      neverSave: this.settings.get('vault.never_save'),
      lastBackupAt: last,
      backupReminderDue: due,
    };
  }

  copyToClipboard(value: string): Promise<void> {
    return this.clipboard.copy(value);
  }

  // ------------------------------------------------------------------ save-login prompt
  private onCaptured(event: { sender: WebContents; senderFrame?: unknown }, payload: unknown): void {
    const core = this.cores.forWebContents(event.sender);
    if (!core || !event.senderFrame) return;
    const now = Date.now();
    if (now - (this.lastCaptureAt.get(event.sender) ?? 0) < 1000) return; // a page cannot spam prompts
    this.lastCaptureAt.set(event.sender, now);
    const frame = event.senderFrame as { url?: string };
    const decision = evaluateCapture({
      sender: { isTabView: roleOf(event.sender) === 'tab', isTopFrame: this.isTopFrameOfTab(event), frameUrl: frame.url ?? '', incognito: core.incognito },
      payload,
      vaultInitialized: this.vault.status().initialized,
      neverSave: this.settings.get('vault.never_save'),
    });
    if (!decision.accept) return;
    let isUpdate = false;
    if (this.vault.unlocked) {
      if (this.vault.hasSameLogin(decision.origin, decision.username, decision.password)) return;
      isUpdate = this.vault.findForOrigin(decision.origin).some((e) => e.username === decision.username);
    }
    this.showPrompt(core, { id: randomBytes(6).toString('hex'), origin: decision.origin, username: decision.username, password: decision.password, warning: decision.warning, createdAt: now, error: null }, isUpdate);
  }

  private showPrompt(core: BrowserCore, p: PendingLogin, isUpdate: boolean): void {
    this.pending.set(core, p);
    const state: SaveLoginPromptState = { id: p.id, origin: p.origin, username: p.username, needsUnlock: !this.vault.unlocked, isUpdate, warning: p.warning, error: p.error };
    core.showSaveLoginPanel(state);
  }

  /** The pending prompt of a window (test hook, status). Never includes the password. */
  pendingFor(core: BrowserCore): SaveLoginPromptState | null {
    const p = this.pending.get(core);
    if (!p || Date.now() - p.createdAt > PENDING_TTL_MS) return null;
    return { id: p.id, origin: p.origin, username: p.username, needsUnlock: !this.vault.unlocked, isUpdate: false, warning: p.warning, error: p.error };
  }

  async handlePanelAction(core: BrowserCore, action: PanelAction): Promise<void> {
    if (action.type !== 'login-save' && action.type !== 'login-never' && action.type !== 'login-dismiss') return;
    const p = this.pending.get(core);
    if (!p || p.id !== action.id) return;
    if (Date.now() - p.createdAt > PENDING_TTL_MS) {
      this.clear(core);
      return;
    }
    if (action.type === 'login-dismiss') {
      this.clear(core);
    } else if (action.type === 'login-never') {
      const list = this.settings.get('vault.never_save');
      if (!list.includes(p.origin)) this.settings.set('vault.never_save', [...list, p.origin].slice(0, 1000));
      this.clear(core);
      this.notifyPages();
    } else {
      try {
        if (!this.vault.unlocked) {
          if (!action.masterPassword) throw new VaultError('LOCKED', 'Enter your master password to save this login');
          await this.vault.unlock(action.masterPassword);
        }
        this.vault.upsertLogin(p.origin, p.username, p.password);
        this.clear(core);
      } catch (err) {
        if (!(err instanceof VaultError)) throw err;
        p.error = err.message;
        this.showPrompt(core, p, false);
      }
    }
  }

  private clear(core: BrowserCore): void {
    const p = this.pending.get(core);
    if (p) p.password = '';
    this.pending.delete(core);
    core.hideSaveLoginPanel();
  }

  // ------------------------------------------------------------------ autofill
  /** Key button: native menu (draws above page views). Selecting an account is the explicit user action. */
  openMenu(core: BrowserCore, x: number, y: number): void {
    const tabId = core.tabs.activeTabId();
    const tab = tabId ? core.tabs.getTab(tabId) : undefined;
    const origin = tab ? parseOrigin(tab.url) : null;
    const items: MenuItemConstructorOptions[] = [];
    const st = this.vault.status();
    if (!st.initialized) items.push({ label: 'Set up DevVault…', click: () => core.tabs.openInternal('vault') });
    else if (!this.vault.unlocked) items.push({ label: 'Unlock DevVault…', click: () => core.tabs.openInternal('vault') });
    else if (!tab || !isFillEligibleOrigin(origin)) items.push({ label: 'DevVault fills only https pages', enabled: false });
    else {
      this.vault.touch();
      const matches = this.vault.findForOrigin(origin);
      if (matches.length === 0) items.push({ label: `No saved logins for ${new URL(origin).host}`, enabled: false });
      for (const m of matches) {
        items.push({ label: `Fill ${m.username || '(no username)'}`, click: () => void this.fill(core, tabId as string, m.id).then((r) => this.report(core, r)) });
      }
    }
    items.push({ type: 'separator' }, { label: 'Open DevVault', click: () => core.tabs.openInternal('vault') });
    Menu.buildFromTemplate(items).popup({ x, y });
  }

  private report(core: BrowserCore, r: FillOutcome): void {
    if (r.ok || core.window.isDestroyed()) return;
    void dialog.showMessageBox(core.window, { type: 'warning', message: 'DevVault did not fill this page', detail: r.message });
  }

  /**
   * Fills the saved login `entryId` into tab `tabId`. Order matters: (1) read the live top frame, (2) probe the forms
   * (no secret sent), (3) decide, (4) re-read the frame, (5) only then fetch the secret and send it.
   */
  async fill(core: BrowserCore, tabId: string, entryId: string): Promise<FillOutcome> {
    const wc = core.tabs.webContentsFor(tabId);
    if (!wc) return { ok: false, message: 'The tab is gone.' };
    if (!this.vault.unlocked) return { ok: false, message: 'The vault is locked.' };
    const frame = wc.mainFrame;
    const entry = this.vault.list().find((e) => e.id === entryId);
    if (!entry) return { ok: false, message: 'That login no longer exists.' };
    const probe = this.probes.begin(frame);
    frame.send('vault:probe', { requestId: probe.requestId });
    const forms = await probe.result;
    if (forms === null) return { ok: false, message: 'The page did not answer (it may still be loading).' };
    const decision = decideFill({ frameUrl: frame.url, entryOrigin: entry.origin, forms, incognito: core.incognito, incognitoExplicit: true });
    if (!decision.ok) return { ok: false, decision, message: decision.message };
    // Navigation race: the frame must still be on the same origin when the secret is released.
    if (wc.isDestroyed() || wc.mainFrame !== frame || parseOrigin(frame.url) !== entry.origin) return { ok: false, message: 'The page changed while filling. Nothing was filled.' };
    const secret = this.vault.secretForFill(entryId);
    const fill = this.fills.begin(frame);
    frame.send('vault:fill', { requestId: fill.requestId, formIndex: decision.formIndex, actions: decision.actions, username: secret.username, password: secret.password });
    const reply = await fill.result;
    if (!reply) return { ok: false, decision, message: 'The page did not answer.' };
    return { ok: reply.ok, decision, message: reply.ok ? 'Filled.' : reply.reason };
  }

  // ------------------------------------------------------------------ import / export
  async importPick(core: BrowserCore, kind: 'csv' | 'dvvault', passphrase?: string): Promise<VaultImportPreviewDto | null> {
    const picked = await dialog.showOpenDialog(core.window, {
      title: kind === 'csv' ? 'Import passwords from CSV' : 'Import an encrypted DevBrowser vault export',
      properties: ['openFile'],
      filters: kind === 'csv' ? [{ name: 'CSV', extensions: ['csv'] }] : [{ name: 'DevBrowser vault export', extensions: ['dvvault'] }],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return null;
    const wanted = kind === 'csv' ? '.csv' : '.dvvault';
    if (extname(file).toLowerCase() !== wanted) throw new VaultError('INVALID', `Choose a ${wanted} file`);
    if ((await stat(file)).size > MAX_IMPORT_BYTES) throw new VaultError('INVALID', 'The file is larger than 10 MB');
    const buf = await readFile(file);
    let rows: ImportRow[];
    let format = 'dvvault';
    let skippedList: { line: number; reason: string }[] = [];
    if (kind === 'csv') {
      const mapped = mapImportCsv(parseCsv(buf.toString('utf8')));
      rows = mapped.rows;
      format = mapped.format;
      skippedList = mapped.skipped;
    } else {
      if (!passphrase) throw new VaultError('INVALID', 'Enter the export passphrase');
      rows = await this.vault.readEncryptedExport(buf, passphrase);
    }
    buf.fill(0);
    const token = randomBytes(8).toString('hex');
    this.imports.clear();
    this.imports.set(token, { rows, format, createdAt: Date.now() });
    const duplicates = this.vault.unlocked ? rows.filter((r) => this.vault.hasSameLogin(r.origin, r.username, r.password)).length : 0;
    return {
      token,
      format,
      count: rows.length,
      duplicates,
      skipped: skippedList.length,
      skippedSamples: skippedList.slice(0, 5).map((s) => `line ${s.line}: ${s.reason}`),
      sample: rows.slice(0, 5).map((r) => ({ title: r.title, origin: r.origin, username: r.username })),
    };
  }

  importCommit(token: string): { added: number; duplicates: number } {
    const p = this.imports.get(token);
    if (!p || Date.now() - p.createdAt > 10 * 60_000) throw new VaultError('INVALID', 'The import expired. Choose the file again');
    this.imports.delete(token);
    return this.vault.importRows(p.rows);
  }

  importCancel(token: string): void {
    this.imports.delete(token);
  }

  /** Writes `data` to a path the user picks (save dialog). Returns the path, or null if cancelled. */
  async saveFile(core: BrowserCore, title: string, defaultName: string, ext: '.csv' | '.dvvault', data: string | Buffer): Promise<string | null> {
    const r = await dialog.showSaveDialog(core.window, { title, defaultPath: defaultName, filters: [{ name: ext.slice(1).toUpperCase(), extensions: [ext.slice(1)] }] });
    if (r.canceled || !r.filePath) return null;
    const path = extname(r.filePath).toLowerCase() === ext ? r.filePath : `${r.filePath}${ext}`;
    await writeFile(path, data, { mode: 0o600 });
    return path;
  }
}
