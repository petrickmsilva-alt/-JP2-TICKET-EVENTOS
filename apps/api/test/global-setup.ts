import type { GlobalSetupContext } from 'vitest/node';
import { startTestDatabase } from '../../../packages/database/test/support';

declare module 'vitest' {
  interface ProvidedContext {
    databaseEnv: { adminUrl: string; runtimeUrl: string };
  }
}

export default async function setup({ provide }: GlobalSetupContext): Promise<() => Promise<void>> {
  const database = await startTestDatabase(true);
  provide('databaseEnv', { adminUrl: database.adminUrl, runtimeUrl: database.runtimeUrl });
  return database.stop;
}
