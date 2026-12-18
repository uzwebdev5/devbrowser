import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Db, type Repositories } from '../../database';
import { CryptoError, aad, decodeRecoveryKey, deriveEntryKey, encodeRecoveryKey, open, randomKey, seal, validateKdf, zero } from '../../electron/main/vault/vault-crypto';
import { SafeStorageProtector } from '../../electron/main/vault/safe-storage-protector';
import { VaultError, VaultService, type KeyProtector } from '../../electron/main/vault/vault-service';

const FAST = { N: 1024, r: 8, p: 1 };
const PW = 'correct horse battery staple 42';

class FakeProtector implements KeyProtector {
  constructor(public isAvailable = true) {}
  available(): boolean {
    return this.isAvailable;
  }
  protect(plain: Buffer): Buffer {
    return Buffer.concat([Buffer.from('OS:'), Buffer.from(plain).reverse()]);
  }
  unprotect(cipher: Buffer): Buffer {
    return Buffer.from(cipher.subarray(3)).reverse();
  }
}

class FakeTimers {
  fns: { fn: () => void; ms: number; id: number; live: boolean }[] = [];
  set(fn: () => void, ms: number): number {
    const t = { fn, ms, id: this.fns.length, live: true };
    this.fns.push(t);
    return t.id;
  }
  clear(id: unknown): void {
    const t = this.fns[id as number];
    if (t) t.live = false;
  }
  fire(): void {
    for (const t of this.fns) if (t.live) { t.live = false; t.fn(); }
  }
  get pending(): number {
    return this.fns.filter((t) => t.live).length;
  }
}

let db: Db;
let repos: Repositories;
let protector: FakeProtector;
let timers: FakeTimers;
let now: number;
let autoMs: number;

const make = (over: Partial<ConstructorParameters<typeof VaultService>[0]> = {}): VaultService =>
  new VaultService({ repo: repos.vault, protector, kdf: FAST, minN: FAST.N, now: () => now, autoLockMs: () => autoMs, timers, ...over });

beforeEach(() => {
  db = openMemoryDatabase();
  repos = createRepositories(db);
  protector = new FakeProtector(true);
  timers = new FakeTimers();
  now = 1_700_000_000_000;
  autoMs = 5 * 60_000;
});

describe('vault crypto primitives', () => {
  it('round-trips and rejects tampering, wrong AAD and wrong key', () => {
    const key = randomKey();
    const s = seal(key, Buffer.from('secret'), aad.entry('id-1'));
    expect(open(key, s, aad.entry('id-1')).toString()).toBe('secret');
    const flipped = { ...s, ct: Buffer.from(s.ct) };
    flipped.ct[0] = (flipped.ct[0] as number) ^ 1;
    expect(() => open(key, flipped, aad.entry('id-1'))).toThrow(CryptoError);
    expect(() => open(key, { ...s, tag: Buffer.alloc(16) }, aad.entry('id-1'))).toThrow(CryptoError);
    expect(() => open(key, s, aad.entry('id-2'))).toThrow(CryptoError); // swapped between entries
    expect(() => open(key, s, aad.entry('id-1', 'password'))).toThrow(CryptoError); // other field
    expect(() => open(randomKey(), s, aad.entry('id-1'))).toThrow(CryptoError);
  });
  it('uses a fresh 96-bit nonce every time', () => {
    const key = randomKey();
    const nonces = new Set(Array.from({ length: 500 }, () => seal(key, Buffer.from('x'), aad.entry('a')).nonce.toString('hex')));
    expect(nonces.size).toBe(500);
    expect(seal(key, Buffer.from('x'), aad.entry('a')).nonce.length).toBe(12);
  });
  it('recovery key text form round-trips and rejects junk', () => {
    const k = randomBytes(32);
    const text = encodeRecoveryKey(k);
    expect(text).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    expect(decodeRecoveryKey(text.toLowerCase().replaceAll('-', ' '))?.equals(k)).toBe(true);
    expect(decodeRecoveryKey('ABCD')).toBeNull();
    expect(decodeRecoveryKey(`${text.slice(0, -1)}1`)).toBeNull();
  });
  it('refuses unsafe KDF parameters read from a header', () => {
    const salt = randomBytes(16).toString('base64');
    expect(() => validateKdf({ id: 'scrypt', N: 1024, r: 8, p: 1, salt })).toThrow(CryptoError); // below the floor
    expect(() => validateKdf({ id: 'scrypt', N: 65536 + 1, r: 8, p: 1, salt })).toThrow(CryptoError);
    expect(() => validateKdf({ id: 'scrypt', N: 131072, r: 8, p: 1, salt: 'AA==' })).toThrow(CryptoError);
    expect(() => validateKdf({ id: 'scrypt', N: 131072, r: 8, p: 1, salt })).not.toThrow();
  });
  it('zero() clears buffers', () => {
    const b = Buffer.from('abc');
    zero(b);
    expect([...b]).toEqual([0, 0, 0]);
  });
});

