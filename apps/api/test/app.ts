import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApplication } from '../dist/application';
import { AppModule } from '../dist/app.module';

export async function createTestApplication(runtimeUrl: string): Promise<{ app: INestApplication; baseUrl: string }> {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = runtimeUrl;
  process.env.RUNTIME_DATABASE_URL = runtimeUrl;
  process.env.AUTH_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
  process.env.WEB_ORIGIN = 'http://localhost:3000';
  process.env.ENABLE_REAL_APPROVALS = 'false';
  process.env.SEED_DEV_USERS = 'true';
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  configureApplication(app);
  await app.init();
  await app.listen(0, '127.0.0.1');
  const address = await app.getUrl();
  return { app, baseUrl: `${address.replace(/\/$/u, '')}/api/v1` };
}
