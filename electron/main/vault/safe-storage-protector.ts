import type { KeyProtector } from './vault-service';

/** The slice of Electron's `safeStorage` we use (structural, so tests can fake it). Async API: the sync one is deprecated. */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(s: string): Promise<Buffer>;
  decryptStringAsync(b: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  /** Linux only: 'basic_text' means a hard-coded key (no real protection). */
  getSelectedStorageBackend?(): string;
}

/**
 * KeyProtector backed by Electron safeStorage (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux).
 * Linux `basic_text` is treated as UNAVAILABLE: we never claim protection we do not have. Binary data goes through
 * base64 because safeStorage handles strings. Availability is probed once with `init()` (after app ready) and cached,
 * so `available()` stays synchronous for the status display; before `init()` it reports false (never over-claims).
 */
export class SafeStorageProtector implements KeyProtector {
  private ok = false;

  constructor(
    private readonly ss: SafeStorageLike,
    private readonly platform: string = process.platform,
  ) {}

  async init(): Promise<boolean> {
    try {
      if (!(await this.ss.isAsyncEncryptionAvailable())) this.ok = false;
      else if (this.platform !== 'linux') this.ok = true; // DPAPI / Keychain
      else {
        const backend = this.ss.getSelectedStorageBackend?.();
        this.ok = backend !== undefined && backend !== 'basic_text' && backend !== 'unknown';
      }
    } catch {
      this.ok = false;
    }
    return this.ok;
  }

  available(): boolean {
    return this.ok;
  }

  async protect(plain: Buffer): Promise<Buffer> {
    return this.ss.encryptStringAsync(plain.toString('base64'));
  }

  async unprotect(cipher: Buffer): Promise<Buffer> {
    const { result } = await this.ss.decryptStringAsync(cipher);
    return Buffer.from(result, 'base64');
  }
}
