// Mission 3 — the empty-database case: no schema at all, no history table —
// the legacy Mission 2 bootstrap remains the right tool. This is the gate the
// bootstrap's Mission 3 inspection uses to keep empty databases on the normal path.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { startTestDatabase, type TestDatabase } from './support';
import { analyzeMigrationState, readSchemaObjects } from '../src/homologacao-migration';
import { loadSchemaInventory } from '../src/schema-inventory';

let db: TestDatabase;
let client: Client;

beforeAll(async () => {
  db = await startTestDatabase(false, false);
  client = new Client({ connectionString: db.adminUrl });
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.end().catch(() => {});
  await db?.stop();
});

describe('mission 3 — empty database classification', () => {
  it('classifies an empty database with no history table', async () => {
    const objects = await readSchemaObjects(client);
    expect(objects).toHaveLength(0);

    const verdict = await analyzeMigrationState(client);
    expect(verdict.kind).toBe('empty');
    if (verdict.kind !== 'empty') throw new Error('unreachable');
    const inventory = await loadSchemaInventory();
    expect(verdict.pending).toEqual([...inventory.migrationNames].sort());
  });
});
