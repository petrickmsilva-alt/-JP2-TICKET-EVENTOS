import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

function key(): Buffer {
  const encoded = process.env.TICKET_CREDENTIAL_ENCRYPTION_KEY ?? process.env.DOCUMENT_ENCRYPTION_KEY;
  if (!encoded) throw new Error('TICKET_CREDENTIAL_ENCRYPTION_KEY or DOCUMENT_ENCRYPTION_KEY is required');
  let value: Buffer;
  try { value = Buffer.from(encoded, 'base64url'); } catch { throw new Error('Invalid ticket encryption key encoding'); }
  if (value.length !== 32) throw new Error('Ticket encryption key must decode to exactly 32 bytes');
  return value;
}

@Injectable()
export class CommerceCryptoService {
  readonly credentialHashBytes = 32;

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(), iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  decrypt(value: string): string {
    const [version, iv, tag, ciphertext, extra] = value.split('.');
    if (version !== 'v1' || extra !== undefined || !iv || !tag || !ciphertext) throw new Error('Invalid encrypted payload');
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  }

  hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('base64url');
  }

  constantTimeEqual(left: string, right: string): boolean {
    const a = createHash('sha256').update(left).digest();
    const b = createHash('sha256').update(right).digest();
    return timingSafeEqual(a, b);
  }

  newCredential(): string { return randomBytes(32).toString('base64url'); }
  newIdempotencyKey(prefix: string): string { return `${prefix}_${randomBytes(24).toString('base64url')}`; }
}
