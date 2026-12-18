import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { apiPort, configureApplication } from './application';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  configureApplication(app);
  const port = apiPort();
  await app.listen(port, '0.0.0.0');
  Logger.log(`JP2 API listening on 0.0.0.0:${port} with global prefix /api/v1`, 'Bootstrap');
}

void bootstrap().catch((error: unknown) => {
  Logger.error(error instanceof Error ? error.message : 'Bootstrap failed', undefined, 'Bootstrap');
  process.exitCode = 1;
});
