import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import { createDatabaseClient, type PrismaClient } from '../src/index';

let admin: PrismaClient;
let runtime: PrismaClient;
let masterId: string;
let organizerA: { id: string; userId: string };
let organizerB: { id: string; userId: string };
let eventA: { id: string; venueId: string };
let eventB: { id: string; venueId: string };
let categoryId: string;

async function asOrganizer<T>(userId: string, organizerIds: string[], callback: (tx: PrismaClient) => Promise<T>): Promise<T> {
  return runtime.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    await tx.$queryRaw`SELECT set_config('app.is_internal', 'false', true)`;
    await tx.$queryRaw`SELECT set_config('app.organizer_ids', ${organizerIds.join(',')}, true)`;
    return callback(tx as PrismaClient);
  });
}

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  runtime = createDatabaseClient(env.runtimeUrl);
  const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
  masterId = master.id;
  const users = await admin.user.findMany({ where: { emailNormalized: { in: ['organizer-a@jp2.local', 'organizer-b@jp2.local'] } } });
  const organizers = await admin.organizer.findMany({ orderBy: { legalName: 'asc' } });
  const userA = users.find((user) => user.emailNormalized.endsWith('-a@jp2.local'))!;
  const userB = users.find((user) => user.emailNormalized.endsWith('-b@jp2.local'))!;
  organizerA = { id: organizers[0]!.id, userId: userA.id };
  organizerB = { id: organizers[1]!.id, userId: userB.id };
  categoryId = (await admin.eventCategory.findUniqueOrThrow({ where: { code: 'GENERAL' } })).id;

  for (const [key, organizer] of [['A', organizerA], ['B', organizerB]] as const) {
    const venue = await admin.venue.create({ data: {
      organizerId: organizer.id, name: `Venue ${key}`, addressSnapshot: {}, city: 'Goiânia', state: 'GO',
      countryCode: 'BR', timezone: 'America/Sao_Paulo', createdBy: masterId,
    } });
    const event = await admin.event.create({ data: {
      organizerId: organizer.id, venueId: venue.id, categoryId, currencyCode: 'BRL', title: `Event ${key}`,
      slug: `event-${key.toLowerCase()}-${randomUUID()}`, startsAt: new Date('2027-01-10T20:00:00Z'),
      salesStartsAt: new Date('2026-12-01T12:00:00Z'), timezone: 'America/Sao_Paulo',
      createdBy: masterId, lastModifiedBy: masterId, isFictitious: true,
    } });
    if (key === 'A') eventA = { id: event.id, venueId: venue.id };
    else eventB = { id: event.id, venueId: venue.id };
  }
});

afterAll(async () => {
  await Promise.all([admin?.$disconnect(), runtime?.$disconnect()]);
});

describe('PostgreSQL controls', () => {
  it('applies and records the migration', async () => {
    const migrations = await admin.$queryRawUnsafe<Array<{ finished_at: Date | null; rolled_back_at: Date | null; applied_steps_count: number }>>(
      'SELECT finished_at, rolled_back_at, applied_steps_count FROM "_prisma_migrations" WHERE migration_name = $1',
      '20261218000000_initial',
    );
    expect(migrations).toHaveLength(1);
    expect(migrations[0]!.finished_at).toBeInstanceOf(Date);
    expect(migrations[0]!.rolled_back_at).toBeNull();
    expect(migrations[0]!.applied_steps_count).toBe(1);
  });

  it('isolates events by organizer through RLS', async () => {
    const visibleA = await asOrganizer(organizerA.userId, [organizerA.id], (tx) => tx.event.findMany({ select: { id: true } }));
    const visibleB = await asOrganizer(organizerB.userId, [organizerB.id], (tx) => tx.event.findMany({ select: { id: true } }));
    expect(visibleA.map((event) => event.id)).toEqual([eventA.id]);
    expect(visibleB.map((event) => event.id)).toEqual([eventB.id]);
  });

  it('rejects a cross-tenant insert even with a valid venue from the other tenant', async () => {
    await expect(asOrganizer(organizerA.userId, [organizerA.id], (tx) => tx.event.create({ data: {
      organizerId: organizerB.id, venueId: eventB.venueId, categoryId, currencyCode: 'BRL', title: 'Cross tenant',
      slug: `cross-${randomUUID()}`, startsAt: new Date('2027-01-10T20:00:00Z'),
      salesStartsAt: new Date('2026-12-01T12:00:00Z'), timezone: 'America/Sao_Paulo',
      createdBy: organizerA.userId, lastModifiedBy: organizerA.userId, isFictitious: true,
    } }))).rejects.toThrow();
  });

  it('rejects invalid event transitions and inventory overflow', async () => {
    await expect(admin.event.update({ where: { id: eventA.id }, data: { status: 'APPROVED' } })).rejects.toThrow(/invalid event transition/);
    const sector = await admin.sector.create({ data: { eventId: eventA.id, organizerId: organizerA.id, name: 'Único' } });
    const inventory = await admin.sectorInventory.create({ data: { sectorId: sector.id, eventId: eventA.id, organizerId: organizerA.id, capacity: 1 } });
    await expect(admin.sectorInventory.update({ where: { sectorId: inventory.sectorId }, data: { reservedQuantity: 2 } })).rejects.toThrow();
  });

  it('keeps audit append-only and validates role scope', async () => {
    const audit = await admin.auditLog.create({ data: {
      actorUserId: masterId, action: 'test.create', entityType: 'test', correlationId: randomUUID(),
    } });
    await expect(admin.auditLog.update({ where: { id: audit.id }, data: { action: 'test.changed' } })).rejects.toThrow(/append-only/);
    const buyerRole = await admin.role.findUniqueOrThrow({ where: { code: 'buyer_global' } });
    await expect(admin.userRole.create({ data: { userId: masterId, roleId: buyerRole.id, organizerId: organizerA.id } })).rejects.toThrow(/GLOBAL role/);
  });
});
