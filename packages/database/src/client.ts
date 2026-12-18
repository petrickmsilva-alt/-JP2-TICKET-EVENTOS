import { PrismaClient } from './generated/prisma/client';
import { createPrismaPg } from './prisma-pg';

export function createDatabaseClient(connectionString: string): PrismaClient {
  if (!connectionString) throw new Error('Database connection string is required');
  const adapter = createPrismaPg({ connectionString, max: 10 });
  return new PrismaClient({ adapter });
}
