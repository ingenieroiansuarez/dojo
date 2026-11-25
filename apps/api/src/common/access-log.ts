import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from '../auth/decorators';
import type { WithRequestId } from './request-id';

export type LogSink = (line: string) => void;

/** Stable pseudonym so logs can group by tenant without exposing its id. */
export function pseudonym(value: string): string {
  return createHash('sha256').update(`mas-log:${value}`).digest('hex').slice(0, 12);
}

/**
 * One JSON line per request. Deliberately excludes query strings, headers, bodies, tokens,
 * account ids and names (threat model: no PII, tokens or private prompts in logs).
 */
export function accessLogMiddleware(sink: LogSink) {
  return (
    req: Request & WithRequestId & AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const route = (req.route as { path?: string } | undefined)?.path;
      sink(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: res.statusCode >= 500 ? 'error' : 'info',
          msg: 'http_request',
          request_id: req.requestId,
          method: req.method,
          route: route ? `${req.baseUrl}${route}` : 'unmatched',
          status: res.statusCode,
          duration_ms: Number((process.hrtime.bigint() - start) / 1_000_000n),
          tenant: req.mas?.tenant ? pseudonym(req.mas.tenant.tenantId) : undefined,
        }),
      );
    });
    next();
  };
}
