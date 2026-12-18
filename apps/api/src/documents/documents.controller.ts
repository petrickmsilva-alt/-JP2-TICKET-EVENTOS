import {
  Body, Controller, Get, Headers, Header, HttpCode, HttpStatus, Param, Post, Query, Req,
  StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import {
  DOCUMENT_MAX_BYTES, documentRequirementSchema, documentReviewSchema, documentUploadMetadataSchema,
  type DocumentRequirementInput, type DocumentReviewInput, type DocumentUploadMetadataInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { DocumentsService } from './documents.service';

const uuid = new ZodPipe(z.string().uuid());
const limitSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
}).strict();
const uploadOptions = { storage: memoryStorage(), limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 3 } };

@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post('organizers/:organizerId/documents')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  uploadOrganizer(
    @Req() request: ContextRequest, @Param('organizerId', uuid) organizerId: string,
    @Body(new ZodPipe(documentUploadMetadataSchema)) input: DocumentUploadMetadataInput,
    @UploadedFile() file: Express.Multer.File | undefined, @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.documents.upload(requireContext(request), 'organizer', organizerId, input, file, requireIdempotencyKey(key));
  }

  @Post('events/:eventId/documents')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  uploadEvent(
    @Req() request: ContextRequest, @Param('eventId', uuid) eventId: string,
    @Body(new ZodPipe(documentUploadMetadataSchema)) input: DocumentUploadMetadataInput,
    @UploadedFile() file: Express.Multer.File | undefined, @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.documents.upload(requireContext(request), 'event', eventId, input, file, requireIdempotencyKey(key));
  }

  @Get('organizers/:organizerId/documents')
  listOrganizer(@Req() request: ContextRequest, @Param('organizerId', uuid) id: string,
    @Query(new ZodPipe(limitSchema)) query: { limit: number; cursor?: string | undefined }) {
    return this.documents.list(requireContext(request), 'organizer', id, query.limit, query.cursor);
  }

  @Get('events/:eventId/documents')
  listEvent(@Req() request: ContextRequest, @Param('eventId', uuid) id: string,
    @Query(new ZodPipe(limitSchema)) query: { limit: number; cursor?: string | undefined }) {
    return this.documents.list(requireContext(request), 'event', id, query.limit, query.cursor);
  }

  @Post('organizer-documents/:id/review')
  @HttpCode(HttpStatus.OK)
  reviewOrganizer(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(documentReviewSchema)) input: DocumentReviewInput, @Headers('idempotency-key') key: string | undefined) {
    return this.documents.review(requireContext(request), 'organizer', id, input, requireIdempotencyKey(key));
  }

  @Post('event-documents/:id/review')
  @HttpCode(HttpStatus.OK)
  reviewEvent(@Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(documentReviewSchema)) input: DocumentReviewInput, @Headers('idempotency-key') key: string | undefined) {
    return this.documents.review(requireContext(request), 'event', id, input, requireIdempotencyKey(key));
  }

  @Get('organizer-documents/:id/download')
  @Header('Cache-Control', 'private, no-store')
  async downloadOrganizer(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.download(request, 'organizer', id);
  }

  @Get('event-documents/:id/download')
  @Header('Cache-Control', 'private, no-store')
  async downloadEvent(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.download(request, 'event', id);
  }

  @Post('document-requirements')
  @HttpCode(HttpStatus.CREATED)
  createRequirement(@Req() request: ContextRequest,
    @Body(new ZodPipe(documentRequirementSchema)) input: DocumentRequirementInput,
    @Headers('idempotency-key') key: string | undefined) {
    return this.documents.createRequirement(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Get('document-requirements')
  listRequirements(@Req() request: ContextRequest) {
    return this.documents.listRequirements(requireContext(request));
  }

  private async download(request: ContextRequest, kind: 'organizer' | 'event', id: string): Promise<StreamableFile> {
    const { stream, row } = await this.documents.download(requireContext(request), kind, id);
    return new StreamableFile(stream, {
      type: row.mimeType, length: row.sizeBytes,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(row.originalFileName)}`,
    });
  }
}
