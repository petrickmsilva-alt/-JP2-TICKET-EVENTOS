import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  createContractSchema, createOrganizerSchema, organizerDecisionSchema, organizerVersionSchema,
  type CreateContractInput, type CreateOrganizerInput, type OrganizerDecisionInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { requireIdempotencyKey } from '../idempotency/idempotency.service';
import { OrganizersService } from './organizers.service';

const uuid = new ZodPipe(z.string().uuid());
const listSchema = z.object({
  organizerId: z.string().uuid().optional(),
  status: z.enum(['DRAFT', 'PENDING_VALIDATION', 'APPROVED', 'REJECTED', 'SUSPENDED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

@Controller('organizers')
export class OrganizersController {
  constructor(private readonly organizers: OrganizersService) {}

  @Get()
  list(@Req() request: ContextRequest, @Query(new ZodPipe(listSchema)) query: z.infer<typeof listSchema>) {
    return this.organizers.list(requireContext(request), query);
  }

  @Get(':id')
  get(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.organizers.get(requireContext(request), id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Req() request: ContextRequest,
    @Body(new ZodPipe(createOrganizerSchema)) input: CreateOrganizerInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.organizers.create(requireContext(request), input, requireIdempotencyKey(key));
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  submit(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(organizerVersionSchema)) input: { version: number },
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.organizers.submit(requireContext(request), id, input.version, requireIdempotencyKey(key));
  }

  @Post(':id/validate')
  @HttpCode(HttpStatus.OK)
  validate(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(organizerDecisionSchema)) input: OrganizerDecisionInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.organizers.validate(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  approve(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(organizerDecisionSchema)) input: OrganizerDecisionInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.organizers.approve(requireContext(request), id, input, requireIdempotencyKey(key));
  }

  @Post(':id/contracts')
  @HttpCode(HttpStatus.CREATED)
  createContract(
    @Req() request: ContextRequest, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createContractSchema)) input: CreateContractInput,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.organizers.createContract(requireContext(request), organizerId(id), input, requireIdempotencyKey(key));
  }

  @Get(':id/contracts')
  listContracts(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.organizers.listContracts(requireContext(request), id);
  }
}

function organizerId(id: string): string {
  return id;
}
