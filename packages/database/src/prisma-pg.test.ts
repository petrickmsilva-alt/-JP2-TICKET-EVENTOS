import { describe, expect, it } from 'vitest';
import { splitSqlStatements } from './prisma-pg';

describe('splitSqlStatements', () => {
  it('preserves PL/pgSQL bodies and tagged dollar quotes', () => {
    const script = `CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'a;b';
  RETURN NEW;
END;
$fn$;
CREATE TRIGGER t BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION f();`;
    const statements = splitSqlStatements(script);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("RAISE EXCEPTION 'a;b';");
    expect(statements[0]).toContain('RETURN NEW;');
    expect(statements[1]).toContain('CREATE TRIGGER');
  });

  it('handles comments, quoted identifiers, and escaped strings', () => {
    const script = `-- leading; comment
INSERT INTO "odd;table" VALUES ('a;''b', E'a\\';b', "x");
/* nested ; /* comment */ still comment */
CREATE INDEX CONCURRENTLY idx ON events (id);`;
    const statements = splitSqlStatements(script);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('INSERT INTO "odd;table"');
    expect(statements[1]).toContain('CREATE INDEX CONCURRENTLY');
  });

  it('does not mistake positional parameters for dollar quotes', () => {
    expect(splitSqlStatements('SELECT $1; SELECT $2;')).toHaveLength(2);
  });

  it('rejects an unterminated dollar quote instead of executing a fragment', () => {
    expect(() => splitSqlStatements('DO $$ BEGIN NULL;')).toThrow('Unterminated SQL dollar block');
  });
});
