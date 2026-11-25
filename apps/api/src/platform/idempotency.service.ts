import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ProblemException } from '../common/problem';

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

const KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** Canonical JSON (sorted keys) so semantically equal bodies share one fingerprint. */
export function fingerprint(value: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
          )
        : v;
  return createHash('sha256')
    .update(JSON.stringify(canon(value) ?? null))
    .digest('hex');
}

/**
 * Idempotency-Key handling (architecture.md): unique (actor, scope, key), request fingerprint,
 * response stored in the same transaction as the effect. A transaction-scoped advisory lock
 * serialises concurrent retries of the same key. Failed handlers store nothing, so a client
 * may retry after fixing the request.
 */
@Injectable()
export class IdempotencyService {
  async run<T>(
    client: PoolClient,
    scope: {
      actorAccountId: string;
      tenantId: string;
      operation: string;
      key: string | undefined;
      request: unknown;
    },
    handler: () => Promise<{ status: number; body: T }>,
  ): Promise<IdempotentResult<T>> {
    if (!scope.key || !KEY.test(scope.key)) {
      throw new ProblemException(
        HttpStatus.BAD_REQUEST,
        'Idempotency-Key required',
        '8-128 chars [A-Za-z0-9_-]',
      );
    }
    const fp = fingerprint(scope.request);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${scope.actorAccountId}:${scope.tenantId}:${scope.operation}:${scope.key}`,
    ]);
    const existing = await client.query<{
      request_fingerprint: string;
      response_status: number;
      response_body: T;
    }>(
      `SELECT request_fingerprint, response_status, response_body FROM idempotency_key
        WHERE actor_account_id = $1 AND tenant_id = $2 AND scope = $3 AND key = $4`,
      [scope.actorAccountId, scope.tenantId, scope.operation, scope.key],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.request_fingerprint !== fp) {
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Idempotency key reused with a different request',
        );
      }
      return { status: row.response_status, body: row.response_body, replayed: true };
    }
    const result = await handler();
    if (result.status >= 400) throw new HttpException(result.body as object, result.status);
    await client.query(
      `INSERT INTO idempotency_key (actor_account_id, tenant_id, scope, key, request_fingerprint, response_status, response_body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        scope.actorAccountId,
        scope.tenantId,
        scope.operation,
        scope.key,
        fp,
        result.status,
        JSON.stringify(result.body),
      ],
    );
    return { ...result, replayed: false };
  }
}
