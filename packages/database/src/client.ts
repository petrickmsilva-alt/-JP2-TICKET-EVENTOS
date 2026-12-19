import { PrismaClient } from './generated/prisma/client';
import { withDatabaseSsl } from './connection';
import { createPrismaPg } from './prisma-pg';

export function createDatabaseClient(connectionString: string): PrismaClient {
  if (!connectionString) throw new Error('Database connection string is required');
  const adapter = createPrismaPg({ connectionString: withDatabaseSsl(connectionString), max: 10 });
  return new PrismaClient({ adapter });
}
