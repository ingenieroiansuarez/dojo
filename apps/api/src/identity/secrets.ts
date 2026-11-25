import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ProblemException } from '../common/problem';

/** 32 random bytes, base64url. Only the sha256 is stored; the secret is shown once. */
export function newSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString('base64url');
  return { secret, hash: hashSecret(secret) };
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

const SECRET = /^[A-Za-z0-9_-]{43}$/;

/**
 * Puts the hash of a presented secret in the transaction context, where RLS policies match it.
 * Malformed input answers exactly like an unknown secret (no format oracle).
 */
export async function presentSecret(
  client: PoolClient,
  secret: unknown,
  notFound: string,
): Promise<string> {
  if (typeof secret !== 'string' || !SECRET.test(secret)) {
    throw new ProblemException(HttpStatus.NOT_FOUND, notFound);
  }
  const hash = hashSecret(secret);
  await client.query("SELECT set_config('app.secret_hash', $1, true)", [hash]);
  return hash;
}

export function objectBody(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  const b = (
    typeof body === 'object' && body !== null && !Array.isArray(body) ? body : null
  ) as Record<string, unknown> | null;
  if (!b || Object.keys(b).some((k) => !allowed.includes(k))) {
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `allowed: ${allowed.join(', ')}`,
    );
  }
  return b;
}

export function intInRange(
  v: unknown,
  min: number,
  max: number,
  fallback: number,
  field: string,
): number {
  if (v === undefined) return fallback;
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) {
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `${field}: integer ${min}-${max}`,
    );
  }
  return v as number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function optionalUuid(v: unknown, field: string): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !UUID.test(v)) {
    throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', `${field}: uuid`);
  }
  return v;
}
