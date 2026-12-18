import type { SecretBox } from '../ai/key-store';
import type { VpnCredentials } from './provider';

export interface SealedCredentials {
  usernameEnc: Buffer;
  secretEnc: Buffer;
}

/**
 * VPN credentials at rest: always ciphertext from the OS key store through the same `SecretBox` the AI keys use
 * (Electron safeStorage; DPAPI on Windows). If the OS offers no real protection sealing THROWS (KeyStoreUnavailableError);
 * there is no plaintext fallback. This also applies to VPN Gate's public credentials, so there is exactly one code path.
 * Plaintext exists only in memory while a connection is made.
 */
export class CredentialManager {
  constructor(private readonly box: SecretBox) {}

  available(): boolean {
    return this.box.available();
  }

  async seal(c: VpnCredentials): Promise<SealedCredentials> {
    const usernameEnc = await this.box.seal(c.username);
    const secretEnc = await this.box.seal(JSON.stringify({ p: c.password, ...(c.psk !== undefined ? { k: c.psk } : {}) }));
    return { usernameEnc, secretEnc };
  }

  async open(s: SealedCredentials): Promise<VpnCredentials> {
    const username = await this.box.open(s.usernameEnc);
    const secret = JSON.parse(await this.box.open(s.secretEnc)) as { p?: unknown; k?: unknown };
    if (typeof secret.p !== 'string') throw new Error('Stored VPN credentials are unreadable.');
    return { username, password: secret.p, ...(typeof secret.k === 'string' ? { psk: secret.k } : {}) };
  }
}
