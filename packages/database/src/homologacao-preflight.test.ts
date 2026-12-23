import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSchemaInventory } from './schema-inventory';
import { assertDedicatedHomologacaoDatabase, initializeHomologacaoDatabaseMarker, homologacaoDatabaseFingerprint } from './homologacao-preflight';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
const ADMIN_URL = 'postgresql://neondb_owner:secret@ep-test.neon.tech/neondb';
const RUNTIME_URL = 'postgresql://jp2_runtime:secret@ep-test.neon.tech/neondb';

// ---------------------------------------------------------------------------
// In-memory database mock. Every query the preflight issues is dispatched back
// into the fixture's rows; any unmapped query fails the test loudly.
// ---------------------------------------------------------------------------
interface MockDbState {
  schemas: string[];
  tables: Array<{ name: string; kind: string }>;
  routines: Array<{ name: string; identity: string; kind: string }>;
  types: Array<{ name: string }>;
  migrationRows: Array<{ migration_name: string; finished_at: string | null; rolled_back_at: string | null }>;
  markerRows: Array<{ fingerprint: string }>;
  users: Array<{ id: string; email: string; name: string }>;
  roles: string[];
  permissions: string[];
  categories: string[];
  grants: Array<{ role_code: string; permission_code: string }>;
  userRoles: Array<{ email: string; role_code: string; organizer_id: string | null; revoked_at: Date | null }>;
  organizers: Array<{ id: string; name: string; fictitious: boolean }>;
  contracts: Array<{ organizer_id: string; number: string; version: number; fictitious: boolean; synthetic: boolean }>;
  venues: Array<{ organizer_id: string; name: string; synthetic: boolean }>;
  events: Array<{ id: string; organizer_id: string; slug: string; title: string; fictitious: boolean }>;
  revisions: Array<{ event_id: string; organizer_id: string; revision: number; synthetic: boolean }>;
  businessCounts: Record<string, number>;
  idempotencyCounts: Record<string, number>;
  audits: Array<{ action: string; organizer_id: string | null }>;
  currentUserId: string | null;
  inserts: string[];
  statements: string[];
}

