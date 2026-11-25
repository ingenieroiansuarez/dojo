import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  StorageError,
  StorageService,
  subjectOwner,
  tenantOwner,
} from '../../src/storage/storage.service';

const A = tenantOwner('0a000000-0000-4000-8000-000000000001');
const B = tenantOwner('0b000000-0000-4000-8000-000000000001');
const secret = new TextEncoder().encode('k'.repeat(40));

describe('StorageService (owner ACL + signed URLs)', () => {
  let clock = 1_000_000;
  const storage = new StorageService(mkdtempSync(join(tmpdir(), 'mas-st-')), secret, () => clock);
  const reason = async (p: Promise<unknown> | (() => unknown)) => {
    try {
      await (typeof p === 'function' ? p() : p);
    } catch (e) {
      return e instanceof StorageError ? e.reason : 'other';
    }
    return 'ok';
  };

  it('round-trips an object inside its own tenant', async () => {
    const key = storage.newKey(A, 'diary-media');
    await storage.put(storage.sign({ owner: A, key, op: 'put' }, 60), A, Buffer.from('hola'));
    const data = await storage.get(storage.sign({ owner: A, key, op: 'get' }, 60), A);
    expect(data.toString()).toBe('hola');
  });

  it('refuses to sign keys of another tenant or client-made paths', () => {
    const keyB = storage.newKey(B, 'diary-media');
    expect(() => storage.sign({ owner: A, key: keyB, op: 'get' }, 60)).toThrow(StorageError);
    expect(() => storage.sign({ owner: A, key: `${A}/x/../../${B}/y`, op: 'get' }, 60)).toThrow(
      StorageError,
    );
    expect(() => storage.newKey(A, '../etc')).toThrow(StorageError);
  });

  it('a token used from another tenant context or for another operation is forbidden', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ owner: A, key, op: 'get' }, 60);
    expect(await reason(() => storage.verify(t, { owner: B, op: 'get' }))).toBe('forbidden');
    expect(await reason(() => storage.verify(t, { owner: A, op: 'put' }))).toBe('forbidden');
  });

  it('tampered, foreign-secret and expired tokens are rejected', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ owner: A, key, op: 'get' }, 60);
    const [payload, mac] = t.split('.');
    const forged = Buffer.from(
      JSON.parse(Buffer.from(payload!, 'base64url').toString()) &&
        JSON.stringify({ owner: B, key, op: 'get', exp: clock + 60 }),
    ).toString('base64url');
    expect(await reason(() => storage.verify(`${forged}.${mac}`, { owner: B, op: 'get' }))).toBe(
      'invalid',
    );
    const other = new StorageService(
      tmpdir(),
      new TextEncoder().encode('o'.repeat(40)),
      () => clock,
    );
    expect(await reason(() => other.verify(t, { owner: A, op: 'get' }))).toBe('invalid');
    clock += 61;
    expect(await reason(() => storage.verify(t, { owner: A, op: 'get' }))).toBe('expired');
  });

  it('caps token lifetime at 15 minutes', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ owner: A, key, op: 'get' }, 24 * 3600);
    clock += 15 * 60 + 1;
    expect(await reason(() => storage.verify(t, { owner: A, op: 'get' }))).toBe('expired');
  });

  it('never overwrites an existing object and enforces a size limit', async () => {
    const key = storage.newKey(A, 'docs');
    const put = storage.sign({ owner: A, key, op: 'put' }, 60);
    await storage.put(put, A, Buffer.from('1'));
    expect(await reason(storage.put(put, A, Buffer.from('2')))).toBe('other');
    const big = storage.sign({ owner: A, key: storage.newKey(A, 'docs'), op: 'put' }, 60);
    expect(await reason(storage.put(big, A, Buffer.alloc(1025), 1024))).toBe('too_large');
    expect(await reason(storage.put(big, A, Buffer.alloc(25 * 1024 * 1024 + 1)))).toBe('too_large');
  });

  it('requires a strong signing secret', () => {
    expect(() => new StorageService(tmpdir(), new TextEncoder().encode('short'))).toThrow(
      /32 bytes/,
    );
  });

  it('a person owns their own space: tenants and other people cannot use its keys', async () => {
    const S = subjectOwner('2a000000-0000-4000-8000-0000000000c1');
    const T = subjectOwner('2a000000-0000-4000-8000-0000000000c2');
    const key = storage.newKey(S, 'journal-media');
    expect(key.startsWith(`${S}/journal-media/`)).toBe(true);
    await storage.put(storage.sign({ owner: S, key, op: 'put' }, 60), S, Buffer.from('foto'));
    expect((await storage.get(storage.sign({ owner: S, key, op: 'get' }, 60), S)).toString()).toBe(
      'foto',
    );
    expect(() => storage.sign({ owner: T, key, op: 'get' }, 60)).toThrow(StorageError);
    expect(() => storage.sign({ owner: A, key, op: 'get' }, 60)).toThrow(StorageError);
    const t = storage.sign({ owner: S, key, op: 'get' }, 60);
    expect(await reason(() => storage.verify(t, { owner: T, op: 'get' }))).toBe('forbidden');
    expect(() => storage.newKey('subjects/not-a-uuid' as never, 'x1')).toThrow(StorageError);
    expect(() =>
      storage.newKey('people/0a000000-0000-4000-8000-000000000001' as never, 'x1'),
    ).toThrow(StorageError);
    expect(await reason(storage.remove(key, T))).toBe('forbidden');
    await storage.remove(key, S);
    await storage.remove(key, S);
    expect(await reason(storage.get(storage.sign({ owner: S, key, op: 'get' }, 60), S))).toBe(
      'other',
    );
  });
});
