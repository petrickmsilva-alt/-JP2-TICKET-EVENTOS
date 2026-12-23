import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiException } from './common/api-exception';
import { DatabaseService } from './database/database.service';
import { Public } from './identity/public.decorator';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Public()
  @Get()
  async health() {
    try {
      await this.database.checkHealth();
    } catch (error) {
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'DATABASE_UNAVAILABLE', 'Database health check failed', { cause: error });
    }
    return {
      status: 'ok',
      database: 'up',
      // ENABLE_REAL_APPROVALS=true locks the workflow; it never enables real approvals.
      mode: 'homologacao-only',
      homologacaoMode: process.env.HOMOLOGACAO_MODE === 'true',
      version: '0.2.0',
    };
  }

  @Public()
  @Get('live')
  live() {
    return { status: 'ok' };
  }
}
