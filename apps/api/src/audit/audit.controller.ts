import { Controller, Get, HttpStatus, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { ApiException } from '../common/api-exception';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { DatabaseService } from '../database/database.service';
import { AuthorizationService } from '../identity/authorization.service';

const querySchema = z.object({
  entityType: z.string().trim().min(2).max(80).optional(),
  entityId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

@Controller('audit')
export class AuditController {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService,
  ) {}

  @Get()
  async list(
    @Req() request: ContextRequest,
    @Query(new ZodPipe(querySchema)) query: z.infer<typeof querySchema>,
  ): Promise<Array<Record<string, unknown>>> {
    const context = requireContext(request);
    const { principal } = context;
    this.authorization.assert(principal, 'audit.read');
    const isMaster = principal.profileTypes.includes('MASTER_ADMIN');
    if (!isMaster && (!query.entityType || !query.entityId)) {
      throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, 'AUDIT_FILTER_REQUIRED', 'Operational audit readers must filter by entityType and entityId');
    }
    return this.database.withPrincipal(principal, async (tx) => {
      const entries = await tx.auditLog.findMany({
        where: {
          ...(query.entityType ? { entityType: query.entityType } : {}),
          ...(query.entityId ? { entityId: query.entityId } : {}),
        },
        orderBy: { createdAt: 'desc' }, take: query.limit,
      });
      return entries.map((entry) => ({
        id: entry.id, action: entry.action, entityType: entry.entityType, entityId: entry.entityId,
        organizerId: entry.organizerId, actorUserId: entry.actorUserId,
        correlationId: entry.correlationId, createdAt: entry.createdAt,
        ...(isMaster ? { before: entry.before, after: entry.after } : {}),
      }));
    });
  }
}
