import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import type { AuthorizationService } from '../identity/authorization.service';
import type { RateLimitService } from '../rate-limit/rate-limit.service';
import type { CommerceCryptoService } from './crypto.service';
import { CheckinService } from './checkin.service';

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: '4f7c4d0a-0000-4000-8000-000000000001',
    isInternal: false,
    organizerIds: ['org-1'],
    permissions: new Map([
      ['checkin.logs.read', [{ roleCode: 'organizer', profileType: 'ORGANIZER', organizerId: 'org-1' }]],
    ]),
    profileTypes: ['ORGANIZER'],
    roles: [],
    ...overrides,
  } as unknown as Principal;
}

function buildService({
  logs = [],
  event = { id: 'event-1', title: 'Festival Masterplay', organizerId: 'org-1' },
  scope = ['org-1'],
  assert = vi.fn(),
}: {
  logs?: Array<Record<string, unknown>>;
  event?: Record<string, unknown> | null;
  scope?: string[] | null;
  assert?: (p: Principal, permissionCode: string) => void;
} = {}) {
  const tx = {
    checkin: {
      findMany: vi.fn().mockImplementation(async ({ where }: { where?: { eventId?: string } } = {}) => {
        const filtered = where?.eventId ? logs.filter((row) => row.eventId === where.eventId) : logs;
        return filtered;
      }),
    },
    event: {
      findUnique: vi.fn().mockResolvedValue(event),
    },
  };
  const database = {
    withSystem: vi.fn().mockImplementation((callback) => callback(tx)),
  } as unknown as DatabaseService;
  const authorization = {
    assert: assert ?? vi.fn(),
    organizerScope: vi.fn().mockReturnValue(scope),
  } as unknown as AuthorizationService;
  const rateLimit = {} as unknown as RateLimitService;
  const crypto = {} as unknown as CommerceCryptoService;
  return {
    service: new CheckinService(database, authorization, rateLimit, crypto),
    tx,
    authorization,
  };
}

function logRow(overrides: Partial<{ id: string; ticketId: string | null; eventId: string; outcome: string; detailCode: string | null; createdAt: Date }> = {}) {
  return {
    id: 'c1',
    ticketId: 't-1',
    eventId: 'event-1',
    outcome: 'SUCCESS',
    detailCode: null,
    createdAt: new Date('2026-12-22T10:00:00Z'),
    ...overrides,
  };
}

describe('CheckinService.listLogs', () => {
  it('returns recent entries newest first', async () => {
    const { service, tx } = buildService({
      logs: [
        logRow({ id: 'c1' as never }),
        logRow({ id: 'c2' as never, outcome: 'DUPLICATE', createdAt: new Date('2026-12-22T09:00:00Z') }),
      ],
    });
    const response = await service.listLogs(principal(), { limit: 20 });
    expect(response.data).toHaveLength(2);
    expect(response.data[0]).toMatchObject({ id: 'c1', outcome: 'SUCCESS', ticketId: 't-1' });
    expect(tx.checkin.findMany).toHaveBeenCalledTimes(1);
  });

  it('filters by eventId and limit', async () => {
    const { service, tx } = buildService({
      logs: [logRow({ eventId: '3f7c4d0a-0000-4000-8000-000000000011' }), logRow({ id: 'x', eventId: '3f7c4d0a-0000-4000-8000-000000000022' } as never)],
    });
    const response = await service.listLogs(principal(), { eventId: '3f7c4d0a-0000-4000-8000-000000000011', limit: 10 });
    expect(response.data.map((row) => row.eventId)).toEqual(['3f7c4d0a-0000-4000-8000-000000000011']);
    expect(tx.checkin.findMany).toHaveBeenCalledTimes(1);
  });

  it('returns an empty set for an organizer without scope', async () => {
    const { service } = buildService({ scope: [] });
    const response = await service.listLogs(principal(), { limit: 10 });
    expect(response.data).toEqual([]);
  });

  it('propagates authorization denial', async () => {
    const { service } = buildService({ assert: vi.fn().mockImplementation(() => {
      throw Object.assign(new Error('denied'), { status: HttpStatus.FORBIDDEN, code: 'PERMISSION_DENIED' });
    }) });
    await expect(service.listLogs(principal(), { limit: 10 })).rejects.toThrow(/denied/);
  });
});

describe('CheckinService.stats', () => {
  it('aggregates outcome counts, distinct tickets and the last success', async () => {
    const { service } = buildService({
      logs: [
        logRow({ outcome: 'SUCCESS', ticketId: 't-1', createdAt: new Date('2026-12-22T10:00:00Z') }),
        logRow({ outcome: 'SUCCESS', ticketId: 't-2', createdAt: new Date('2026-12-22T11:00:00Z') }),
        logRow({ outcome: 'DUPLICATE', ticketId: 't-1', detailCode: 'TICKET_ALREADY_USED', createdAt: new Date('2026-12-22T11:30:00Z') }),
        logRow({ outcome: 'BLOCKED', ticketId: 't-3', detailCode: 'EVENT_NOT_ACTIVE', createdAt: new Date('2026-12-22T12:00:00Z') }),
        logRow({ outcome: 'INVALID', ticketId: null, detailCode: 'CREDENTIAL_NOT_FOUND', createdAt: new Date('2026-12-22T12:30:00Z') }),
      ],
    });
    const stats = await service.stats(principal(), 'event-1');
    expect(stats).toMatchObject({
      eventId: 'event-1',
      eventTitle: 'Festival Masterplay',
      total: 5,
      success: 2,
      duplicate: 1,
      blocked: 1,
      invalid: 1,
      distinctTickets: 2,
      lastSuccessAt: new Date('2026-12-22T11:00:00Z').toISOString(),
    });
  });

  it('throws 404 when the event is unknown', async () => {
    const { service } = buildService({ event: null });
    await expect(service.stats(principal(), 'event-1')).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });

  it('throws 403 when the organizer is out of scope', async () => {
    const { service } = buildService({ scope: ['org-2'] });
    await expect(service.stats(principal({ organizerIds: ['org-2'] }), 'event-1')).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
  });

  it('allows internal principals without organizer scope', async () => {
    const { service } = buildService({ scope: null });
    const internal = principal({ isInternal: true, organizerIds: [], profileTypes: ['MASTER_ADMIN'] });
    const stats = await service.stats(internal, 'event-1');
    expect(stats.eventId).toBe('event-1');
  });
});
