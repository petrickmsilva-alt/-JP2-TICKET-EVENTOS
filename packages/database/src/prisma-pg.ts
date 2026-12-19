import { PrismaPg } from '@prisma/adapter-pg';

interface ScriptExecutor {
  executeScript(script: string): Promise<void>;
  executeRaw(query: { sql: string; args: never[]; argTypes: never[] }): Promise<number>;
}

type SqlState = 'normal' | 'single' | 'double' | 'line-comment' | 'block-comment' | 'dollar';

/**
 * Splits only at top-level semicolons. The official pg adapter 6.19.3 uses
 * script.split(';'), which breaks PL/pgSQL functions and dollar-quoted DO blocks.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  let state: SqlState = 'normal';
  let blockDepth = 0;
  let dollarTag = '';
  let escapeString = false;

  const pushStatement = (end: number) => {
    const statement = script.slice(start, end).trim();
    if (statement) statements.push(statement);
  };

  while (index < script.length) {
    const char = script[index]!;
    const next = script[index + 1];

    if (state === 'line-comment') {
      if (char === '\n' || char === '\r') state = 'normal';
      index += 1;
      continue;
    }
    if (state === 'block-comment') {
      if (char === '/' && next === '*') {
        blockDepth += 1;
        index += 2;
      } else if (char === '*' && next === '/') {
        blockDepth -= 1;
        index += 2;
        if (blockDepth === 0) state = 'normal';
      } else {
        index += 1;
      }
      continue;
    }
    if (state === 'single') {
      if (escapeString && char === '\\') {
        index += 2;
      } else if (char === "'" && next === "'") {
        index += 2;
      } else if (char === "'") {
        state = 'normal';
        escapeString = false;
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (state === 'double') {
      if (char === '"' && next === '"') index += 2;
      else if (char === '"') {
        state = 'normal';
        index += 1;
      } else index += 1;
      continue;
    }
    if (state === 'dollar') {
      if (script.startsWith(dollarTag, index)) {
        index += dollarTag.length;
        state = 'normal';
        dollarTag = '';
      } else index += 1;
      continue;
    }

    if (char === '-' && next === '-') {
      state = 'line-comment';
      index += 2;
    } else if (char === '/' && next === '*') {
      state = 'block-comment';
      blockDepth = 1;
      index += 2;
    } else if (char === "'") {
      const previous = script[index - 1]?.toLowerCase();
      const beforePrevious = script[index - 2];
      const boundary = beforePrevious === undefined || !/[a-z0-9_]/i.test(beforePrevious);
      const beforeU = script[index - 3];
      const uBoundary = beforeU === undefined || !/[a-z0-9_]/i.test(beforeU);
      const isEscapeString = previous === 'e' && boundary;
      const isUnicodeEscapeString = previous === '&' && beforePrevious?.toLowerCase() === 'u' && uBoundary;
      escapeString = isEscapeString || isUnicodeEscapeString;
      state = 'single';
      index += 1;
    } else if (char === '"') {
      state = 'double';
      index += 1;
    } else if (char === '$') {
      const match = script.slice(index).match(/^\$(?:[a-z_][a-z0-9_]*)?\$/i);
      if (match) {
        dollarTag = match[0];
        state = 'dollar';
        index += dollarTag.length;
      } else index += 1;
    } else if (char === ';') {
      pushStatement(index);
      index += 1;
      start = index;
    } else index += 1;
  }

  if (state === 'single' || state === 'double' || state === 'dollar' || state === 'block-comment') {
    throw new Error(`Unterminated SQL ${state} block`);
  }
  pushStatement(script.length);
  return statements;
}

async function withReliableScriptExecution<T extends ScriptExecutor>(queryable: T): Promise<T> {
  queryable.executeScript = async (script: string) => {
    for (const statement of splitSqlStatements(script)) {
      await queryable.executeRaw({ sql: statement, args: [], argTypes: [] });
    }
  };
  return queryable;
}

export function createPrismaPg(config: ConstructorParameters<typeof PrismaPg>[0]): PrismaPg {
  const adapter = new PrismaPg(config);
  const connect = adapter.connect.bind(adapter);
  const connectToShadowDb = adapter.connectToShadowDb.bind(adapter);
  adapter.connect = async () => withReliableScriptExecution(await connect());
  adapter.connectToShadowDb = async () => withReliableScriptExecution(await connectToShadowDb());
  return adapter;
}
