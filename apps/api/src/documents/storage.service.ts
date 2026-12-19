import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { DOCUMENT_MAX_BYTES, DOCUMENT_MIME_TYPES } from '@jp2/contracts';
import { unprocessable } from '../common/domain';

const extensions: Record<string, string> = {
  'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg',
};

@Injectable()
export class StorageService {
  private readonly root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? '.data/documents');

  assertFile(file: Express.Multer.File): void {
    if (!(DOCUMENT_MIME_TYPES as readonly string[]).includes(file.mimetype) || !extensions[file.mimetype]) {
      unprocessable('DOCUMENT_MIME_TYPE_DENIED', 'Only PDF, PNG and JPEG documents are accepted');
    }
    if (file.size <= 0 || file.size > DOCUMENT_MAX_BYTES || file.buffer.length !== file.size) {
      unprocessable('DOCUMENT_SIZE_INVALID', `Document must contain between 1 and ${DOCUMENT_MAX_BYTES} bytes`);
    }
    const bytes = file.buffer;
    const signatureMatches = file.mimetype === 'application/pdf'
      ? bytes.subarray(0, 5).toString('ascii') === '%PDF-'
      : file.mimetype === 'image/png'
        ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!signatureMatches) unprocessable('DOCUMENT_SIGNATURE_MISMATCH', 'File content does not match its declared MIME type');
  }

  async save(file: Express.Multer.File): Promise<string> {
    this.assertFile(file);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const key = `${randomUUID()}.${extensions[file.mimetype]}`;
    await writeFile(path.join(this.root, key), file.buffer, { flag: 'wx', mode: 0o600 });
    return key;
  }

  async open(key: string): Promise<ReadStream> {
    const filePath = this.path(key);
    try {
      const details = await stat(filePath);
      if (!details.isFile()) notFoundFile();
    } catch {
      notFoundFile();
    }
    return createReadStream(filePath);
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  private path(key: string): string {
    if (!/^[0-9a-f-]{36}\.(pdf|png|jpg)$/u.test(key)) throw new Error('Invalid storage key');
    const filePath = path.resolve(this.root, key);
    if (path.dirname(filePath) !== this.root) throw new Error('Storage key escapes the private directory');
    return filePath;
  }
}

function notFoundFile(): never {
  throw new Error('Stored document object is unavailable');
}
