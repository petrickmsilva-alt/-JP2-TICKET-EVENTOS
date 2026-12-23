import { Logger, type CorsOptions, type INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { json, urlencoded, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { CorrelationIdMiddleware } from './common/correlation.middleware';
import type { ContextRequest } from './common/request-context';

export function configureApplication(app: INestApplication): void {
  app.setGlobalPrefix('api/v1');
  const correlationId = new CorrelationIdMiddleware();
  app.use((request: Request, response: Response, next: NextFunction) => {
    correlationId.use(request as ContextRequest, response, next);
  });
  app.use(helmet());
  app.use(json({
    limit: '32kb',
    verify: (request, _response, buffer) => {
      const path = (request.url ?? '').split('?')[0] ?? '';
      if (request.method === 'POST' && /^\/api\/v1\/webhooks\/(mercado-pago|payouts)\/?$|^\/api\/v1\/crm\/providers\/webhooks\/email\/?$/u.test(path)) {
        (request as typeof request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      }
    },
  }));
  app.use(urlencoded({ extended: false, limit: '32kb' }));
  app.use(cookieParser());
  const allowedOrigins = (process.env.APP_ORIGINS ?? process.env.WEB_ORIGIN ?? 'http://localhost:3000')
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  const cors: CorsOptions = {
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
    allowedHeaders: ['content-type', 'x-csrf-token', 'x-correlation-id', 'idempotency-key'],
    exposedHeaders: ['x-correlation-id', 'retry-after'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  };
  app.enableCors(cors);
  if (process.env.TRUST_PROXY === 'true') app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.enableShutdownHooks();
}

export function apiPort(): number {
  const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('API_PORT/PORT is invalid');
  Logger.log(`API port configured as ${port}`, 'Config');
  return port;
}
