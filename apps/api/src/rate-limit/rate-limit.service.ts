import { createHmac } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';

interface BucketRow {
  counter: number;
  window_started_at: Date;
}

@Injectable()
export class RateLimitService {
  constructor(private readonly database: DatabaseService) {}

  async consume(bucket: string, limit: number, windowSeconds: number): Promise<void> {
    const encryptionKey = process.env.AUTH_ENCRYPTION_KEY;
    if (!encryptionKey) throw new Error('AUTH_ENCRYPTION_KEY is required');
    const key = createHmac('sha256', encryptionKey).update(bucket, 'utf8').digest('base64url');
    const rows = await this.database.withAnonymous((tx) => tx.$queryRaw<BucketRow[]>`
      INSERT INTO "auth_rate_limit_buckets" ("bucket_key", "counter", "window_started_at", "updated_at")
      VALUES (${key}, 1, now(), now())
      ON CONFLICT ("bucket_key") DO UPDATE SET
        "counter" = CASE
          WHEN "auth_rate_limit_buckets"."window_started_at" <= now() - (${windowSeconds} * interval '1 second') THEN 1
          ELSE "auth_rate_limit_buckets"."counter" + 1
        END,
        "window_started_at" = CASE
          WHEN "auth_rate_limit_buckets"."window_started_at" <= now() - (${windowSeconds} * interval '1 second') THEN now()
          ELSE "auth_rate_limit_buckets"."window_started_at"
        END,
        "updated_at" = now()
      RETURNING "counter", "window_started_at"
    `);
    const row = rows[0];
    if (!row) throw new Error('Rate limit bucket did not return a row');
    if (row.counter > limit) {
      const elapsed = Math.max(0, Date.now() - row.window_started_at.getTime());
      const retryAfter = Math.max(1, Math.ceil((windowSeconds * 1000 - elapsed) / 1000));
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many attempts; try again later', {
        headers: { 'retry-after': String(retryAfter) },
      });
    }
  }
}
