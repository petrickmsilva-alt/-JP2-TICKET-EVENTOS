import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Derives the authoritative database schema inventory — tables, migrations,
 * routines and views — from the repository itself, so the homologação preflight
 * never depends on a handful of hand-maintained lists that can drift away from
 * the real schema and migrations.
 *
 * Sources of truth, all read at runtime:
 *  - packages/database/prisma/schema.prisma  (@@map tables)
 *  - packages/database/prisma/migrations/<folder>/migration.sql (migrations,
 *    routines, views — including DROP FUNCTION reconciliation and the latest
 *    definition of each function)
 *
 * Parsing is intentionally strict: any unrecognized structure fails loudly
 * instead of silently accepting an incomplete inventory.
 */

export interface SchemaInventory {
  /** Tables mapped by @@map in prisma/schema.prisma, sorted. */
  readonly tables: readonly string[];
  /** Migration folder names (the repo layout mirrors the migration history), sorted. */
  readonly migrationNames: readonly string[];
  /** Routines keyed as `name` (public) or `schema.name`, mapped to identity arguments. */
  readonly routines: ReadonlyMap<string, string>;
  /** View names created by the official migrations. */
  readonly views: readonly string[];
}

/**
 * Locates the packages/database directory by walking up from the current working
 * directory. This package is CommonJS (dist) and can be imported from the repo
 * root (scripts/render/*) or from packages/database itself (tests), so the
 * location must be derived rather than embedded.
 */
function packageRoot(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 25; depth++) {
    if (existsSync(path.join(dir, 'prisma', 'schema.prisma'))) return dir;
    const nested = path.join(dir, 'packages', 'database');
    if (existsSync(path.join(nested, 'prisma', 'schema.prisma'))) return nested;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Could not locate packages/database/prisma/schema.prisma from the current working directory');
}

const identPattern = /^[A-Za-z_][A-Za-z0-9_$]*/;

function parseQuotedIdentifier(text: string, start: number): { name: string; next: number } | null {
  if (text[start] !== '"') return null;
  let i = start + 1;
  let out = '';
  while (i < text.length) {
    if (text[i] === '"') {
      if (text[i + 1] === '"') { out += '"'; i += 2; continue; }
      return { name: out, next: i + 1 };
    }
    out += text[i];
    i++;
  }
  return null;
}

function parseQualifiedName(text: string, start: number): { key: string; next: number } | null {
  let pos = start;
  const parts: string[] = [];
  for (;;) {
    while (pos < text.length && /\s/.test(text.slice(pos, pos + 1))) pos++;
    if (pos >= text.length) return null;
    if (text[pos] === '"') {
      const quoted = parseQuotedIdentifier(text, pos);
      if (!quoted) return null;
      parts.push(quoted.name);
      pos = quoted.next;
    } else {
      const match = identPattern.exec(text.slice(pos));
      if (!match) return null;
      const name = match[0];
      if (!name) return null;
      parts.push(name);
      pos += name.length;
    }
    while (pos < text.length && /\s/.test(text.slice(pos, pos + 1))) pos++;
    if (text.slice(pos, pos + 1) === '.') { pos++; continue; }
    if (parts.length === 0) return null;
    if (parts.length > 2) return null;
    return { key: parts.join('.'), next: pos };
  }
}

/** Split a raw argument list on top-level commas. */
function splitArgs(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        if (raw[i + 1] === "'") { current += '\''; i++; } else inSingle = false; }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '"') {
        if (raw[i + 1] === '"') { current += '"'; i++; } else inDouble = false; }
      continue;
    }
    if (ch === "'") { inSingle = true; current += ch; continue; }
    if (ch === '"') { inDouble = true; current += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function normalizeIdentityArguments(raw: string): string {
  const args = splitArgs(raw).map((part) => {
    // Drop any DEFAULT clause; per pg_get_function_identity_arguments, the
    // identity arguments carry no default values.
    const withoutDefault = part.replace(/\s+DEFAULT\s+.*$/is, '').trim();
    return withoutDefault.replace(/\s+/g, ' ').toLowerCase();
  }).filter((arg) => arg.length > 0);
  return args.join(', ');
}

function extractBalancedParens(text: string, openIndex: number): { body: string; next: number } | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") { i++; } else inSingle = false; }
      continue;
    }
    if (inDouble) {
      if (ch === '"') {
        if (text[i + 1] === '"') { i++; } else inDouble = false; }
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0) return { body: text.slice(openIndex + 1, i), next: i + 1 };
    }
  }
  return null;
}

function stripLineComments(sql: string): string {
  // Strip whole-line comments only. Interior tokens are never touched, so a
  // string literal containing '--' cannot corrupt the parse.
  return sql
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');
}

/**
 * Parses the SQL of all migrations in order and returns the resulting routine
 * and view inventory. DROP FUNCTION statements remove the previously defined
 * routine so the latest definition wins, matching what PostgreSQL sees.
 */
