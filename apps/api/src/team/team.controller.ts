import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  createTeamInviteSchema, listTeamInvitesQuerySchema, teamAcceptSchema,
  type CreateTeamInviteInput, type ListTeamInvitesQuery, type TeamAcceptInput,
} from '@jp2/contracts';
import { ZodPipe } from '../common/zod.pipe';
import { requireContext, type ContextRequest } from '../common/request-context';
import { Public } from '../identity/public.decorator';
import { TeamService } from './team.service';

const uuid = new ZodPipe(z.string().uuid());
const suspendSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
const profileSchema = z.object({ profile: z.enum(['OPERACIONAL', 'FINANCEIRO', 'EVENTOS', 'ORGANIZADORES', 'MARKETING_CRM', 'CONSULTA']) }).strict();

/**
 * Team module — the Diretor invites sócios with an explicit permission profile
 * composed from the real permission catalog. Never invents emails, never grants
 * master access, never logs tokens.
 */
@Controller('team')
export class TeamController {
  constructor(private readonly team: TeamService) {}

  // ---------- Diretor-side (authenticated, RBAC-gated per call) ----------

  @Get('invites')
  listInvites(@Req() request: ContextRequest, @Query(new ZodPipe(listTeamInvitesQuerySchema)) query: ListTeamInvitesQuery) {
    return this.team.listInvites(requireContext(request), query);
  }

  @Post('invites')
  @HttpCode(HttpStatus.CREATED)
  createInvite(@Req() request: ContextRequest, @Body(new ZodPipe(createTeamInviteSchema)) input: CreateTeamInviteInput) {
    return this.team.createInvite(requireContext(request), input);
  }

  @Get('invites/:id')
  getInvite(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.team.getInvite(requireContext(request), id);
  }

  @Get('invites/:id/history')
  getInviteHistory(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.team.getInviteHistory(requireContext(request), id);
  }

  @Post('invites/:id/revoke')
  @HttpCode(HttpStatus.OK)
  revokeInvite(@Req() request: ContextRequest, @Param('id', uuid) id: string) {
    return this.team.revokeInvite(requireContext(request), id);
  }

  @Get('members')
  listMembers(@Req() request: ContextRequest, @Query() query: Record<string, string>) {
    return this.team.listMembers(requireContext(request), query.profile);
  }

  @Get('members/suspended')
  listSuspendedMembers(@Req() request: ContextRequest) {
    return this.team.listSuspendedMembers(requireContext(request));
  }

  @Post('members/:userId/suspend')
  @HttpCode(HttpStatus.OK)
  suspendMember(@Req() request: ContextRequest, @Param('userId', uuid) userId: string,
    @Body(new ZodPipe(suspendSchema)) input: { reason: string }) {
    return this.team.suspendMember(requireContext(request), userId, input.reason);
  }

  @Post('members/:userId/revoke')
  @HttpCode(HttpStatus.OK)
  revokeAccess(@Req() request: ContextRequest, @Param('userId', uuid) userId: string,
    @Body(new ZodPipe(suspendSchema)) input: { reason: string }) {
    return this.team.revokeAccess(requireContext(request), userId, input.reason);
  }

  @Post('members/:userId/restore')
  @HttpCode(HttpStatus.OK)
  restoreMember(@Req() request: ContextRequest, @Param('userId', uuid) userId: string) {
    return this.team.restoreMember(requireContext(request), userId);
  }

  @Post('members/:userId/profile')
  @HttpCode(HttpStatus.OK)
  changeProfile(@Req() request: ContextRequest, @Param('userId', uuid) userId: string,
    @Body(new ZodPipe(profileSchema)) input: { profile: string }) {
    return this.team.changeProfile(requireContext(request), userId, input.profile);
  }

  // ---------- Acceptance (public — no session, token-bearing only) ----------

  @Public()
  @Post('accept')
  @HttpCode(HttpStatus.CREATED)
  acceptInvite(@Req() request: ContextRequest, @Body(new ZodPipe(teamAcceptSchema)) input: TeamAcceptInput) {
    return this.team.acceptInvite({ ip: request.ip ?? 'unknown', correlationId: request.correlationId }, input);
  }
}
