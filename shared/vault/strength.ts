/**
 * Small password strength estimator (no dependency; zxcvbn deliberately not added, see ARCHITECTURE.md 11).
 * It is ADVISORY: a length/pool estimate reduced for repeats, sequences, keyboard walks and a short list of the most
 * common passwords. It cannot know about leaked passwords. Pure.
 */

const COMMON = new Set([
  'password', 'passw0rd', 'p@ssw0rd', '123456', '12345678', '123456789', '1234567890', 'qwerty', 'qwertyuiop', 'abc123', 'letmein', 'welcome',
  'monkey', 'dragon', 'football', 'baseball', 'iloveyou', 'admin', 'administrator', 'login', 'master', 'sunshine', 'princess', 'shadow',
  'superman', 'trustno1', 'whatever', 'freedom', 'starwars', 'hello', 'secret', 'changeme', 'default', 'computer', 'internet', 'michael',
  'jordan', 'harley', 'ranger', 'buster', 'thomas', 'summer', 'winter', 'spring', 'autumn', 'google', 'facebook', 'pass', 'test', 'guest', 'root', 'toor',
]);

const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890', 'azertyuiop', 'qwertzuiop'];

export interface Strength {
  /** 0 very weak .. 4 strong. */
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Very weak' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  bits: number;
}

const LABELS = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'] as const;

function poolSize(pw: string): number {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[ -/:-@[-`{-~]/.test(pw)) pool += 33;
  if (/[^\u0000-\u007f]/.test(pw)) pool += 100;
  return Math.max(pool, 1);
}

/** Marks characters that are part of a repeat run (3+), an ascending/descending run (3+) or a keyboard walk (3+). */
function predictable(pw: string): boolean[] {
  const mark = new Array<boolean>(pw.length).fill(false);
  const lower = pw.toLowerCase();
  const code = (i: number): number => lower.charCodeAt(i);
  let i = 0;
  while (i < lower.length) {
    let j = i + 1;
    while (j < lower.length && code(j) === code(i)) j++;
    if (j - i >= 3) for (let k = i; k < j; k++) mark[k] = true;
    i = j;
  }
  for (const step of [1, -1]) {
    i = 0;
    while (i < lower.length - 1) {
      let j = i + 1;
      while (j < lower.length && code(j) - code(j - 1) === step) j++;
      if (j - i >= 3) for (let k = i; k < j; k++) mark[k] = true;
      i = j > i + 1 ? j : i + 1;
    }
  }
  for (const row of KEYBOARD_ROWS) {
    for (const r of [row, [...row].reverse().join('')]) {
      for (let s = 0; s + 3 <= lower.length; s++) {
        let len = 3;
        if (!r.includes(lower.slice(s, s + 3))) continue;
        while (s + len < lower.length && r.includes(lower.slice(s, s + len + 1))) len++;
        for (let k = s; k < s + len; k++) mark[k] = true;
      }
    }
  }
  return mark;
}

function normalizeForDictionary(pw: string): string {
  return pw
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[$5]/g, 's')
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/\d+$/, '')
    .replace(/[^a-z0-9]+$/, '');
}

export function estimateStrength(pw: string): Strength {
  if (pw.length === 0) return { score: 0, label: 'Very weak', bits: 0 };
  const chars = [...pw];
  const pool = poolSize(pw);
  const mark = predictable(pw);
  const predictableCount = mark.filter(Boolean).length;
  // Distinct-character penalty: "abababab" has little entropy even though it is not a run.
  const distinct = new Set(chars).size;
  const effective = Math.max(0, Math.min(chars.length - predictableCount, distinct * 1.5));
  let bits = effective * Math.log2(pool) + predictableCount * 1;
  const dict = normalizeForDictionary(pw);
  if (COMMON.has(pw.toLowerCase()) || COMMON.has(dict)) bits = Math.min(bits, 10);
  else if ([...COMMON].some((w) => w.length >= 5 && dict.includes(w))) bits = Math.min(bits, bits * 0.5 + 8);
  bits = Math.round(bits * 10) / 10;
  const score = bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
  return { score, label: LABELS[score], bits };
}

export const MASTER_PASSWORD_MIN_LENGTH = 12;

/** Why a master password is refused (null = acceptable). Length is a hard rule; the meter is advisory beyond it. */
export function masterPasswordProblem(pw: string): string | null {
  if ([...pw].length < MASTER_PASSWORD_MIN_LENGTH) return `The master password needs at least ${MASTER_PASSWORD_MIN_LENGTH} characters`;
  if (estimateStrength(pw).score < 2) return 'That master password is too easy to guess. Use a longer phrase or mix more character types';
  return null;
}
