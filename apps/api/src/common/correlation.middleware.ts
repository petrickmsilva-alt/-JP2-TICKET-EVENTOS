import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import type { ContextRequest } from './request-context';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(request: ContextRequest, response: Response, next: NextFunction): void {
    const incoming = request.get('x-correlation-id');
    request.correlationId = incoming && uuid.test(incoming) ? incoming : randomUUID();
    response.setHeader('x-correlation-id', request.correlationId);
    next();
  }
}
