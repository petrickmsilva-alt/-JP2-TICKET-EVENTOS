import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import { Client } from 'pg';
import { createDatabaseClient, type PrismaClient } from '../src/index';

let admin: PrismaClient;
let runtime: PrismaClient;
let runtimeSql: Client;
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
  runtimeSql = new Client({ connectionString: env.runtimeUrl });
  await runtimeSql.connect();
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
  await runtimeSql?.end().catch(() => {});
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

  it('pins definer ownership, search path, one-way roles and least-privilege grants', async () => {
    const result = await runtimeSql.query<{
      name: string; owner: string; definer: boolean; config: string; public_execute_revoked: boolean;
      runtime_execute: boolean; runtime_schema_create: boolean; runtime_schema_usage: boolean;
      definer_inherits_runtime: boolean; runtime_inherits_definer: boolean;
      runtime_insert_users: boolean; definer_insert_users: boolean;
      runtime_delete_orders: boolean; runtime_update_order_number: boolean; runtime_update_status: boolean;
    }>(`
      SELECT p.proname AS name, owner.rolname AS owner, p.prosecdef AS definer,
        replace(array_to_string(p.proconfig, ','), ' ', '') AS config,
        NOT EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute_revoked,
        has_function_privilege('jp2_runtime', p.oid, 'EXECUTE') AS runtime_execute,
        has_schema_privilege('jp2_runtime', 'jp2_commerce', 'CREATE') AS runtime_schema_create,
        has_schema_privilege('jp2_runtime', 'jp2_commerce', 'USAGE') AS runtime_schema_usage,
        pg_has_role('jp2_commerce_definer', 'jp2_runtime', 'MEMBER') AS definer_inherits_runtime,
        pg_has_role('jp2_runtime', 'jp2_commerce_definer', 'MEMBER') AS runtime_inherits_definer,
        has_table_privilege('jp2_runtime', 'public.users', 'INSERT') AS runtime_insert_users,
        has_table_privilege('jp2_commerce_definer', 'public.users', 'INSERT') AS definer_insert_users,
        has_table_privilege('jp2_runtime', 'public.orders', 'DELETE') AS runtime_delete_orders,
        has_column_privilege('jp2_runtime', 'public.orders', 'order_number', 'UPDATE') AS runtime_update_order_number,
        has_column_privilege('jp2_runtime', 'public.orders', 'status', 'UPDATE') AS runtime_update_status
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_roles owner ON owner.oid = p.proowner
      WHERE n.nspname = 'jp2_commerce' AND p.proname IN ('jp2_register_buyer', 'jp2_reserve_order')
      ORDER BY p.proname
    `);
    expect(result.rows).toHaveLength(2);
    for (const row of result.rows) {
      expect(row).toMatchObject({
        owner: 'jp2_commerce_definer', definer: true, config: 'search_path=pg_catalog,public,pg_temp',
        public_execute_revoked: true, runtime_execute: true, runtime_schema_create: false,
        runtime_schema_usage: true, definer_inherits_runtime: true, runtime_inherits_definer: false,
        runtime_insert_users: false, definer_insert_users: true, runtime_delete_orders: false,
        runtime_update_order_number: false, runtime_update_status: true,
      });
    }
  });

  it('blocks runtime role escalation, definer replacement and direct identity/immutable writes', async () => {
    await expect(runtimeSql.query('SET ROLE jp2_commerce_definer')).rejects.toMatchObject({ code: '42501' });
    await expect(runtimeSql.query(`CREATE OR REPLACE FUNCTION jp2_commerce.jp2_register_buyer(TEXT, TEXT, TEXT, TEXT)
      RETURNS UUID LANGUAGE sql AS 'SELECT NULL::uuid'`)).rejects.toMatchObject({ code: '42501' });
    await expect(runtimeSql.query(`INSERT INTO public.users
      (id, email_normalized, email, full_name, password_hash, status, updated_at)
      VALUES (gen_random_uuid(), 'blocked@jp2.local', 'blocked@jp2.local', 'Blocked', NULL, 'ACTIVE', now())`))
      .rejects.toMatchObject({ code: '42501' });
    await expect(runtimeSql.query("UPDATE public.orders SET order_number = 'blocked' WHERE false"))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('restores the RLS context after definer success and a caught reservation error', async () => {
    const email = `buyer-${randomUUID()}@jp2.local`;
    await runtimeSql.query('BEGIN');
    try {
      await runtimeSql.query("SELECT set_config('app.is_internal', 'false', true)");
      const registered = await runtimeSql.query<{ id: string }>(
        'SELECT jp2_commerce.jp2_register_buyer($1, $1, $2, $3) AS id',
        [email, 'Integration Buyer', `$argon2id$${'x'.repeat(60)}`],
      );
      expect(registered.rows[0]?.id).toBeTruthy();
      const restored = await runtimeSql.query<{ value: string }>("SELECT current_setting('app.is_internal', true) AS value");
      expect(restored.rows[0]?.value).toBe('false');
      await runtimeSql.query('SELECT set_config(\'app.user_id\', $1, true)', [registered.rows[0]!.id]);
      await runtimeSql.query(`DO $test$
        DECLARE v_failed BOOLEAN := false;
        BEGIN
          BEGIN
            PERFORM * FROM jp2_commerce.jp2_reserve_order(
              gen_random_uuid(), '[{"ticketBatchId":"00000000-0000-0000-0000-000000000001"}]'::jsonb,
              30, NULL, false
            );
          EXCEPTION WHEN OTHERS THEN
            v_failed := true;
            IF current_setting('app.is_internal', true) IS DISTINCT FROM 'false' THEN
              RAISE EXCEPTION 'Definer error handler leaked app.is_internal';
            END IF;
          END;
          IF NOT v_failed THEN RAISE EXCEPTION 'Expected the unknown event reservation to fail'; END IF;
          IF current_setting('app.is_internal', true) IS DISTINCT FROM 'false' THEN
            RAISE EXCEPTION 'Caught definer error leaked app.is_internal';
          END IF;
        END;
      $test$`);
    } finally {
      await runtimeSql.query('ROLLBACK');
    }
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
