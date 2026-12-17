import { randomBytes } from 'node:crypto';

/**
 * UUIDv7 (time-ordered): 48-bit unix ms timestamp, version 7, random remainder.
 * Time ordering keeps primary-key inserts roughly append-only and lets ids sort by creation.
 */
export function newId(now: number = Date.now()): string {
  const b = randomBytes(16);
  const ts = BigInt(Math.max(0, Math.floor(now)));
  for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
