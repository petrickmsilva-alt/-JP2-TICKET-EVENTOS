import { describe, expect, it } from 'vitest';
import {
  loadSchemaInventory,
  loadSchemaInventoryFrom,
  parseMigrationInventory,
  parseSchemaTableNames,
  resetSchemaInventoryCache,
} from './schema-inventory';

describe('schema-inventory parsing', () => {
  it('derives every @@map table from schema.prisma', async () => {
    const inventory = await loadSchemaInventory();
    expect(inventory.tables).toHaveLength(61);
    expect(inventory.tables).toContain('checkins');
    expect(inventory.tables).toContain('crm_segments');
    expect(inventory.tables).toContain('kyc_cases');
    expect(inventory.tables).toContain('homologacao_runtime_state');
    expect(inventory.tables).toContain('team_invites');
    expect(inventory.tables).toContain('password_recovery_tokens');
    expect(inventory.tables).toContain('recovery_mfa_proofs');
    expect(inventory.tables).not.toContain('_prisma_migrations');
  });

  it('derives every official migration folder, sorted by name', async () => {
    const inventory = await loadSchemaInventory();
    expect(inventory.migrationNames).toHaveLength(22);
    expect(inventory.migrationNames).toContain('20261218000000_initial');
    expect(inventory.migrationNames).toContain('20261227000000_crm_intelligence');
    expect(inventory.migrationNames).toContain('20261229110000_team_invites_runtime_grants');
    expect(inventory.migrationNames).toContain('20261231000000_session_authenticated_team_functions');
    expect(inventory.migrationNames).toContain('20261231000100_password_recovery_tokens');
    expect(inventory.migrationNames).toContain('20261231000200_mfa_step_consumption');
    expect([...inventory.migrationNames].sort()).toEqual(inventory.migrationNames);
  });

  it('derives official views and routines with identity arguments', async () => {
    const inventory = await loadSchemaInventory();
    expect(inventory.views).toEqual(['public_organizer_directory']);
    expect([...inventory.routines.keys()].sort()).toEqual([
      'jp2_commerce.jp2_register_buyer', 'jp2_commerce.jp2_reserve_order', 'jp2_commerce.jp2_change_password',
      'jp2_commerce.jp2_create_team_invite', 'jp2_commerce.jp2_revoke_team_invite',
      'jp2_commerce.jp2_require_session',
      'jp2_commerce.jp2_register_team_member', 'jp2_commerce.jp2_team_member_change_profile',
      'jp2_commerce.jp2_team_member_restore', 'jp2_commerce.jp2_team_member_revoke',
      'jp2_commerce.jp2_team_member_suspend',
      'jp2_current_organizer_ids', 'jp2_current_user_id', 'jp2_guard_event_transition',
      'jp2_guard_organizer_transition', 'jp2_is_internal', 'jp2_prevent_modification',
      'jp2_set_updated_at', 'jp2_validate_user_role',
      'jp2_commerce.jp2_recover_password', 'jp2_commerce.jp2_recovery_issue', 'jp2_commerce.jp2_recovery_validate',
      'jp2_commerce.jp2_consume_mfa_step',
    ].sort());
    // pg_get_function_identity_arguments normalization: types lowercased, defaults dropped.
    expect(inventory.routines.get('jp2_validate_user_role')).toBe('');
    expect(inventory.routines.get('jp2_commerce.jp2_register_buyer')).toBe(
      'p_email_normalized text, p_email text, p_full_name text, p_password_hash text',
    );
    expect(inventory.routines.get('jp2_commerce.jp2_reserve_order')).toBe(
      'p_event_id uuid, p_items jsonb, p_minutes integer, p_platform_organizer_id uuid, '
      + 'p_real_sales_configured boolean, p_coupon_code text',
    );
    expect(inventory.routines.get('jp2_commerce.jp2_change_password')).toBe('p_user_id uuid, p_password_hash text');
    expect(inventory.routines.get('jp2_commerce.jp2_recover_password')).toBe('p_token_hash text, p_password_hash text, p_expected_user_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_recovery_issue')).toBe('p_enrollment_id uuid, p_step bigint, p_token_hash text, p_expires_at timestamp with time zone');
    expect(inventory.routines.get('jp2_commerce.jp2_recovery_validate')).toBe('p_token_hash text, p_expected_user_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_consume_mfa_step')).toBe('p_enrollment_id uuid, p_step bigint, p_expected_status text');
    expect([...inventory.routines.keys()].sort()).toContain('jp2_commerce.jp2_change_password');
    expect(inventory.routines.get('jp2_commerce.jp2_require_session')).toBe('p_session_token text');
    expect(inventory.routines.get('jp2_commerce.jp2_register_team_member')).toBe('p_invite_id uuid, p_invite_secret text, p_full_name text, p_password_hash text');
    expect(inventory.routines.get('jp2_commerce.jp2_create_team_invite')).toBe('p_session_token text, p_email text, p_profile text, p_token_hash text, p_expires_at timestamp with time zone');
    expect(inventory.routines.get('jp2_commerce.jp2_revoke_team_invite')).toBe('p_session_token text, p_invite_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_team_member_suspend')).toBe('p_session_token text, p_user_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_team_member_restore')).toBe('p_session_token text, p_user_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_team_member_revoke')).toBe('p_session_token text, p_user_id uuid');
    expect(inventory.routines.get('jp2_commerce.jp2_team_member_change_profile')).toBe('p_session_token text, p_user_id uuid, p_profile text');
  });

  it('loadSchemaInventoryFrom reads the canonical database package directory', async () => {
    const inventory = await loadSchemaInventoryFrom(process.cwd());
    const expected = await loadSchemaInventory();
    expect(inventory.tables).toEqual(expected.tables);
    expect(inventory.migrationNames).toEqual(expected.migrationNames);
    expect([...inventory.routines.entries()]).toEqual([...expected.routines.entries()]);
    expect(inventory.views).toEqual(expected.views);
    resetSchemaInventoryCache();
  });

  it('parseSchemaTableNames rejects a model without @@map', () => {
    expect(() => parseSchemaTableNames('model Alpha {\n  id String\n} @@map("alpha")\n\nmodel Beta {\n  id String\n}'))
      .toThrow(/models but maps/);
  });

  it('parseSchemaTableNames rejects invalid @@map names', () => {
    expect(() => parseSchemaTableNames('model Alpha {\n  id String\n} @@map("Alpha")')).toThrow(/not a valid/);
  });

  it('parseSchemaTableNames rejects no models', () => {
    expect(() => parseSchemaTableNames('generator client {\n}')).toThrow(/no models/);
  });

  it('parseMigrationInventory keeps only the latest definition after DROP FUNCTION', () => {
    const inventory = parseMigrationInventory([
      { name: 'm1', sql: 'CREATE FUNCTION "f" (a INTEGER) RETURNS void LANGUAGE sql AS $$SELECT 1$$;' },
      { name: 'm2', sql: 'DROP FUNCTION "f"(INTEGER);\nCREATE FUNCTION "f" (a INTEGER, b TEXT DEFAULT NULL) RETURNS void LANGUAGE sql AS $$SELECT 2$$;' },
    ]);
    expect(inventory.routines.get('f')).toBe('a integer, b text');
  });

  it('parseMigrationInventory normalizes types and drops DEFAULT values', () => {
    const inventory = parseMigrationInventory([
      { name: 'm1', sql: 'CREATE FUNCTION f (p_a UUID, p_b TEXT DEFAULT NULL, p_c INT) RETURNS void LANGUAGE sql AS $$SELECT 1$$;' },
    ]);
    expect(inventory.routines.get('f')).toBe('p_a uuid, p_b text, p_c int');
  });

  it('parseMigrationInventory keeps schema-qualified routines under schema.name', () => {
    const inventory = parseMigrationInventory([
      {
        name: 'm1',
        sql: 'CREATE SCHEMA s;\nCREATE FUNCTION "s"."f" (p_a TEXT) RETURNS void LANGUAGE sql AS $$SELECT 1$$;',
      },
    ]);
    expect(inventory.routines.get('s.f')).toBe('p_a text');
  });

  it('parseMigrationInventory extracts views', () => {
    const inventory = parseMigrationInventory([
      { name: 'm1', sql: 'CREATE VIEW "v" AS SELECT 1;' },
      { name: 'm2', sql: 'CREATE VIEW unquoted_name AS SELECT 2;' },
    ]);
    expect(inventory.views).toEqual(['v', 'unquoted_name']);
  });

  it('parseMigrationInventory sorts migrations by name regardless of input order', () => {
    const inventory = parseMigrationInventory([
      { name: '20261230000000_late', sql: 'SELECT 1;' },
      { name: '20261218000000_early', sql: 'SELECT 1;' },
    ]);
    expect(inventory.migrationNames).toEqual(['20261218000000_early', '20261230000000_late']);
  });

  it('parseMigrationInventory fails loudly on unbalanced CREATE FUNCTION arguments', () => {
    expect(() => parseMigrationInventory([
      { name: 'm1', sql: 'CREATE FUNCTION f (a INTEGER, b TEXT RETURNS void LANGUAGE sql AS $$SELECT 1$$;' },
    ])).toThrow();
  });
});
