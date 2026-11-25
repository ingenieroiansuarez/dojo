import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Tenant-isolated object storage (threat model: "rutas ajenas rechazadas", signed URLs).
 * Keys are always minted server-side as tenants/<tenant>/<purpose>/<uuid>; clients never send
 * paths. Access is granted only through short-lived HMAC tokens bound to tenant, key and
 * operation. The local filesystem adapter stands in for S3/MinIO behind the same interface.
 */
export type StorageOperation = 'get' | 'put';
const PURPOSE = /^[a-z][a-z0-9-]{1,30}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TTL_SECONDS = 15 * 60;
const MAX_BYTES = 10 * 1024 * 1024;

export interface StorageGrant {
  tenantId: string;
  key: string;
  op: StorageOperation;
  exp: number;
}

export class StorageError extends Error {
  constructor(readonly reason: 'invalid' | 'expired' | 'forbidden' | 'too_large') {
    super(`storage ${reason}`);
  }
}

export class StorageService {
  private readonly root: string;

  constructor(
    root: string,
    private readonly secret: Uint8Array,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    if (secret.byteLength < 32) throw new Error('Storage signing secret must be at least 32 bytes');
    this.root = resolve(root);
  }

  newKey(tenantId: string, purpose: string): string {
    if (!UUID.test(tenantId) || !PURPOSE.test(purpose)) throw new StorageError('invalid');
    return `tenants/${tenantId}/${purpose}/${randomUUID()}`;
  }

  /** Issues a token for one operation on one key of the caller's own tenant. */
  sign(grant: Omit<StorageGrant, 'exp'>, ttlSeconds: number): string {
    if (!this.keyBelongsTo(grant.key, grant.tenantId)) throw new StorageError('forbidden');
    const ttl = Math.min(Math.max(1, Math.floor(ttlSeconds)), MAX_TTL_SECONDS);
    const payload = Buffer.from(JSON.stringify({ ...grant, exp: this.now() + ttl })).toString(
      'base64url',
    );
    return `${payload}.${this.mac(payload)}`;
  }

  verify(token: string, expected: { tenantId: string; op: StorageOperation }): StorageGrant {
    const [payload, mac, extra] = token.split('.');
    if (!payload || !mac || extra !== undefined) throw new StorageError('invalid');
    const a = Buffer.from(mac);
    const b = Buffer.from(this.mac(payload));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new StorageError('invalid');
    let grant: StorageGrant;
    try {
      grant = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as StorageGrant;
    } catch {
      throw new StorageError('invalid');
    }
    if (grant.exp <= this.now()) throw new StorageError('expired');
    if (grant.op !== expected.op || grant.tenantId !== expected.tenantId)
      throw new StorageError('forbidden');
    if (!this.keyBelongsTo(grant.key, grant.tenantId)) throw new StorageError('forbidden');
    return grant;
  }

  async put(token: string, tenantId: string, bytes: Buffer): Promise<string> {
    if (bytes.byteLength > MAX_BYTES) throw new StorageError('too_large');
    const { key } = this.verify(token, { tenantId, op: 'put' });
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: 'wx' });
    return key;
  }

  async get(token: string, tenantId: string): Promise<Buffer> {
    const { key } = this.verify(token, { tenantId, op: 'get' });
    return readFile(this.pathFor(key));
  }

  private keyBelongsTo(key: string, tenantId: string): boolean {
    const parts = key.split('/');
    return (
      parts.length === 4 &&
      parts[0] === 'tenants' &&
      parts[1] === tenantId &&
      UUID.test(tenantId) &&
      PURPOSE.test(parts[2] ?? '') &&
      UUID.test(parts[3] ?? '')
    );
  }

  private pathFor(key: string): string {
    const path = resolve(join(this.root, key));
    if (!path.startsWith(this.root + sep)) throw new StorageError('forbidden');
    return path;
  }

  private mac(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }
}
