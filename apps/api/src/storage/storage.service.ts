import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Owner-isolated object storage (threat model: "rutas ajenas rechazadas", signed URLs).
 * An owner is a tenant (tenants/<uuid>) or, for what belongs to a person and not to an academy
 * such as their training diary, a martial identity (subjects/<uuid>). Keys are always minted
 * server-side as <owner>/<purpose>/<uuid>; clients never send paths. Access is granted only
 * through short-lived HMAC tokens bound to owner, key and operation. The local filesystem adapter
 * stands in for S3/MinIO behind the same interface.
 */
export type StorageOperation = 'get' | 'put';
const PURPOSE = /^[a-z][a-z0-9-]{1,30}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OWNER_KINDS = ['tenants', 'subjects'] as const;
const MAX_TTL_SECONDS = 15 * 60;
/** Upper bound of any object; callers pass a smaller limit per kind of content. */
export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;

/** `tenants/<uuid>` or `subjects/<uuid>`. */
export type StorageOwner = `${(typeof OWNER_KINDS)[number]}/${string}`;
export const tenantOwner = (tenantId: string): StorageOwner => `tenants/${tenantId}`;
export const subjectOwner = (identityId: string): StorageOwner => `subjects/${identityId}`;

export interface StorageGrant {
  owner: StorageOwner;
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

  newKey(owner: StorageOwner, purpose: string): string {
    if (!validOwner(owner) || !PURPOSE.test(purpose)) throw new StorageError('invalid');
    return `${owner}/${purpose}/${randomUUID()}`;
  }

  /** Issues a token for one operation on one key of the given owner. */
  sign(grant: Omit<StorageGrant, 'exp'>, ttlSeconds: number): string {
    if (!this.keyBelongsTo(grant.key, grant.owner)) throw new StorageError('forbidden');
    const ttl = Math.min(Math.max(1, Math.floor(ttlSeconds)), MAX_TTL_SECONDS);
    const payload = Buffer.from(JSON.stringify({ ...grant, exp: this.now() + ttl })).toString(
      'base64url',
    );
    return `${payload}.${this.mac(payload)}`;
  }

  verify(token: string, expected: { owner: StorageOwner; op: StorageOperation }): StorageGrant {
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
    if (grant.op !== expected.op || grant.owner !== expected.owner)
      throw new StorageError('forbidden');
    if (!this.keyBelongsTo(grant.key, grant.owner)) throw new StorageError('forbidden');
    return grant;
  }

  async put(
    token: string,
    owner: StorageOwner,
    bytes: Buffer,
    maxBytes = MAX_OBJECT_BYTES,
  ): Promise<string> {
    if (bytes.byteLength > Math.min(maxBytes, MAX_OBJECT_BYTES))
      throw new StorageError('too_large');
    const { key } = this.verify(token, { owner, op: 'put' });
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: 'wx' });
    return key;
  }

  async get(token: string, owner: StorageOwner): Promise<Buffer> {
    const { key } = this.verify(token, { owner, op: 'get' });
    return readFile(this.pathFor(key));
  }

  /**
   * Removes an object after the row that referenced it is gone. Server-side only (no token): the
   * caller names the owner it just checked, and a key of another owner is refused. Missing is ok.
   */
  async remove(key: string, owner: StorageOwner): Promise<void> {
    if (!this.keyBelongsTo(key, owner)) throw new StorageError('forbidden');
    await rm(this.pathFor(key), { force: true });
  }

  private keyBelongsTo(key: string, owner: StorageOwner): boolean {
    const parts = key.split('/');
    return (
      validOwner(owner) &&
      parts.length === 4 &&
      `${parts[0]}/${parts[1]}` === owner &&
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

function validOwner(owner: string): owner is StorageOwner {
  const [kind, id, extra] = owner.split('/');
  return (
    extra === undefined &&
    (OWNER_KINDS as readonly string[]).includes(kind ?? '') &&
    UUID.test(id ?? '')
  );
}