export function parseMigrationInventory(migrationEntries: Array<{ name: string; sql: string }>): {
  migrationNames: string[];
  views: string[];
  routines: Map<string, string>;
} {
  const migrationNames: string[] = [];
  const views: string[] = [];
  const routines = new Map<string, string>();

  // Migrations already arrive sorted in folder order; keep that order.
  const sorted = [...migrationEntries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of sorted) {
    migrationNames.push(entry.name);
    const sql = stripLineComments(entry.sql);

    for (const match of sql.matchAll(/CREATE\s+VIEW\s+("(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)/gi)) {
      const token = match[1];
      if (!token || match.index === undefined) throw new Error(`Invalid CREATE VIEW match in migration ${entry.name}`);
      const name = token.startsWith('"')
        ? token.slice(1, -1).replace(/""/g, '"')
        : token;
      if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)) {
        throw new Error(`Invalid view identifier '${name}' in migration ${entry.name}`);
      }
      views.push(name);
    }

    for (const match of sql.matchAll(/DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?/gi)) {
      if (match.index === undefined) throw new Error(`Invalid DROP FUNCTION match in migration ${entry.name}`);
      const qualified = parseQualifiedName(sql, match.index + match[0].length);
      if (!qualified) throw new Error(`Cannot parse DROP FUNCTION target in migration ${entry.name}`);
      const before = sql.slice(qualified.next).trimStart();
      if (!before.startsWith('(')) throw new Error(`Expected argument list after DROP FUNCTION target in migration ${entry.name}`);
      routines.delete(qualified.key);
    }

    for (const match of sql.matchAll(/CREATE\s+FUNCTION\s+/gi)) {
      if (match.index === undefined) throw new Error(`Invalid CREATE FUNCTION match in migration ${entry.name}`);
      const qualified = parseQualifiedName(sql, match.index + match[0].length);
      if (!qualified) throw new Error(`Cannot parse CREATE FUNCTION target in migration ${entry.name}`);
      const before = sql.slice(qualified.next).trimStart();
      if (!before.startsWith('(')) throw new Error(`Expected argument list after CREATE FUNCTION target in migration ${entry.name}`);
      const openParen = sql.indexOf('(', qualified.next);
      const args = extractBalancedParens(sql, openParen);
      if (!args) throw new Error(`Unbalanced argument list in CREATE FUNCTION ${qualified.key} (migration ${entry.name})`);
      routines.set(qualified.key, normalizeIdentityArguments(args.body));
    }
  }

  return { migrationNames, views, routines };
}

/**
 * Parses prisma/schema.prisma and returns the sorted unique table names mapped
 * by @@map. Every Prisma model must be mapped; an unmapped model is a loud
 * error rather than a silently missing table.
 */
export function parseSchemaTableNames(schemaText: string): string[] {
  const mapRe = /@@map\(\s*(['"])([^'"]+)\1\s*\)/g;
  const tables = new Set<string>();
  for (const match of schemaText.matchAll(mapRe)) {
    const name = match[2];
    if (!name) continue;
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
      throw new Error(`@@map table '${name}' is not a valid lowercase identifier`);
    }
    tables.add(name);
  }
  const modelCount = (schemaText.match(/^\s*model\s+[A-Za-z_][A-Za-z0-9_]*/gm) ?? []).length;
  if (modelCount === 0) throw new Error('schema.prisma defines no models');
  if (tables.size !== modelCount) {
    throw new Error(`schema.prisma declares ${modelCount} models but maps ${tables.size} tables`);
  }
  return [...tables].sort();
}

async function loadSchemaInventoryAt(databaseDir: string): Promise<SchemaInventory> {
  const schemaPath = path.join(databaseDir, 'prisma', 'schema.prisma');
  const schemaText = await readFile(schemaPath, 'utf8');
  const tables = parseSchemaTableNames(schemaText);

  const migrationsDir = path.join(databaseDir, 'prisma', 'migrations');
  const entries: Array<{ name: string; sql: string }> = [];
  for (const entry of await readdir(migrationsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sqlPath = path.join(migrationsDir, entry.name, 'migration.sql');
    const sql = await readFile(sqlPath, 'utf8').catch(() => null);
    if (sql === null) continue;
    entries.push({ name: entry.name, sql });
  }
  if (entries.length === 0) throw new Error(`No migrations found in ${migrationsDir}`);
  const { migrationNames, views, routines } = parseMigrationInventory(entries);
  return { tables, migrationNames, routines, views };
}

let memoized: Promise<SchemaInventory> | null = null;

/** Reads the authoritative inventory from the repository (memoized). */
export function loadSchemaInventory(): Promise<SchemaInventory> {
  if (!memoized) memoized = loadSchemaInventoryAt(packageRoot());
  return memoized;
}

/** Loads the inventory from an explicit directory (used by tests and validators). */
export async function loadSchemaInventoryFrom(databaseDir: string): Promise<SchemaInventory> {
  return loadSchemaInventoryAt(databaseDir);
}

/** Test hook: clears the memoized inventory so each test can re-derive it. */
export function resetSchemaInventoryCache(): void {
  memoized = null;
}
