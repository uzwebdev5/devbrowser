import { randomInt } from 'node:crypto';

import { GENERATOR_MAX, GENERATOR_MIN, type GeneratorOptions } from '../../../shared/vault/types';

export { GENERATOR_DEFAULTS } from '../../../shared/vault/types';
export type { GeneratorOptions };

const SETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/',
};
const AMBIGUOUS = /[Il1O0o]/g;

export type RandomInt = (maxExclusive: number) => number;
const secureInt: RandomInt = (n) => randomInt(0, n); // uniform: crypto.randomInt rejects values that would bias the result

/** Character classes selected by the options (after removing ambiguous characters). */
export function charsetsFor(o: GeneratorOptions): string[] {
  const sets: string[] = [];
  for (const k of ['lower', 'upper', 'digits', 'symbols'] as const) {
    if (!o[k]) continue;
    const chars = o.avoidAmbiguous ? SETS[k].replace(AMBIGUOUS, '') : SETS[k];
    if (chars.length > 0) sets.push(chars);
  }
  return sets;
}

/**
 * Generates a password: at least one character of every selected class, the rest uniformly from the union, then a
 * Fisher-Yates shuffle (all with crypto.randomInt, no modulo bias). `rand` is injectable for tests only.
 */
export function generatePassword(o: GeneratorOptions, rand: RandomInt = secureInt): string {
  if (!Number.isInteger(o.length) || o.length < GENERATOR_MIN || o.length > GENERATOR_MAX) throw new RangeError(`Length must be ${GENERATOR_MIN}-${GENERATOR_MAX}`);
  const sets = charsetsFor(o);
  if (sets.length === 0) throw new RangeError('Select at least one character type');
  if (o.length < sets.length) throw new RangeError('Length too small for the selected types');
  const union = sets.join('');
  const out: string[] = sets.map((s) => s[rand(s.length)] as string);
  while (out.length < o.length) out.push(union[rand(union.length)] as string);
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j] as string, out[i] as string];
  }
  return out.join('');
}