function dispatch(state: MockDbState, sql: string, params: unknown[]): unknown[] {
  const normalized = sql.trim().replace(/\s+/g, ' ');
  state.statements.push(normalized);

  if (/^BEGIN\s*;?$/i.test(normalized)) return [];
  if (/^COMMIT\s*;?$/i.test(normalized)) return [];
  if (/^ROLLBACK\s*;?$/i.test(normalized)) return [];

  if (/^INSERT INTO public\.homologacao_runtime_state/i.test(normalized)) {
    state.inserts.push(normalized);
    if (state.markerRows.length === 0) {
      state.markerRows.push({ fingerprint: String(params[0] ?? 'unknown') });
    }
    // ON CONFLICT DO NOTHING: marker rows already present are untouched.
    return [];
  }

  if (/SELECT set_config\('app\.user_id', \$1/i.test(normalized)) {
    state.currentUserId = params[0] != null ? String(params[0]) : null;
    return [];
  }
  if (/SELECT set_config\('app\.user_id', ''/i.test(normalized)) {
    state.currentUserId = null;
    return [];
  }
  if (/SELECT set_config\(/i.test(normalized)) return [];
  if (/information_schema\.schemata/i.test(normalized)) {
    return state.schemas.map((schema_name) => ({ schema_name }));
  }
  if (/FROM pg_class c JOIN pg_namespace/i.test(normalized)) return state.tables.map((t) => ({ name: t.name, kind: t.kind }));
  if (/FROM pg_proc p JOIN pg_namespace/i.test(normalized)) {
    return state.routines.map((r) => ({ name: r.name, identity: r.identity, kind: 'f' }));
  }
  if (/FROM pg_type t JOIN pg_namespace/i.test(normalized)) return state.types.map((t) => ({ name: t.name }));
  if (/_prisma_migrations/i.test(normalized)) {
    return state.migrationRows.map((row) => ({ ...row }));
  }
  if (/key_fingerprint/i.test(normalized)) return state.markerRows.map((r) => ({ fingerprint: r.fingerprint }));
  if (/UNION ALL/i.test(normalized)) {
    const names = [...normalized.matchAll(/'([^']+)' AS table_name/g)].map((m) => m[1] as string);
    return names.map((table_name) => ({ table_name, count: state.businessCounts[table_name] ?? 0 }));
  }
  if (/FROM public\.audit_logs/i.test(normalized)) {
    return state.audits.map((a) => ({ action: a.action, organizer_id: a.organizer_id }));
  }
  if (/FROM public\.organizers/i.test(normalized) && /legal_name AS name/i.test(normalized)) {
    return state.organizers.map((o) => ({ id: o.id, name: o.name, fictitious: o.fictitious }));
  }
  if (/FROM public\.organizer_contracts/i.test(normalized)) {
    return state.contracts.map((c) => ({
      organizer_id: c.organizer_id, number: c.number, version: c.version,
      fictitious: c.fictitious, synthetic: c.synthetic,
    }));
  }
  if (/FROM public\.venues/i.test(normalized)) {
    return state.venues.map((v) => ({ organizer_id: v.organizer_id, name: v.name, synthetic: v.synthetic }));
  }
  if (/FROM public\.event_revisions/i.test(normalized)) {
    return state.revisions.map((r) => ({
      event_id: r.event_id, organizer_id: r.organizer_id, revision: r.revision, synthetic: r.synthetic,
    }));
  }
  if (/FROM public\.events/i.test(normalized)) {
    return state.events.map((e) => ({
      id: e.id, organizer_id: e.organizer_id, slug: e.slug, title: e.title, fictitious: e.fictitious,
    }));
  }
  if (/FROM public\.user_roles/i.test(normalized)) {
    return state.userRoles.map((r) => ({
      email: r.email, role_code: r.role_code, organizer_id: r.organizer_id, revoked_at: r.revoked_at,
    }));
  }
  if (/FROM public\.role_permissions/i.test(normalized)) {
    return state.grants.map((g) => ({ role_code: g.role_code, permission_code: g.permission_code }));
  }
  if (/SELECT code FROM public\."(roles|permissions|event_categories)"/i.test(normalized)) {
    const table = normalized.match(/SELECT code FROM public\."(roles|permissions|event_categories)"/i)![1]!.toLowerCase();
    const rows = table === 'roles' ? state.roles : table === 'permissions' ? state.permissions : state.categories;
    return rows.map((code) => ({ code }));
  }
  if (/SELECT id FROM public\.users/i.test(normalized)) {
    return state.users.map((u) => ({ id: u.id }));
  }
  if (/FROM public\.users/i.test(normalized)) {
    return state.users.map((u) => ({ email: u.email, name: u.name }));
  }
  if (/FROM public\.idempotency_keys/i.test(normalized)) {
    const count = state.currentUserId ? state.idempotencyCounts[state.currentUserId] ?? 0 : 0;
    return [{ count }];
  }
  throw new Error(`Unexpected query in mock: ${normalized.slice(0, 160)}`);
}

// vi.mock is hoisted; the factory references the module-scoped variable below.
let state: MockDbState = {} as MockDbState;

vi.mock('pg', () => {
  class MockClient {
    async connect(): Promise<void> {}
    async query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> {
      return { rows: dispatch(state, sql, params ?? []) as T[] };
    }
    async end(): Promise<void> {}
  }
  return { Client: MockClient };
});

function expectedFingerprint(): string {
  return homologacaoDatabaseFingerprint(KEY);
}

async function createState(mutate?: (s: MockDbState) => void): Promise<MockDbState> {
  const inventory = await loadSchemaInventory();
  const s: MockDbState = {
    schemas: ['public', 'jp2_commerce'],
    tables: [
      ...inventory.tables.map((name) => ({ name, kind: 'table' })),
      { name: '_prisma_migrations', kind: 'table' },
      ...inventory.views.map((name) => ({ name, kind: 'view' })),
    ],
    routines: [...inventory.routines.entries()].map(([name, identity]) => ({ name, identity, kind: 'f' })),
    types: [],
    migrationRows: inventory.migrationNames.map((migration_name) => ({
      migration_name, finished_at: '2026-12-23T00:00:00.000Z', rolled_back_at: null,
    })),
    markerRows: [],
    users: [],
    roles: [],
    permissions: [],
    categories: [],
    grants: [],
    userRoles: [],
    organizers: [],
    contracts: [],
    venues: [],
    events: [],
    revisions: [],
    businessCounts: {},
    idempotencyCounts: {},
    audits: [],
    currentUserId: null,
    inserts: [],
    statements: [],
  };
  if (mutate) mutate(s);
  state = s;
  return s;
}

beforeEach(async () => {
  await createState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('assertDedicatedHomologacaoDatabase', () => {
  it('accepts a completely empty database', async () => {
    await createState((s) => {
      s.schemas = [];
      s.tables = [];
      s.routines = [];
      s.types = [];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).resolves.toBe('empty');
  });

  it('recognizes a fully migrated, marked database as ready', async () => {
    await createState((s) => {
      s.markerRows = [{ fingerprint: expectedFingerprint() }];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).resolves.toBe('ready');
  });

  it('recognizes every table mapped in schema.prisma', async () => {
    const inventory = await loadSchemaInventory();
    await createState((s) => {
      s.markerRows = [{ fingerprint: expectedFingerprint() }];
    });
    for (const table of inventory.tables) {
      expect(state.tables.find((t) => t.name === table)).toBeTruthy();
    }
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).resolves.toBe('ready');
  });

  it('recognizes the official views and routines', async () => {
    const inventory = await loadSchemaInventory();
    expect(state.tables.some((t) => t.kind === 'view' && t.name === 'public_organizer_directory')).toBe(true);
    expect(state.routines).toHaveLength(inventory.routines.size);
    state.markerRows = [{ fingerprint: expectedFingerprint() }];
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).resolves.toBe('ready');
  });

  it('adopts a complete, valid database whose marker was never initialized', async () => {
    await createState();
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).resolves.toBe('adopt');
  });

  it('rejects a migration history with non-official, incomplete or rolled-back entries', async () => {
    await createState((s) => {
      s.migrationRows = [
        { migration_name: '20260101000000_bogus', finished_at: '2026-12-23T00:00:00.000Z', rolled_back_at: null },
        ...s.migrationRows,
      ];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/non-official migration/);

    await createState((s) => {
      s.migrationRows = [
        { migration_name: '20261218000000_initial', finished_at: null, rolled_back_at: null },
        ...s.migrationRows.filter((row) => row.migration_name !== '20261218000000_initial'),
      ];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/incomplete migration/);

    await createState((s) => {
      s.migrationRows = [
        { migration_name: '20261218000000_initial', finished_at: '2026-12-23T00:00:00.000Z', rolled_back_at: '2026-12-23T01:00:00.000Z' },
        ...s.migrationRows.filter((row) => row.migration_name !== '20261218000000_initial'),
      ];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/rolled-back migration/);

    await createState((s) => {
      s.migrationRows = s.migrationRows.filter((row) => row.migration_name !== '20261227000000_crm_intelligence');
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unapplied official migration/);
  });

  it('rejects a partial schema (missing table, routine or view)', async () => {
    await createState((s) => {
      s.tables = s.tables.filter((t) => t.name !== 'checkins');
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/partial or unknown application schema/);

    await createState((s) => {
      s.routines = s.routines.filter((r) => r.name !== 'jp2_set_updated_at');
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/partial or unknown application routine/);

    await createState((s) => {
      s.tables = s.tables.filter((t) => t.name !== 'public_organizer_directory');
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/partial or unknown application view/);
  });

  it('rejects unknown objects: tables, views, routines, types and schemas', async () => {
    await createState((s) => {
      s.tables.push({ name: 'evil_table', kind: 'table' });
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unexpected object/);

    await createState((s) => {
      s.routines.push({ name: 'evil_routine', identity: '', kind: 'f' });
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unexpected object/);

    await createState((s) => {
      s.tables.push({ name: 'unofficial_view', kind: 'view' });
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unexpected object/);

    await createState((s) => {
      s.types.push({ name: 'some_type' });
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unexpected object/);

    await createState((s) => {
      s.schemas.push('evil_schema');
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/unexpected schema/);
  });

  it('rejects a mismatched or tampered marker HMAC', async () => {
    await createState((s) => {
      s.markerRows = [{ fingerprint: 'deadbeef'.repeat(8) }];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/marker/);
  });

  it('rejects real commercial data and unexpected identities', async () => {
    await createState((s) => {
      s.businessCounts = { orders: 3 };
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/business/);

    await createState((s) => {
      s.users = [{ id: 'user-evil', email: 'attacker@evil.example', name: 'Attacker' }];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/identities/);

    await createState((s) => {
      s.audits = [{ action: 'business.event', organizer_id: null }];
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/audit/);

    await createState((s) => {
      s.businessCounts = { ...s.businessCounts, newsletter_preferences: 7 };
    });
    await expect(assertDedicatedHomologacaoDatabase(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/business/);
  });
});

describe('initializeHomologacaoDatabaseMarker', () => {
  it('creates the marker exactly once and is idempotent on the second pass', async () => {
    await createState();
    const first = await initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY);
    expect(first).toBe(true);
    expect(state.inserts).toHaveLength(1);
    expect(state.markerRows.map((r) => r.fingerprint)).toEqual([expectedFingerprint()]);

    const second = await initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY);
    expect(second).toBe(false);
    expect(state.inserts).toHaveLength(1);
    expect(state.markerRows).toHaveLength(1);
  });

  it('rejects a database whose marker is missing and whose data is not homologação-safe', async () => {
    await createState((s) => {
      s.businessCounts = { kyc_cases: 1 };
    });
    await expect(initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow();
    expect(state.markerRows).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
  });

  it('rejects a mismatched marker on both the adopting and the verifying path', async () => {
    await createState((s) => {
      s.markerRows = [{ fingerprint: 'bogus' }];
    });
    await expect(initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/marker/);
    expect(state.inserts).toHaveLength(0);
  });

  it('wraps the marker insertion in a transaction and performs no destructive operation', async () => {
    await createState();
    await initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY);
    await initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY);

    const destructive = ['DROP ', 'TRUNCATE ', 'DELETE ', 'UPDATE ', 'ALTER ', 'GRANT ', 'REVOKE '];
    for (const statement of state.statements) {
      for (const keyword of destructive) {
        expect(statement.startsWith(keyword)).toBe(false);
      }
    }
    // The only writes are the transactional marker insert(s), never an UPDATE/DELETE.
    const writes = state.statements.filter((s) => /^(INSERT|UPDATE|DELETE|DROP|TRUNCATE)/i.test(s));
    for (const write of writes) {
      expect(write).toMatch(/^INSERT INTO public\.homologacao_runtime_state/i);
    }
    // The marker insert is wrapped in BEGIN/COMMIT, and never executed without it.
    expect(state.statements).toContain('BEGIN');
    expect(state.statements).toContain('COMMIT');
    expect(state.statements.filter((s) => s === 'ROLLBACK')).toHaveLength(0);
  });

  it('still requires migrations to have created the schema', async () => {
    await createState((s) => {
      s.tables = [];
      s.routines = [];
      s.types = [];
    });
    await expect(initializeHomologacaoDatabaseMarker(ADMIN_URL, RUNTIME_URL, KEY)).rejects.toThrow(/schema/);
  });
});
