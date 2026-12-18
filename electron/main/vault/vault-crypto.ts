/**
 * DevVault cryptographic primitives (Node `crypto` only, no custom primitives). Pure: no Electron, no database.
 *
 *   master password --scrypt(salt, N, r, p)--> KEK_pw  --AES-256-GCM wrap--> DEK (random 256 bit)
 *   recovery key (random 256 bit) --HKDF--> KEK_rec  --AES-256-GCM wrap--> DEK (second copy)
 *   DEK --HKDF--> entryKey (entry encryption), indexKey (HMAC of origins)
 *
 * Every AES-GCM encryption uses a fresh random 96-bit nonce and binds Associated Data (format + entry id + field),
 * so a ciphertext cannot be moved to another entry/field without failing authentication.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const FORMAT_VERSION = 1;
export const KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const SALT_BYTES = 16;

/** D5: scrypt N=2^17, r=8, p=1 (about 128 MiB, a few hundred ms). */
export const DEFAULT_KDF = { id: 'scrypt', N: 131_072, r: 8, p: 1 } as const;
/** Floor accepted when READING a header (a tampered header cannot silently downgrade the work factor below this). */
export const MIN_KDF_N = 65_536;

export interface KdfParams {
  id: 'scrypt';
  N: number;
  r: number;
  p: number;
  /** base64 */
  salt: string;
}

export interface Sealed {
  nonce: Buffer;
  ct: Buffer;
  tag: Buffer;
}

export class CryptoError extends Error {
  constructor(readonly code: 'AUTH_FAILED' | 'BAD_PARAMS' | 'BAD_FORMAT', message: string) {
    super(message);
    this.name = 'CryptoError';
  }
}

export function zero(...bufs: (Buffer | Uint8Array | null | undefined)[]): void {
  for (const b of bufs) b?.fill(0);
}

export const aad = {
  wrapPassword: (): Buffer => Buffer.from(`dv${FORMAT_VERSION}|header|dek-pw`),
  wrapRecovery: (): Buffer => Buffer.from(`dv${FORMAT_VERSION}|header|dek-rec`),
  entry: (id: string, field = 'record'): Buffer => Buffer.from(`dv${FORMAT_VERSION}|entry|${id}|${field}`),
  exportFile: (): Buffer => Buffer.from(`dv${FORMAT_VERSION}|export|records`),
};

export function seal(key: Buffer, plaintext: Buffer, ad: Buffer): Sealed {
  const nonce = randomBytes(NONCE_BYTES);
  const c = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  c.setAAD(ad);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { nonce, ct, tag: c.getAuthTag() };
}

export function open(key: Buffer, s: Sealed, ad: Buffer): Buffer {
  if (s.nonce.length !== NONCE_BYTES || s.tag.length !== TAG_BYTES) throw new CryptoError('BAD_FORMAT', 'Bad nonce or tag length');
  try {
    const d = createDecipheriv('aes-256-gcm', key, s.nonce, { authTagLength: TAG_BYTES });
    d.setAAD(ad);
    d.setAuthTag(s.tag);
    return Buffer.concat([d.update(s.ct), d.final()]);
  } catch {
    throw new CryptoError('AUTH_FAILED', 'Authentication failed');
  }
}

/** `nonce || ct || tag` as one blob (header wraps). */
export function pack(s: Sealed): Buffer {
  return Buffer.concat([s.nonce, s.ct, s.tag]);
}
export function unpack(b: Buffer): Sealed {
  if (b.length < NONCE_BYTES + TAG_BYTES) throw new CryptoError('BAD_FORMAT', 'Blob too short');
  return { nonce: b.subarray(0, NONCE_BYTES), ct: b.subarray(NONCE_BYTES, b.length - TAG_BYTES), tag: b.subarray(b.length - TAG_BYTES) };
}

export function validateKdf(k: KdfParams, minN = MIN_KDF_N): void {
  const pow2 = Number.isInteger(k.N) && k.N > 1 && (k.N & (k.N - 1)) === 0;
  if (k.id !== 'scrypt' || !pow2 || k.N < minN || k.N > 2 ** 22 || k.r < 8 || k.r > 32 || k.p < 1 || k.p > 16) throw new CryptoError('BAD_PARAMS', 'Unsupported or unsafe KDF parameters');
  const salt = Buffer.from(k.salt, 'base64');
  if (salt.length < SALT_BYTES) throw new CryptoError('BAD_PARAMS', 'KDF salt too short');
}

export function newKdf(base: { N: number; r: number; p: number } = DEFAULT_KDF): KdfParams {
  return { id: 'scrypt', N: base.N, r: base.r, p: base.p, salt: randomBytes(SALT_BYTES).toString('base64') };
}

/** scrypt of the NFKC-normalised password (asynchronous: the main thread stays responsive). */
export function deriveKek(password: string, k: KdfParams, minN = MIN_KDF_N): Promise<Buffer> {
  validateKdf(k, minN);
  const pw = Buffer.from(password.normalize('NFKC'), 'utf8');
  const maxmem = 128 * k.N * k.r + 128 * k.r * k.p + 32 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    scrypt(pw, Buffer.from(k.salt, 'base64'), KEY_BYTES, { N: k.N, r: k.r, p: k.p, maxmem }, (err, key) => {
      zero(pw);
      if (err) reject(new CryptoError('BAD_PARAMS', 'Key derivation failed'));
      else resolve(key);
    });
  });
}

const hkdf = (ikm: Buffer, salt: Buffer, info: string): Buffer => Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(info), KEY_BYTES));
const NO_SALT = Buffer.alloc(0);

export const deriveEntryKey = (dek: Buffer): Buffer => hkdf(dek, NO_SALT, 'devbrowser/vault/entry/v1');
export const deriveIndexKey = (dek: Buffer): Buffer => hkdf(dek, NO_SALT, 'devbrowser/vault/index/v1');
export const deriveRecoveryKek = (recoveryKey: Buffer, salt: Buffer): Buffer => hkdf(recoveryKey, salt, 'devbrowser/vault/kek-rec/v1');

export function originHash(indexKey: Buffer, origin: string): Buffer {
  return createHmac('sha256', indexKey).update(origin).digest();
}

export const randomKey = (): Buffer => randomBytes(KEY_BYTES);

export function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- recovery key text form: RFC 4648 base32, 8 groups of 4 plus a 4-char tail ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeRecoveryKey(key: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of key) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return (out.match(/.{1,4}/g) ?? []).join('-');
}

/** Returns the 32 key bytes, or null for anything that is not a valid recovery key (case, dashes and spaces ignored). */
export function decodeRecoveryKey(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, '');
  if (clean.length !== 52 || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return out.length === 32 ? Buffer.from(out) : null;
}
