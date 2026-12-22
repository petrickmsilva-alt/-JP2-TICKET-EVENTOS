import type { PrismaClient } from '@jp2/database';

/**
 * Test-only helper: clears the HMAC-keyed rate-limit buckets so each test file
 * starts (and, where needed, each test run) with a clean slate. Production
 * limits are unchanged — this only manages test-side fixture state.
 */
export async function resetRateLimitBuckets(admin: PrismaClient): Promise<void> {
  await admin.rateLimitBucket.deleteMany();
}
