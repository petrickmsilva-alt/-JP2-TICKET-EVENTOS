import { Global, Module } from '@nestjs/common';
import { DocumentPolicyService } from './document-policy.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  controllers: [DocumentsController],
  providers: [DocumentPolicyService, DocumentsService, StorageService],
  exports: [DocumentPolicyService],
})
export class DocumentsModule {}
