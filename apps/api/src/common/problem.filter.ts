import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { MulterError } from 'multer';
import type { ApiProblem } from '@jp2/contracts';
import { ApiException } from './api-exception';
import type { ContextRequest } from './request-context';

const titles: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  409: 'Conflict', 413: 'Payload Too Large', 422: 'Unprocessable Entity', 429: 'Too Many Requests',
  500: 'Internal Server Error', 503: 'Service Unavailable',
};

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<ContextRequest>();
    const response = context.getResponse<Response>();
    const multerError = exception instanceof MulterError ? exception : null;
    const status = multerError
      ? multerError.code === 'LIMIT_FILE_SIZE' ? HttpStatus.PAYLOAD_TOO_LARGE : HttpStatus.BAD_REQUEST
      : exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const correlationId = request.correlationId ?? 'unavailable';
    let code = status === 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`;
    let detail = status === 500 ? 'An unexpected error occurred' : 'Request failed';
    let issues: ApiProblem['issues'];

    if (multerError) {
      code = multerError.code === 'LIMIT_FILE_SIZE' ? 'DOCUMENT_TOO_LARGE' : 'MULTIPART_INVALID';
      detail = multerError.code === 'LIMIT_FILE_SIZE' ? 'Document exceeds the 5 MiB limit' : 'Invalid multipart upload';
    } else if (exception instanceof ApiException) {
      code = exception.code;
      detail = exception.detail;
      issues = exception.issues;
      if (exception.headers) {
        for (const [name, value] of Object.entries(exception.headers)) response.setHeader(name, value);
      }
    } else if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'message' in body) {
        const message = (body as { message: unknown }).message;
        detail = Array.isArray(message) ? message.join('; ') : String(message);
      }
      code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : code;
      if (status === HttpStatus.PAYLOAD_TOO_LARGE && request.headers['content-type']?.includes('multipart/form-data')) {
        code = 'DOCUMENT_TOO_LARGE';
        detail = 'Document exceeds the 5 MiB limit';
      }
    }

    this.logger.error(JSON.stringify({
      event: 'http.error', correlationId, method: request.method, path: request.path,
      status, code, errorName: exception instanceof Error ? exception.name : 'UnknownError',
    }));

    const problem: ApiProblem = {
      type: `urn:jp2:problem:${code.toLowerCase()}`,
      title: titles[status] ?? 'Error', status, detail, code, correlationId,
    };
    if (issues) problem.issues = issues;
    response.status(status).type('application/problem+json').send(problem);
  }
}
