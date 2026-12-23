import { Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { Public } from '../identity/public.decorator';
import type { ContextRequest } from '../common/request-context';
import { KycService } from './kyc.service';

@Controller('kyc/webhooks')
export class KycWebhookController {
  constructor(private readonly kyc: KycService) {}

  @Public()
  @Post(':providerCode')
  @HttpCode(HttpStatus.OK)
  handle(@Req() request: ContextRequest, @Headers() headers: Record<string, string | string[] | undefined>) {
    return this.kyc.handleWebhook(request.rawBody, headers);
  }
}
