import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StorageError, StorageService } from '../../src/storage/storage.service';

const A = '0a000000-0000-4000-8000-000000000001';
const B = '0b000000-0000-4000-8000-000000000001';
const secret = new TextEncoder().encode('k'.repeat(40));

describe('StorageService (tenant ACL + signed URLs)', () => {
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
    await storage.put(storage.sign({ tenantId: A, key, op: 'put' }, 60), A, Buffer.from('hola'));
    const data = await storage.get(storage.sign({ tenantId: A, key, op: 'get' }, 60), A);
    expect(data.toString()).toBe('hola');
  });

  it('refuses to sign keys of another tenant or client-made paths', () => {
    const keyB = storage.newKey(B, 'diary-media');
    expect(() => storage.sign({ tenantId: A, key: keyB, op: 'get' }, 60)).toThrow(StorageError);
    expect(() =>
      storage.sign({ tenantId: A, key: `tenants/${A}/x/../../${B}/y`, op: 'get' }, 60),
    ).toThrow(StorageError);
    expect(() => storage.newKey(A, '../etc')).toThrow(StorageError);
  });

  it('a token used from another tenant context or for another operation is forbidden', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ tenantId: A, key, op: 'get' }, 60);
    expect(await reason(() => storage.verify(t, { tenantId: B, op: 'get' }))).toBe('forbidden');
    expect(await reason(() => storage.verify(t, { tenantId: A, op: 'put' }))).toBe('forbidden');
  });

  it('tampered, foreign-secret and expired tokens are rejected', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ tenantId: A, key, op: 'get' }, 60);
    const [payload, mac] = t.split('.');
    const forged = Buffer.from(
      JSON.parse(Buffer.from(payload!, 'base64url').toString()) &&
        JSON.stringify({ tenantId: B, key, op: 'get', exp: clock + 60 }),
    ).toString('base64url');
    expect(await reason(() => storage.verify(`${forged}.${mac}`, { tenantId: B, op: 'get' }))).toBe(
      'invalid',
    );
    const other = new StorageService(
      tmpdir(),
      new TextEncoder().encode('o'.repeat(40)),
      () => clock,
    );
    expect(await reason(() => other.verify(t, { tenantId: A, op: 'get' }))).toBe('invalid');
    clock += 61;
    expect(await reason(() => storage.verify(t, { tenantId: A, op: 'get' }))).toBe('expired');
  });

  it('caps token lifetime at 15 minutes', async () => {
    const key = storage.newKey(A, 'docs');
    const t = storage.sign({ tenantId: A, key, op: 'get' }, 24 * 3600);
    clock += 15 * 60 + 1;
    expect(await reason(() => storage.verify(t, { tenantId: A, op: 'get' }))).toBe('expired');
  });

  it('never overwrites an existing object and enforces a size limit', async () => {
    const key = storage.newKey(A, 'docs');
    const put = storage.sign({ tenantId: A, key, op: 'put' }, 60);
    await storage.put(put, A, Buffer.from('1'));
    expect(await reason(storage.put(put, A, Buffer.from('2')))).toBe('other');
    const big = storage.sign({ tenantId: A, key: storage.newKey(A, 'docs'), op: 'put' }, 60);
    expect(await reason(storage.put(big, A, Buffer.alloc(10 * 1024 * 1024 + 1)))).toBe('too_large');
  });

  it('requires a strong signing secret', () => {
    expect(() => new StorageService(tmpdir(), new TextEncoder().encode('short'))).toThrow(
      /32 bytes/,
    );
  });
});
