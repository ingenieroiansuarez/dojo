import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    let status = 500;
    let title = 'Internal Server Error';
    let detail: string | undefined;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null) {
        const b = body as Record<string, unknown>;
        title =
          typeof b.title === 'string'
            ? b.title
            : typeof b.error === 'string'
              ? b.error
              : exception.message;
        if (typeof b.detail === 'string') detail = b.detail;
      } else {
        title = String(body);
      }
    } else {
      // Log only the error class and request id; never payloads, tokens or PII.
      this.logger.error(
        `Unhandled ${exception instanceof Error ? exception.name : typeof exception} on ${req.method}`,
      );
    }
    res
      .status(status)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title,
        status,
        ...(detail ? { detail } : {}),
        instance: req.originalUrl.split('?')[0],
      });
  }
}