describe('VaultService setup / unlock', () => {
  it('setup unlocks, returns a recovery key and enforces the master password rules', async () => {
    const v = make();
    expect(v.status().initialized).toBe(false);
    await expect(v.setup('short')).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    await expect(v.setup('passwordpassword')).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    const { recoveryKey } = await v.setup(PW);
    expect(decodeRecoveryKey(recoveryKey)).not.toBeNull();
    expect(v.status()).toMatchObject({ initialized: true, unlocked: true, protection: 'kdf+safestorage', entryCount: 0 });
    await expect(v.setup(PW)).rejects.toMatchObject({ code: 'ALREADY_INITIALIZED' });
  });

  it('wrong password fails and nothing unlocks; the right one does', async () => {
    const v = make();
    await v.setup(PW);
    v.lock();
    await expect(v.unlock('wrong password entirely')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    expect(v.unlocked).toBe(false);
    await v.unlock(PW);
    expect(v.unlocked).toBe(true);
  });

  it('reads the KDF parameters from the header, not from the running configuration', async () => {
    const a = make({ kdf: { N: 2048, r: 8, p: 1 }, minN: 1024 });
    await a.setup(PW);
    a.lock();
    const b = make({ kdf: { N: 1024, r: 8, p: 1 }, minN: 1024 }); // different defaults
    expect(b.status().kdf).toEqual({ N: 2048, r: 8, p: 1 });
    await b.unlock(PW);
    expect(b.unlocked).toBe(true);
  });

  it('rate-limits repeated wrong passwords and persists the counter', async () => {
    const v = make();
    await v.setup(PW);
    v.lock();
    for (let i = 0; i < 5; i++) await expect(v.unlock('nope nope nope nope')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await expect(v.unlock(PW)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    // a NEW service instance (restart) sees the same counter
    await expect(make().unlock(PW)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    now += 10_000;
    await v.unlock(PW);
    expect(v.unlocked).toBe(true);
  });

  it('a damaged or downgraded header is reported, not trusted', async () => {
    const v = make();
    await v.setup(PW);
    const h = JSON.parse(repos.vault.getHeader()!.payload.toString()) as { kdf: { N: number } };
    h.kdf.N = 16;
    repos.vault.putHeader({ payload: Buffer.from(JSON.stringify(h)), formatVersion: 1 });
    v.lock();
    await expect(v.unlock(PW)).rejects.toMatchObject({ code: 'CORRUPT' });
  });
});

describe('OS key protection (safeStorage)', () => {
  it('wraps the key with the OS store when available', async () => {
    const v = make();
    await v.setup(PW);
    const h = JSON.parse(repos.vault.getHeader()!.payload.toString()) as { protection: string; dekPw: string };
    expect(h.protection).toBe('kdf+safestorage');
    expect(Buffer.from(h.dekPw, 'base64').subarray(0, 3).toString()).toBe('OS:');
  });

  it('falls back to KDF-only when the OS store is unavailable and says so', async () => {
    protector.isAvailable = false;
    const v = make();
    await v.setup(PW);
    expect(v.status()).toMatchObject({ protection: 'kdf', osProtectionAvailable: false });
    v.lock();
    await v.unlock(PW);
    expect(v.unlocked).toBe(true);
  });

  it('a vault protected by the OS cannot be opened with the password where the OS store is gone; recovery key works', async () => {
    const v = make();
    const { recoveryKey } = await v.setup(PW);
    v.create({ origin: 'https://a.test', username: 'u', password: 'p1' });
    v.lock();
    protector.isAvailable = false;
    await expect(v.unlock(PW)).rejects.toMatchObject({ code: 'DEVICE_KEY_UNAVAILABLE' });
    await v.unlockWithRecovery(recoveryKey, 'a brand new master password 7');
    expect(v.list()).toHaveLength(1);
    expect(v.status().protection).toBe('kdf'); // re-wrapped without the OS layer, honestly reported
    v.lock();
    await v.unlock('a brand new master password 7');
  });

  it('SafeStorageProtector treats Linux basic_text as unavailable and never calls the Linux-only API elsewhere', async () => {
    const base = { isAsyncEncryptionAvailable: async () => true, encryptStringAsync: async (s: string) => Buffer.from(s), decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false }) };
    const avail = async (ss: ConstructorParameters<typeof SafeStorageProtector>[0], platform: string) => {
      const p = new SafeStorageProtector(ss, platform);
      expect(p.available()).toBe(false); // never over-claims before init()
      await p.init();
      return p.available();
    };
    expect(await avail({ ...base, getSelectedStorageBackend: () => 'basic_text' }, 'linux')).toBe(false);
    expect(await avail({ ...base, getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux')).toBe(true);
    expect(await avail({ ...base, getSelectedStorageBackend: () => { throw new Error('linux only'); } }, 'win32')).toBe(true);
    expect(await avail({ ...base, isAsyncEncryptionAvailable: async () => false }, 'win32')).toBe(false);
    expect(await avail({ ...base, isAsyncEncryptionAvailable: async () => { throw new Error('boom'); } }, 'win32')).toBe(false);
    const p = new SafeStorageProtector(base, 'win32');
    const data = randomBytes(40);
    expect((await p.unprotect(await p.protect(data))).equals(data)).toBe(true);
  });
});

describe('master password change, recovery key', () => {
  it('changing the master password keeps every entry and re-wraps only the key', async () => {
    const v = make();
    await v.setup(PW);
    const e = v.create({ origin: 'https://a.test', username: 'u', password: 'secret-1', notes: 'n' });
    const before = repos.vault.getEntry(e.id)!;
    await expect(v.changeMasterPassword('wrong old password', 'another long passphrase 99')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await v.changeMasterPassword(PW, 'another long passphrase 99');
    const after = repos.vault.getEntry(e.id)!;
    expect(after.payload.equals(before.payload)).toBe(true); // entries were not re-encrypted
    v.lock();
    await expect(v.unlock(PW)).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await v.unlock('another long passphrase 99');
    expect(v.reveal(e.id).password).toBe('secret-1');
  });

  it('recovery key unlocks, sets a new master password and stays valid; a new key invalidates the old one', async () => {
    const v = make();
    const { recoveryKey } = await v.setup(PW);
    const e = v.create({ origin: 'https://a.test', username: 'u', password: 'secret-1' });
    v.lock();
    await expect(v.unlockWithRecovery('AAAA-AAAA', 'whatever long passphrase 1')).rejects.toMatchObject({ code: 'WRONG_RECOVERY_KEY' });
    await expect(v.unlockWithRecovery(encodeRecoveryKey(randomBytes(32)), 'whatever long passphrase 1')).rejects.toMatchObject({ code: 'WRONG_RECOVERY_KEY' });
    await v.unlockWithRecovery(recoveryKey, 'whatever long passphrase 1');
    expect(v.reveal(e.id).password).toBe('secret-1');
    v.lock();
    await v.unlock('whatever long passphrase 1');
    const { recoveryKey: fresh } = await v.regenerateRecoveryKey('whatever long passphrase 1');
    expect(fresh).not.toBe(recoveryKey);
    v.lock();
    await expect(v.unlockWithRecovery(recoveryKey, 'x long enough passphrase 5')).rejects.toMatchObject({ code: 'WRONG_RECOVERY_KEY' });
    await v.unlockWithRecovery(fresh, 'x long enough passphrase 5');
  });
});

describe('entries', () => {
  it('stores nothing readable in the database (scan of every column and the whole file image)', async () => {
    const v = make();
    await v.setup(PW);
    v.create({ origin: 'https://secret-site.example', title: 'Visible Title', username: 'alice@example.org', password: 'Tr0ub4dor&3-UNIQUE', notes: 'my private note' });
    const dump = db.serialize().toString('latin1');
    for (const needle of ['secret-site.example', 'Visible Title', 'alice@example.org', 'Tr0ub4dor&3-UNIQUE', 'my private note', PW]) expect(dump.includes(needle), needle).toBe(false);
  });

  it('CRUD, search, exact-origin lookup', async () => {
    const v = make();
    await v.setup(PW);
    const a = v.create({ origin: 'https://example.com/login?x=1', username: 'alice', password: 'pw-a', title: 'Example' });
    v.create({ origin: 'https://sub.example.com', username: 'bob', password: 'pw-b' });
    expect(a.origin).toBe('https://example.com');
    expect(v.search('ali').map((e) => e.id)).toEqual([a.id]);
    expect(v.search('pw-a')).toHaveLength(0); // passwords are not searchable
    expect(v.findForOrigin('https://example.com').map((e) => e.username)).toEqual(['alice']);
    expect(v.findForOrigin('https://sub.example.com').map((e) => e.username)).toEqual(['bob']);
    expect(v.findForOrigin('http://example.com')).toHaveLength(0);
    v.update(a.id, { password: 'changed' });
    expect(v.reveal(a.id).password).toBe('changed');
    expect(() => v.create({ origin: 'ftp://x.test', password: 'p' })).toThrow(VaultError);
    expect(() => v.create({ origin: 'https://x.test', password: '' })).toThrow(VaultError);
    v.delete(a.id);
    expect(() => v.reveal(a.id)).toThrow(VaultError);
    expect(v.list()).toHaveLength(1);
  });

  it('a ciphertext moved to another entry id fails integrity and is not listed', async () => {
    const v = make();
    await v.setup(PW);
    const a = v.create({ origin: 'https://a.test', username: 'a', password: 'pa' });
    const b = v.create({ origin: 'https://b.test', username: 'b', password: 'pb' });
    const rowA = repos.vault.getEntry(a.id)!;
    repos.vault.putEntry({ id: b.id, originHash: rowA.originHash, payload: rowA.payload, nonce: rowA.nonce, tag: rowA.tag, formatVersion: 1 });
    v.lock();
    await v.unlock(PW);
    expect(v.list().map((e) => e.id)).toEqual([a.id]); // the swapped row is dropped, the vault still works
    expect(() => v.reveal(b.id)).toThrow(/integrity/);
  });

  it('a tampered payload bit fails reveal', async () => {
    const v = make();
    await v.setup(PW);
    const a = v.create({ origin: 'https://a.test', username: 'a', password: 'pa' });
    const row = repos.vault.getEntry(a.id)!;
    row.payload[0] = (row.payload[0] as number) ^ 0xff;
    repos.vault.putEntry({ ...row });
    expect(() => v.reveal(a.id)).toThrow(VaultError);
  });

  it('save-login upsert updates the same origin+username instead of duplicating', async () => {
    const v = make();
    await v.setup(PW);
    expect(v.upsertLogin('https://x.test', 'u', 'p1').updated).toBe(false);
    expect(v.upsertLogin('https://x.test', 'u', 'p2').updated).toBe(true);
    expect(v.list()).toHaveLength(1);
    expect(v.hasSameLogin('https://x.test', 'u', 'p2')).toBe(true);
    expect(v.hasSameLogin('https://x.test', 'u', 'p1')).toBe(false);
    expect(() => v.upsertLogin('http://x.test', 'u', 'p')).toThrow(VaultError); // http, non-local
    expect(v.upsertLogin('http://127.0.0.1:8080', 'u', 'p').updated).toBe(false);
  });

  it('every operation on a locked vault is refused', async () => {
    const v = make();
    await v.setup(PW);
    v.lock();
    expect(() => v.list()).toThrow(expect.objectContaining({ code: 'LOCKED' }));
    expect(() => v.create({ origin: 'https://a.test', password: 'p' })).toThrow(expect.objectContaining({ code: 'LOCKED' }));
    expect(() => v.reveal('x')).toThrow(expect.objectContaining({ code: 'LOCKED' }));
  });
});

describe('auto-lock', () => {
  it('locks after the idle time, re-arms on activity, and zeroes keys', async () => {
    const v = make();
    await v.setup(PW);
    const events: boolean[] = [];
    v.onLockChange((u) => events.push(u));
    expect(timers.pending).toBe(1);
    expect((timers.fns.at(-1) as { ms: number }).ms).toBe(300_000);
    v.touch();
    expect(timers.pending).toBe(1); // re-armed, not stacked
    timers.fire();
    expect(v.unlocked).toBe(false);
    expect(events).toEqual([false]);
    expect(v.status().entryCount).toBeNull();
  });
  it('"never" arms no timer; manual lock clears it', async () => {
    autoMs = 0;
    const v = make();
    await v.setup(PW);
    expect(timers.pending).toBe(0);
    autoMs = 60_000;
    v.touch();
    expect(timers.pending).toBe(1);
    v.lock();
    expect(timers.pending).toBe(0);
  });
  it('using the vault keeps it awake', async () => {
    const v = make();
    await v.setup(PW);
    const before = timers.fns.length;
    v.list();
    expect(timers.fns.length).toBeGreaterThan(before);
  });
});

describe('import / export', () => {
  it('encrypted export round-trips under its own passphrase and detects tampering / wrong passphrase', async () => {
    const v = make();
    await v.setup(PW);
    v.create({ origin: 'https://a.test', username: 'alice', password: 'pa', title: 'A', notes: 'n1' });
    v.create({ origin: 'https://b.test', username: 'bob', password: 'pb' });
    await expect(v.exportEncrypted('wrong master password', 'export passphrase long 1')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await expect(v.exportEncrypted(PW, 'short')).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    const file = await v.exportEncrypted(PW, 'export passphrase long 1');
    expect(file.toString()).not.toContain('alice');
    expect(JSON.parse(file.toString())).toMatchObject({ format: 'devbrowser-vault-export', v: 1, kdf: { id: 'scrypt', N: 1024 } });
    const rows = await v.readEncryptedExport(file, 'export passphrase long 1');
    expect(rows.map((r) => r.username).sort()).toEqual(['alice', 'bob']);
    await expect(v.readEncryptedExport(file, 'a different passphrase 22')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    const doc = JSON.parse(file.toString()) as { ct: string };
    const ct = Buffer.from(doc.ct, 'base64');
    ct[0] = (ct[0] as number) ^ 1;
    await expect(v.readEncryptedExport(Buffer.from(JSON.stringify({ ...doc, ct: ct.toString('base64') })), 'export passphrase long 1')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    await expect(v.readEncryptedExport(Buffer.from('not json'), 'x')).rejects.toMatchObject({ code: 'INVALID' });
    // import into a fresh vault; duplicates are skipped the second time
    const w = make({ repo: createRepositories(openMemoryDatabase()).vault });
    await w.setup(PW);
    expect(w.importRows(rows)).toEqual({ added: 2, duplicates: 0 });
    expect(w.importRows(rows)).toEqual({ added: 0, duplicates: 2 });
  });

  it('plain CSV export needs the master password and contains the data', async () => {
    const v = make();
    await v.setup(PW);
    v.create({ origin: 'https://a.test', username: 'al,ice', password: 'p"a', title: 'A' });
    await expect(v.exportCsv('nope nope nope nope')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    const csv = await v.exportCsv(PW);
    expect(csv.split('\r\n')[0]).toBe('name,url,username,password,note');
    expect(csv).toContain('"al,ice","p""a"');
  });
});

describe('entry key derivation', () => {
  it('derives distinct, stable keys per purpose', () => {
    const dek = randomKey();
    expect(deriveEntryKey(dek).equals(deriveEntryKey(dek))).toBe(true);
    expect(deriveEntryKey(dek).equals(dek)).toBe(false);
  });
});
