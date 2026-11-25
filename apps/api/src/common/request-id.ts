import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const VALID = /^[A-Za-z0-9-]{8,64}$/;

export interface WithRequestId {
  requestId?: string;
}

/** Correlation id (architecture.md): honour a well-formed X-Request-Id, otherwise mint one. */
export function requestIdMiddleware(
  req: Request & WithRequestId,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.headers['x-request-id'];
  req.requestId = typeof incoming === 'string' && VALID.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}
