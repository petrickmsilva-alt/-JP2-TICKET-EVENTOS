import { describe, expect, it } from 'vitest';
import { runMasterAdminOperation } from './homologacao-master-admin';

// Unit-level (no DB). Every check in this file must abort BEFORE any client
// is created — the validators above run first — so a bogus admin URL must
// never leak into a connection attempt.
const BOGUS_URL = 'postgresql://neondb_owner:secret@127.0.0.1:5432/invalid-db';
const VALID_EMAIL = 'contato@masterplayx.com.br';
const VALID_NAME = 'Diretor Master PlayX';
const VALID_PASSWORD = 'Mission3-Director-2026!';

describe('mission 3 — combined master-admin operation: strict targets and validation', () => {
  it('aborts when the official identity points at the legacy placeholder, before any DB work', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: 'master@masterplay.local',
      name: VALID_NAME,
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/must not point at the legacy placeholder/);
  });

  it('aborts when the official identity uses the placeholder in another casing', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: '  MASTER@MASTERPLAY.LOCAL  ',
      name: VALID_NAME,
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/must not point at the legacy placeholder/);
  });

  it('aborts on an invalid official email — same contract as login', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: 'not-an-email',
      name: VALID_NAME,
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/valid email address/);
  });

  it('aborts on an empty official name', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: VALID_EMAIL,
      name: '   ',
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/must not be empty/);
  });

  it('aborts on a name over 200 characters', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: VALID_EMAIL,
      name: 'x'.repeat(201),
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/at most 200 characters/);
  });

  it('aborts on a password shorter than 12 characters', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: VALID_EMAIL,
      name: VALID_NAME,
      password: 'short',
      dryRun: true,
    })).rejects.toThrow(/between 12 and 128 characters/);
  });

  it('aborts on a password over 128 characters', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: VALID_EMAIL,
      name: VALID_NAME,
      password: 'x'.repeat(129),
      dryRun: true,
    })).rejects.toThrow(/between 12 and 128 characters/);
  });

  it('aborts when the local development password is reused', async () => {
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: VALID_EMAIL,
      name: VALID_NAME,
      password: 'JP2-Master-Dev-2026!',
      dryRun: true,
    })).rejects.toThrow(/Do not reuse the local development password/);
  });

  it('aborts when no official email is provided (env missing and option absent)', async () => {
    const envEmail = process.env.HOMOLOGACAO_MASTER_EMAIL;
    const envName = process.env.HOMOLOGACAO_MASTER_NAME;
    const envPassword = process.env.HOMOLOGACAO_MASTER_PASSWORD;
    delete process.env.HOMOLOGACAO_MASTER_EMAIL;
    delete process.env.HOMOLOGACAO_MASTER_NAME;
    delete process.env.HOMOLOGACAO_MASTER_PASSWORD;
    try {
      await expect(runMasterAdminOperation({
        adminUrl: BOGUS_URL,
        dryRun: true,
      })).rejects.toThrow(/HOMOLOGACAO_MASTER_EMAIL is required/);
    } finally {
      if (envEmail !== undefined) process.env.HOMOLOGACAO_MASTER_EMAIL = envEmail;
      if (envName !== undefined) process.env.HOMOLOGACAO_MASTER_NAME = envName;
      if (envPassword !== undefined) process.env.HOMOLOGACAO_MASTER_PASSWORD = envPassword;
    }
  });

  it('aborts when the official email is valid but not distinct from the placeholder classed above', async () => {
    // Guard the guard: an email that lowercases to the placeholder is rejected.
    await expect(runMasterAdminOperation({
      adminUrl: BOGUS_URL,
      email: 'MaStEr@MaStErPlAy.local',
      name: VALID_NAME,
      password: VALID_PASSWORD,
      dryRun: true,
    })).rejects.toThrow(/must not point at the legacy placeholder/);
  });
});
