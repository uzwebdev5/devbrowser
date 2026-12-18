import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { childProcessRunner } from '../../electron/main/vpn/process-runner';
import { WindowsRasAdapter } from '../../electron/main/vpn/windows-ras-adapter';
import { makeEntryName } from '../../shared/vpn/validate';

/**
 * REAL Windows integration (no network connection is ever made): creates DevBrowser-named VPN profiles with the
 * built-in VpnClient cmdlets, reads them back, and removes them. Runs only on Windows with DEVBROWSER_WIN_INTEGRATION=1
 * (set for the windows-latest job in CI). This is what verifies the PowerShell script and cmdlet parameters; the
 * real tunnel test is manual (docs/TESTING-WINDOWS.md, Phase 5).
 */
const enabled = process.platform === 'win32' && process.env['DEVBROWSER_WIN_INTEGRATION'] === '1';

describe.skipIf(!enabled)('Windows VpnClient integration (create, read back, remove; no connection)', () => {
  const adapter = new WindowsRasAdapter({ runner: childProcessRunner });
  const sstp = makeEntryName(`ci${randomBytes(5).toString('hex')}`);
  const l2tp = makeEntryName(`ci${randomBytes(5).toString('hex')}`);
  const ikev2 = makeEntryName(`ci${randomBytes(5).toString('hex')}`);

  afterAll(async () => {
    for (const n of [sstp, l2tp, ikev2]) await adapter.removeProfile(n).catch(() => undefined);
  });

  it('the VpnClient cmdlets are available in Windows PowerShell', async () => {
    expect(await adapter.probe()).toEqual({ ok: true, error: null });
  }, 60_000);

  it('creates an SSTP profile, reads it back, lists it, and removes it', async () => {
    const created = await adapter.createProfile({ name: sstp, server: 'devbrowser-ci-test.invalid', protocol: 'sstp', auth: 'mschapv2' });
    expect(created.name).toBe(sstp);
    expect(created.tunnel.toLowerCase()).toBe('sstp');
    expect(created.status.toLowerCase()).toBe('disconnected');
    expect(created.remember).toBe(false);
    expect(created.splitTunneling).toBe(false);

    const read = await adapter.getConnection(sstp);
    expect(read).toMatchObject({ name: sstp, server: 'devbrowser-ci-test.invalid' });

    const listed = await adapter.listManaged();
    expect(listed.map((c) => c.name)).toContain(sstp);
    expect(listed.every((c) => c.name.startsWith('DevBrowser - '))).toBe(true);

    expect(await adapter.removeProfile(sstp)).toBe(true);
    expect(await adapter.getConnection(sstp)).toBeNull();
    expect(await adapter.removeProfile(sstp)).toBe(false); // already gone: no error
  }, 120_000);

  it('creates an L2TP profile with a pre-shared key', async () => {
    const a = await adapter.createProfile({ name: l2tp, server: '192.0.2.10', protocol: 'l2tp', auth: 'mschapv2', psk: 'vpn' });
    expect(a.tunnel.toLowerCase()).toBe('l2tp');
    expect(await adapter.removeProfile(l2tp)).toBe(true);
  }, 120_000);

  it('creates an IKEv2 profile with EAP (Windows rejects MSCHAPv2/CHAP/PAP for IKEv2)', async () => {
    const b = await adapter.createProfile({ name: ikev2, server: 'devbrowser-ci-test.invalid', protocol: 'ikev2', auth: 'eap' });
    expect(b.tunnel.toLowerCase()).toBe('ikev2');
    expect(b.auth.toLowerCase()).toContain('eap');
    expect(await adapter.removeProfile(ikev2)).toBe(true);
  }, 120_000);

  it('refuses to touch a profile that is not DevBrowser-named, without starting PowerShell', async () => {
    await expect(adapter.removeProfile('Some Other VPN')).rejects.toThrow();
  });

  it('rasdial refuses a connection to a profile that does not exist (no network involved)', async () => {
    const ghost = makeEntryName(`ci${randomBytes(5).toString('hex')}`);
    const r = await adapter.connect(ghost, 'vpn', 'vpn', { protocol: 'sstp', timeoutMs: 30_000 });
    expect(r.ok).toBe(false);
  }, 60_000);
});
