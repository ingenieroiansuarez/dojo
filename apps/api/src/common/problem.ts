import { HttpException, HttpStatus } from '@nestjs/common';

/** RFC 9457 problem details. Messages are safe for clients: no internals, no PII. */
export class ProblemException extends HttpException {
  constructor(status: HttpStatus, title: string, detail?: string) {
    super({ type: 'about:blank', title, status, ...(detail ? { detail } : {}) }, status);
  }
}
