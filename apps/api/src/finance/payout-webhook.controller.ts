import { Controller, HttpCode, HttpStatus, Post, Req, Headers } from '@nestjs/common';
import { Public } from '../identity/public.decorator';
import type { ContextRequest } from '../common/request-context';
import { PayoutWebhookService } from './payout-webhook.service';

@Controller('webhooks/payouts')
export class PayoutWebhookController {
  constructor(private readonly webhooks: PayoutWebhookService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.OK)
  handle(@Req() request: ContextRequest, @Headers() headers: Record<string, string | string[] | undefined>) {
    return this.webhooks.handle(request.rawBody, headers);
  }
}
