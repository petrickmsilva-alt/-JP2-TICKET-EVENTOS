import { config } from 'dotenv';
import { defineConfig, env } from 'prisma/config';
import { createPrismaPg } from './src/prisma-pg';
import { withDatabaseSsl } from './src/connection';

config({ path: '../../.env', quiet: true });
const connectionString = env('DATABASE_URL');

export default defineConfig({
  engine: 'js',
  adapter: async () => createPrismaPg({ connectionString: withDatabaseSsl(connectionString) }),
  experimental: { adapter: true },
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx src/seed.ts',
  },
});
