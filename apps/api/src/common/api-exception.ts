import { HttpException, type HttpStatus } from '@nestjs/common';

export interface ApiIssue {
  path: string;
  message: string;
}

export class ApiException extends HttpException {
  readonly code: string;
  readonly detail: string;
  readonly issues?: ApiIssue[];
  readonly headers?: Record<string, string>;

  constructor(
    status: HttpStatus,
    code: string,
    detail: string,
    options: { issues?: ApiIssue[]; headers?: Record<string, string>; cause?: unknown } = {},
  ) {
    super({ message: detail }, status, { cause: options.cause });
    this.code = code;
    this.detail = detail;
    if (options.issues) this.issues = options.issues;
    if (options.headers) this.headers = options.headers;
  }
}
