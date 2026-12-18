import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KeyProtector } from '../vault/vault-service';

/**
 * TEST ONLY (constructed in index.ts solely for unpackaged runs with DEVBROWSER_TEST=1 where the OS offers no key
 * store, e.g. the Xvfb container): AES-256-GCM with a random per-process key held in memory, so stored ciphertext
 * is never plaintext and is unreadable after the process ends. Never used in a packaged build.
 */
export class EphemeralTestProtector implements KeyProtector {
  private readonly key = randomBytes(32);
  available(): boolean {
    return true;
  }
  protect(plain: Buffer): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), enc]);
  }
  unprotect(cipher: Buffer): Buffer {
    const d = createDecipheriv('aes-256-gcm', this.key, cipher.subarray(0, 12));
    d.setAuthTag(cipher.subarray(12, 28));
    return Buffer.concat([d.update(cipher.subarray(28)), d.final()]);
  }
}
