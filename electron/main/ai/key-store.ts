import type { KeyProtector } from '../vault/vault-service';

/**
 * API keys at rest: always ciphertext from the OS key store (Electron safeStorage; DPAPI on Windows). If the OS
 * offers no real protection the key is REFUSED, never stored in plaintext or with a hard-coded key. Plaintext
 * exists only transiently in main while a request is built.
 */
export class KeyStoreUnavailableError extends Error {
  constructor() {
    super('This computer has no operating system key store available, so API keys cannot be stored securely.');
    this.name = 'KeyStoreUnavailableError';
  }
}

export class SecretBox {
  constructor(private readonly protector: KeyProtector) {}

  available(): boolean {
    return this.protector.available();
  }

  async seal(secret: string): Promise<Buffer> {
    if (!this.protector.available()) throw new KeyStoreUnavailableError();
    return Buffer.from(await this.protector.protect(Buffer.from(secret, 'utf8')));
  }

  async open(blob: Buffer): Promise<string> {
    if (!this.protector.available()) throw new KeyStoreUnavailableError();
    return Buffer.from(await this.protector.unprotect(blob)).toString('utf8');
  }
}

/** Basic shape check for a pasted key (the provider decides if it is valid). */
export function normalizeApiKey(raw: string): string | null {
  const k = raw.trim();
  if (k.length < 8 || k.length > 512) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(k)) return null;
  return k;
}
