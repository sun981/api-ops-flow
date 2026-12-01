import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  resolveJsonTemplate,
  resolveTemplatePreservingType,
  resolveTemplateString,
  type DbConnectionEnvConfig,
  type DbDialect,
  type DbOperationConfig,
  type DbValueType,
} from '@api-ops/shared';

const IDENT_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_$]*$/;

export function quoteIdentifier(raw: string, dialect: DbDialect): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('SQL identifier cannot be empty');
  const parts = trimmed.split('.');
  return parts
    .map((seg) => {
      const s = seg.trim();
      if (!IDENT_SEGMENT_RE.test(s)) {
        throw new Error(
          `Invalid SQL identifier "${raw}". Only letters, digits, underscores, and schema.table notation are allowed.`
        );
      }
      if (dialect === 'mysql') return `\`${s}\``;
      if (dialect === 'mssql') return `[${s}]`;
      return `"${s}"`;
    })
    .join('.');
}

function makePlaceholder(index: number, dialect: DbDialect): string {
  if (dialect === 'postgres') return `$${index + 1}`;
  if (dialect === 'mssql') return `@p${index}`;
  return '?';
}

export function coerceDbValue(
  rawExpr: string,
  valueType: DbValueType,
  runtimeContext: Record<string, unknown>
): unknown {
  if (valueType === 'null') return null;

  if (valueType === 'string') {
    return resolveTemplateString(rawExpr, runtimeContext);
  }
  if (valueType === 'number') {
    const s = resolveTemplateString(rawExpr, runtimeContext).trim();
    if (!s) return null;
    const n = Number(s);
    if (Number.isNaN(n)) {
      throw new Error(`Cannot cast "${s}" to number`);
    }
    return n;
  }
  if (valueType === 'boolean') {
    const s = resolveTemplateString(rawExpr, runtimeContext).trim().toLowerCase();
    return ['true', '1', 'yes', 'y'].includes(s);
  }
  if (valueType === 'json') {
    const val = resolveJsonTemplate(rawExpr, runtimeContext);
    return val === undefined ? null : JSON.stringify(val);
  }

  // 'auto'
  const val = resolveTemplatePreservingType(rawExpr, runtimeContext);
  if (val === undefined) return null;
  if (val !== null && typeof val === 'object') {
    return JSON.stringify(val);
  }
  return val;
}

function sanitizeSqliteParam(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}

export interface BuiltQuery {
  sql: string;
  params: unknown[];
  table: string;
  returnsRows: boolean;
}

function buildOrderByClause(orderByRaw: string, dialect: DbDialect): string {
  const trimmed = orderByRaw.trim();
  if (!trimmed) return '';
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const safeParts = parts.map((part) => {
    const tokens = part.split(/\s+/);
    if (tokens.length === 0 || tokens.length > 2) {
      throw new Error(`Invalid ORDER BY clause "${part}". Expected "column [ASC|DESC]".`);
    }
    const col = quoteIdentifier(tokens[0], dialect);
    const dir = tokens[1] ? tokens[1].toUpperCase() : 'ASC';
    if (dir !== 'ASC' && dir !== 'DESC') {
      throw new Error(`Invalid ORDER BY direction "${tokens[1]}". Expected ASC or DESC.`);
    }
    return `${col} ${dir}`;
  });
  return ` ORDER BY ${safeParts.join(', ')}`;
}

/**
 * Finds the end index (exclusive, right after `}}`) of a `{{...}}` expression
 * starting at `startIdx`, safely ignoring `}` inside single/double-quoted strings.
 */
function findSqlTemplateEnd(raw: string, startIdx: number): number {
  let i = startIdx + 2;
  let quote: '"' | "'" | null = null;
  while (i < raw.length) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '}' && raw[i + 1] === '}') {
      return i + 2;
    }
    i += 1;
  }
  return -1;
}

function unescapeSqlLiteralPreservingTemplates(inner: string): { text: string; hasTemplate: boolean } {
  let out = '';
  let hasTemplate = false;
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '{' && inner[i + 1] === '{') {
      const end = findSqlTemplateEnd(inner, i);
      if (end !== -1) {
        hasTemplate = true;
        out += inner.slice(i, end);
        i = end;
        continue;
      }
    }
    if (inner[i] === "'" && inner[i + 1] === "'") {
      out += "'";
      i += 2;
      continue;
    }
    out += inner[i];
    i += 1;
  }
  return { text: out, hasTemplate };
}

function normalizeBoundTemplateValue(val: unknown): unknown {
  if (val === undefined) return null;
  if (val !== null && typeof val === 'object') {
    return JSON.stringify(val);
  }
  return val;
}

/**
 * Rewrites BOTH inline `{{expr}}` templates (unquoted or inside single-quoted string literals)
 * AND named `:paramName` placeholders in raw SQL into dialect-specific bound parameters
 * (`$1`, `?`, `@p0`), while skipping SQL comments, double-quoted identifiers, plain string
 * literals, and PostgreSQL `::type` casts.
 *
 * Inline `{{...}}` values are NEVER concatenated into the SQL text, eliminating syntax errors
 * on quotes (e.g. `O'Brien`) and preventing SQL injection / PROD confirmation bypass.
 */
export function rewriteRawSqlWithBindings(
  rawSql: string,
  paramMap: Map<string, unknown>,
  runtimeContext: Record<string, unknown>,
  dialect: DbDialect
): { sql: string; params: unknown[] } {
  const outParams: unknown[] = [];
  let result = '';
  let i = 0;

  while (i < rawSql.length) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    // SQL line comment: -- ... \n
    if (ch === '-' && next === '-') {
      const nl = rawSql.indexOf('\n', i + 2);
      const end = nl === -1 ? rawSql.length : nl + 1;
      result += rawSql.slice(i, end);
      i = end;
      continue;
    }

    // SQL block comment: /* ... */
    if (ch === '/' && next === '*') {
      const close = rawSql.indexOf('*/', i + 2);
      const end = close === -1 ? rawSql.length : close + 2;
      result += rawSql.slice(i, end);
      i = end;
      continue;
    }

    // Double-quoted SQL identifier: "..." (with "" escape)
    if (ch === '"') {
      let j = i + 1;
      while (j < rawSql.length) {
        if (rawSql[j] === '"') {
          if (rawSql[j + 1] === '"') {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      result += rawSql.slice(i, j);
      i = j;
      continue;
    }

    // Single-quoted SQL string literal: '...' (with '' escape)
    // If it contains {{...}}, bind the ENTIRE resolved string as a parameter!
    if (ch === "'") {
      let j = i + 1;
      let closed = false;
      while (j < rawSql.length) {
        if (rawSql[j] === '{' && rawSql[j + 1] === '{') {
          const tplEnd = findSqlTemplateEnd(rawSql, j);
          if (tplEnd !== -1) {
            j = tplEnd;
            continue;
          }
        }
        if (rawSql[j] === "'") {
          if (rawSql[j + 1] === "'") {
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        j += 1;
      }

      if (closed) {
        const inner = rawSql.slice(i + 1, j);
        const { text: unescaped, hasTemplate } = unescapeSqlLiteralPreservingTemplates(inner);
        if (hasTemplate) {
          const resolved = resolveTemplateString(unescaped, runtimeContext);
          const ph = makePlaceholder(outParams.length, dialect);
          outParams.push(resolved);
          result += ph;
        } else {
          result += rawSql.slice(i, j + 1);
        }
        i = j + 1;
        continue;
      }
      // Unterminated quote: emit literally
      result += ch;
      i += 1;
      continue;
    }

    // Unquoted {{expr}} -> bind directly as dialect parameter placeholder
    if (ch === '{' && next === '{') {
      const end = findSqlTemplateEnd(rawSql, i);
      if (end !== -1) {
        const fullExpr = rawSql.slice(i, end);
        const resolved = normalizeBoundTemplateValue(
          resolveTemplatePreservingType(fullExpr, runtimeContext)
        );
        const ph = makePlaceholder(outParams.length, dialect);
        outParams.push(resolved);
        result += ph;
        i = end;
        continue;
      }
    }

    // Named :paramName placeholder (skipping PostgreSQL ::type casts)
    if (ch === ':') {
      if (next === ':') {
        result += '::';
        i += 2;
        continue;
      }
      const match = /^:([a-zA-Z_][a-zA-Z0-9_]*)/.exec(rawSql.slice(i));
      if (match) {
        const paramName = match[1];
        if (paramMap.has(paramName)) {
          const ph = makePlaceholder(outParams.length, dialect);
          outParams.push(paramMap.get(paramName));
          result += ph;
          i += match[0].length;
          continue;
        }
      }
    }

    result += ch;
    i += 1;
  }

  return { sql: result, params: outParams };
}

/**
 * Rewrites named `:paramName` placeholders in raw SQL safely (skipping single-quoted strings
 * and PostgreSQL `::type` casts) into dialect-specific bound placeholders (`$1`, `?`, `@p0`).
 */
export function rewriteNamedRawSql(
  rawSql: string,
  paramMap: Map<string, unknown>,
  dialect: DbDialect
): { sql: string; params: unknown[] } {
  return rewriteRawSqlWithBindings(rawSql, paramMap, {}, dialect);
}

export function buildParameterizedSql(
  cfg: DbOperationConfig,
  dialect: DbDialect,
  runtimeContext: Record<string, unknown>
): BuiltQuery {
  const op = cfg.operation ?? 'select';

  if (op === 'raw_sql') {
    const rawSqlTemplate = (cfg.rawSql ?? '').trim();
    if (!rawSqlTemplate) {
      throw new Error('Raw SQL query cannot be empty');
    }
    const paramMap = new Map<string, unknown>();
    for (const p of cfg.rawParams ?? []) {
      const key = p.name.trim().replace(/^:/, '');
      if (!key) continue;
      paramMap.set(key, coerceDbValue(p.value, p.valueType ?? 'auto', runtimeContext));
    }
    const rewritten = rewriteRawSqlWithBindings(rawSqlTemplate, paramMap, runtimeContext, dialect);
    const returnsRows =
      /^\s*(SELECT|WITH|SHOW|EXPLAIN|DESCRIBE|DESC|PRAGMA)\b/i.test(rewritten.sql) ||
      /\bRETURNING\b/i.test(rewritten.sql) ||
      /\bOUTPUT\s+INSERTED\b/i.test(rewritten.sql);
    return {
      sql: rewritten.sql,
      params: rewritten.params,
      table: '(raw_sql)',
      returnsRows,
    };
  }

  const resolvedTable = resolveTemplateString(cfg.table ?? '', runtimeContext).trim();
  if (!resolvedTable) {
    throw new Error(`Table name is required for DB ${op.toUpperCase()} operation`);
  }
  const qTable = quoteIdentifier(resolvedTable, dialect);
  const params: unknown[] = [];

  const buildWhere = (): string => {
    const activeWheres = (cfg.where ?? []).filter((w) => w.column.trim());
    if (activeWheres.length === 0) return '';
    const clauses: string[] = [];
    for (const w of activeWheres) {
      const qCol = quoteIdentifier(w.column, dialect);
      if (w.operator === 'IS NULL' || w.operator === 'IS NOT NULL') {
        clauses.push(`${qCol} ${w.operator}`);
      } else if (w.operator === 'IN') {
        const resolved = resolveTemplatePreservingType(w.value, runtimeContext);
        const list = Array.isArray(resolved)
          ? resolved
          : String(resolved ?? '')
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
        if (list.length === 0) {
          clauses.push('1 = 0');
        } else {
          const phs = list.map((item) => {
            const ph = makePlaceholder(params.length, dialect);
            params.push(item);
            return ph;
          });
          clauses.push(`${qCol} IN (${phs.join(', ')})`);
        }
      } else {
        const val = coerceDbValue(w.value, w.valueType ?? 'auto', runtimeContext);
        const ph = makePlaceholder(params.length, dialect);
        params.push(val);
        clauses.push(`${qCol} ${w.operator} ${ph}`);
      }
    }
    return ` WHERE ${clauses.join(' AND ')}`;
  };

  if (op === 'select') {
    const rawCols = (cfg.selectColumns ?? '*').trim();
    const colsSql =
      !rawCols || rawCols === '*'
        ? '*'
        : rawCols
            .split(',')
            .map((c) => quoteIdentifier(c, dialect))
            .join(', ');
    const whereSql = buildWhere();
    const orderSql = buildOrderByClause(cfg.orderBy ?? '', dialect);
    const limit = Math.max(0, Math.min(10000, Number(cfg.limit ?? 100)));

    let sql: string;
    if (dialect === 'mssql') {
      const topSql = limit > 0 ? `TOP (${limit}) ` : '';
      sql = `SELECT ${topSql}${colsSql} FROM ${qTable}${whereSql}${orderSql}`;
    } else {
      const limitSql = limit > 0 ? ` LIMIT ${limit}` : '';
      sql = `SELECT ${colsSql} FROM ${qTable}${whereSql}${orderSql}${limitSql}`;
    }
    return { sql, params, table: resolvedTable, returnsRows: true };
  }

  if (op === 'insert') {
    const activeCols = (cfg.columns ?? []).filter((c) => c.column.trim());
    if (activeCols.length === 0) {
      throw new Error('INSERT requires at least one column/value pair');
    }
    const qCols = activeCols.map((c) => quoteIdentifier(c.column, dialect));
    const phs = activeCols.map((c) => {
      const val = coerceDbValue(c.value, c.valueType ?? 'auto', runtimeContext);
      const ph = makePlaceholder(params.length, dialect);
      params.push(val);
      return ph;
    });
    const useReturning = Boolean(cfg.returning);
    let sql: string;
    let returnsRows = false;
    if (useReturning && (dialect === 'postgres' || dialect === 'sqlite')) {
      sql = `INSERT INTO ${qTable} (${qCols.join(', ')}) VALUES (${phs.join(', ')}) RETURNING *`;
      returnsRows = true;
    } else if (useReturning && dialect === 'mssql') {
      sql = `INSERT INTO ${qTable} (${qCols.join(', ')}) OUTPUT INSERTED.* VALUES (${phs.join(', ')})`;
      returnsRows = true;
    } else {
      sql = `INSERT INTO ${qTable} (${qCols.join(', ')}) VALUES (${phs.join(', ')})`;
    }
    return { sql, params, table: resolvedTable, returnsRows };
  }

  if (op === 'update') {
    const activeCols = (cfg.columns ?? []).filter((c) => c.column.trim());
    if (activeCols.length === 0) {
      throw new Error('UPDATE requires at least one column/value pair');
    }
    const activeWheres = (cfg.where ?? []).filter((w) => w.column.trim());
    if (activeWheres.length === 0 && !cfg.allowBulkWithoutWhere) {
      throw new Error(
        'Safety guardrail: UPDATE requires at least one WHERE condition (enable "Allow Bulk Without WHERE" to override)'
      );
    }
    const setClauses = activeCols.map((c) => {
      const qCol = quoteIdentifier(c.column, dialect);
      const val = coerceDbValue(c.value, c.valueType ?? 'auto', runtimeContext);
      const ph = makePlaceholder(params.length, dialect);
      params.push(val);
      return `${qCol} = ${ph}`;
    });
    const whereSql = buildWhere();
    const useReturning = Boolean(cfg.returning);
    let sql = `UPDATE ${qTable} SET ${setClauses.join(', ')}${whereSql}`;
    let returnsRows = false;
    if (useReturning && (dialect === 'postgres' || dialect === 'sqlite')) {
      sql += ' RETURNING *';
      returnsRows = true;
    }
    return { sql, params, table: resolvedTable, returnsRows };
  }

  // delete
  const activeWheres = (cfg.where ?? []).filter((w) => w.column.trim());
  if (activeWheres.length === 0 && !cfg.allowBulkWithoutWhere) {
    throw new Error(
      'Safety guardrail: DELETE requires at least one WHERE condition (enable "Allow Bulk Without WHERE" to override)'
    );
  }
  const whereSql = buildWhere();
  const useReturning = Boolean(cfg.returning);
  let sql = `DELETE FROM ${qTable}${whereSql}`;
  let returnsRows = false;
  if (useReturning && (dialect === 'postgres' || dialect === 'sqlite')) {
    sql += ' RETURNING *';
    returnsRows = true;
  }
  return { sql, params, table: resolvedTable, returnsRows };
}

export interface DbQueryExecutionResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | number | null;
  durationMs: number;
}

export function resolveSqliteFilePath(dbPathInput: string, dataDir: string): string {
  const trimmed = dbPathInput.trim();
  if (!trimmed || trimmed === ':memory:') return ':memory:';
  if (path.isAbsolute(trimmed)) {
    fs.mkdirSync(path.dirname(trimmed), { recursive: true });
    return trimmed;
  }
  const resolved = path.resolve(dataDir, trimmed);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

export async function executeSqlAgainstDatabase(
  dbConfig: DbConnectionEnvConfig,
  sql: string,
  params: unknown[],
  options: {
    dataDir: string;
    timeoutMs?: number;
    returnsRows?: boolean;
    signal?: AbortSignal;
  }
): Promise<DbQueryExecutionResult> {
  if (options.signal?.aborted) {
    throw new Error('Execution stopped by user');
  }

  const dialect = dbConfig.dialect;
  const timeoutMs = options.timeoutMs ?? 15000;
  const started = Date.now();

  if (dialect === 'sqlite') {
    const filePath = resolveSqliteFilePath(dbConfig.database || 'demo-ops.db', options.dataDir);
    const db = new DatabaseSync(filePath);
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      const stmt = db.prepare(sql);
      const bound = params.map(sanitizeSqliteParam);
      const shouldReadRows =
        options.returnsRows ||
        /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql) ||
        /\bRETURNING\b/i.test(sql);

      if (shouldReadRows) {
        const rawRows = stmt.all(...bound) as Record<string, unknown>[];
        // Clone out of null-prototype SQLite row objects into plain JSON-safe objects
        const rows = rawRows.map((r) => ({ ...r }));
        const firstId =
          rows.length > 0 && (rows[0].id !== undefined || rows[0].ID !== undefined)
            ? (rows[0].id ?? rows[0].ID)
            : null;
        return {
          rows,
          rowCount: rows.length,
          affectedRows: rows.length,
          lastInsertId:
            typeof firstId === 'number' || typeof firstId === 'string' ? firstId : null,
          durationMs: Date.now() - started,
        };
      } else {
        const info = stmt.run(...bound);
        const changes = Number(info.changes ?? 0);
        const lastId =
          info.lastInsertRowid !== undefined && info.lastInsertRowid !== null
            ? Number(info.lastInsertRowid)
            : null;
        return {
          rows: [],
          rowCount: 0,
          affectedRows: changes,
          lastInsertId: lastId && lastId > 0 ? lastId : null,
          durationMs: Date.now() - started,
        };
      }
    } finally {
      db.close();
    }
  }

  if (dialect === 'postgres') {
    const pgMod = await import('pg');
    const ClientCtor = pgMod.Client ?? pgMod.default?.Client;
    const client = new ClientCtor(
      dbConfig.connectionString?.trim()
        ? {
            connectionString: dbConfig.connectionString.trim(),
            ssl: dbConfig.ssl ? { rejectUnauthorized: false } : undefined,
            connectionTimeoutMillis: Math.min(timeoutMs, 15000),
            query_timeout: timeoutMs,
          }
        : {
            host: dbConfig.host || 'localhost',
            port: dbConfig.port || 5432,
            database: dbConfig.database || 'postgres',
            user: dbConfig.username || undefined,
            password: dbConfig.password || undefined,
            ssl: dbConfig.ssl ? { rejectUnauthorized: false } : undefined,
            connectionTimeoutMillis: Math.min(timeoutMs, 15000),
            query_timeout: timeoutMs,
          }
    );
    await client.connect();
    try {
      const res = await client.query(sql, params);
      const rows = Array.isArray(res.rows) ? (res.rows as Record<string, unknown>[]) : [];
      const firstId = rows[0]?.id;
      return {
        rows,
        rowCount: rows.length,
        affectedRows: typeof res.rowCount === 'number' ? res.rowCount : rows.length,
        lastInsertId:
          typeof firstId === 'number' || typeof firstId === 'string' ? firstId : null,
        durationMs: Date.now() - started,
      };
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (dialect === 'mysql') {
    const mysql = await import('mysql2/promise');
    const conn = dbConfig.connectionString?.trim()
      ? await mysql.createConnection({
          uri: dbConfig.connectionString.trim(),
          connectTimeout: Math.min(timeoutMs, 15000),
          ssl: dbConfig.ssl ? { rejectUnauthorized: false } : undefined,
        })
      : await mysql.createConnection({
          host: dbConfig.host || 'localhost',
          port: dbConfig.port || 3306,
          database: dbConfig.database || undefined,
          user: dbConfig.username || undefined,
          password: dbConfig.password || undefined,
          connectTimeout: Math.min(timeoutMs, 15000),
          ssl: dbConfig.ssl ? { rejectUnauthorized: false } : undefined,
        });
    try {
      const mysqlParams = params.map((p) =>
        p === undefined ? null : typeof p === 'object' && p !== null ? JSON.stringify(p) : p
      ) as Array<string | number | boolean | null>;
      const [result] = await conn.execute({ sql, timeout: timeoutMs }, mysqlParams);
      if (Array.isArray(result)) {
        const rows = (result as Record<string, unknown>[]).map((r) => ({ ...r }));
        return {
          rows,
          rowCount: rows.length,
          affectedRows: rows.length,
          lastInsertId: null,
          durationMs: Date.now() - started,
        };
      }
      const header = result as { affectedRows?: number; insertId?: number };
      return {
        rows: [],
        rowCount: 0,
        affectedRows: Number(header.affectedRows ?? 0),
        lastInsertId: header.insertId && header.insertId > 0 ? header.insertId : null,
        durationMs: Date.now() - started,
      };
    } finally {
      await conn.end().catch(() => {});
    }
  }

  if (dialect === 'mssql') {
    const mssqlMod = await import('mssql');
    const sqlDriver = mssqlMod.default ?? mssqlMod;
    const pool = dbConfig.connectionString?.trim()
      ? new sqlDriver.ConnectionPool(dbConfig.connectionString.trim())
      : new sqlDriver.ConnectionPool({
          server: dbConfig.host || 'localhost',
          port: dbConfig.port || 1433,
          database: dbConfig.database || undefined,
          user: dbConfig.username || undefined,
          password: dbConfig.password || undefined,
          connectionTimeout: Math.min(timeoutMs, 15000),
          requestTimeout: timeoutMs,
          options: {
            encrypt: Boolean(dbConfig.ssl),
            trustServerCertificate: true,
          },
        });
    await pool.connect();
    try {
      const req = pool.request();
      params.forEach((val, idx) => {
        req.input(`p${idx}`, val);
      });
      const res = await req.query(sql);
      const rows = Array.isArray(res.recordset)
        ? (res.recordset as Record<string, unknown>[]).map((r) => ({ ...r }))
        : [];
      const affected = Array.isArray(res.rowsAffected)
        ? res.rowsAffected.reduce((a, b) => a + b, 0)
        : rows.length;
      const firstId = rows[0]?.id ?? rows[0]?.ID;
      return {
        rows,
        rowCount: rows.length,
        affectedRows: affected,
        lastInsertId:
          typeof firstId === 'number' || typeof firstId === 'string' ? firstId : null,
        durationMs: Date.now() - started,
      };
    } finally {
      await pool.close().catch(() => {});
    }
  }

  throw new Error(`Unsupported database dialect "${String(dialect)}"`);
}

export async function testDatabaseConnection(
  dbConfig: DbConnectionEnvConfig,
  dataDir: string
): Promise<{ ok: true; dialect: DbDialect; version: string; durationMs: number }> {
  const versionSql =
    dbConfig.dialect === 'sqlite'
      ? 'SELECT sqlite_version() AS version'
      : dbConfig.dialect === 'postgres'
        ? 'SELECT version() AS version'
        : dbConfig.dialect === 'mysql'
          ? 'SELECT VERSION() AS version'
          : 'SELECT @@VERSION AS version';

  const res = await executeSqlAgainstDatabase(dbConfig, versionSql, [], {
    dataDir,
    timeoutMs: 10000,
    returnsRows: true,
  });
  const verVal = res.rows[0] ? Object.values(res.rows[0])[0] : 'Connected';
  return {
    ok: true,
    dialect: dbConfig.dialect,
    version: String(verVal ?? 'Connected').split('\n')[0].slice(0, 120),
    durationMs: res.durationMs,
  };
}

export interface DbTableSchemaInfo {
  name: string;
  columns: Array<{
    name: string;
    type: string;
    nullable: boolean;
    isPrimaryKey: boolean;
  }>;
}

export async function introspectDatabaseSchema(
  dbConfig: DbConnectionEnvConfig,
  dataDir: string,
  tableNameFilter?: string
): Promise<{ dialect: DbDialect; tables: DbTableSchemaInfo[]; durationMs: number }> {
  const started = Date.now();
  const dialect = dbConfig.dialect;

  if (dialect === 'sqlite') {
    const tablesRes = await executeSqlAgainstDatabase(
      dbConfig,
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      [],
      { dataDir, returnsRows: true }
    );
    const tableNames = tablesRes.rows
      .map((r) => String(r.name ?? ''))
      .filter((n) => n && (!tableNameFilter || n.toLowerCase() === tableNameFilter.toLowerCase()))
      .slice(0, 40);

    const tables: DbTableSchemaInfo[] = [];
    for (const tName of tableNames) {
      try {
        const colRes = await executeSqlAgainstDatabase(
          dbConfig,
          `PRAGMA table_info(${quoteIdentifier(tName, 'sqlite')})`,
          [],
          { dataDir, returnsRows: true }
        );
        tables.push({
          name: tName,
          columns: colRes.rows.map((c) => ({
            name: String(c.name ?? ''),
            type: String(c.type ?? 'TEXT'),
            nullable: Number(c.notnull ?? 0) === 0,
            isPrimaryKey: Number(c.pk ?? 0) > 0,
          })),
        });
      } catch {
        tables.push({ name: tName, columns: [] });
      }
    }
    return { dialect, tables, durationMs: Date.now() - started };
  }

  if (dialect === 'postgres') {
    const tSql = tableNameFilter
      ? "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_name = $1 ORDER BY table_schema, table_name LIMIT 40"
      : "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name LIMIT 40";
    const tRes = await executeSqlAgainstDatabase(
      dbConfig,
      tSql,
      tableNameFilter ? [tableNameFilter] : [],
      { dataDir, returnsRows: true }
    );
    const tables: DbTableSchemaInfo[] = [];
    for (const row of tRes.rows) {
      const schemaName = String(row.table_schema ?? 'public');
      const tableName = String(row.table_name ?? '');
      const fullName = schemaName === 'public' ? tableName : `${schemaName}.${tableName}`;
      const colRes = await executeSqlAgainstDatabase(
        dbConfig,
        'SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position',
        [schemaName, tableName],
        { dataDir, returnsRows: true }
      );
      tables.push({
        name: fullName,
        columns: colRes.rows.map((c) => ({
          name: String(c.column_name ?? ''),
          type: String(c.data_type ?? 'text'),
          nullable: String(c.is_nullable ?? 'YES') === 'YES',
          isPrimaryKey: false,
        })),
      });
    }
    return { dialect, tables, durationMs: Date.now() - started };
  }

  if (dialect === 'mysql') {
    const tSql = tableNameFilter
      ? 'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? ORDER BY table_name LIMIT 40'
      : 'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name LIMIT 40';
    const tRes = await executeSqlAgainstDatabase(
      dbConfig,
      tSql,
      tableNameFilter ? [tableNameFilter] : [],
      { dataDir, returnsRows: true }
    );
    const tables: DbTableSchemaInfo[] = [];
    for (const row of tRes.rows) {
      const tableName = String(row.table_name ?? row.TABLE_NAME ?? '');
      const colRes = await executeSqlAgainstDatabase(
        dbConfig,
        'SELECT column_name, data_type, is_nullable, column_key FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position',
        [tableName],
        { dataDir, returnsRows: true }
      );
      tables.push({
        name: tableName,
        columns: colRes.rows.map((c) => ({
          name: String(c.column_name ?? c.COLUMN_NAME ?? ''),
          type: String(c.data_type ?? c.DATA_TYPE ?? 'varchar'),
          nullable: String(c.is_nullable ?? c.IS_NULLABLE ?? 'YES') === 'YES',
          isPrimaryKey: String(c.column_key ?? c.COLUMN_KEY ?? '') === 'PRI',
        })),
      });
    }
    return { dialect, tables, durationMs: Date.now() - started };
  }

  // mssql
  const tSql = tableNameFilter
    ? 'SELECT TOP (40) TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME = @p0 ORDER BY TABLE_SCHEMA, TABLE_NAME'
    : 'SELECT TOP (40) TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES ORDER BY TABLE_SCHEMA, TABLE_NAME';
  const tRes = await executeSqlAgainstDatabase(
    dbConfig,
    tSql,
    tableNameFilter ? [tableNameFilter] : [],
    { dataDir, returnsRows: true }
  );
  const tables: DbTableSchemaInfo[] = [];
  for (const row of tRes.rows) {
    const schemaName = String(row.TABLE_SCHEMA ?? 'dbo');
    const tableName = String(row.TABLE_NAME ?? '');
    const fullName = schemaName === 'dbo' ? tableName : `${schemaName}.${tableName}`;
    const colRes = await executeSqlAgainstDatabase(
      dbConfig,
      'SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @p0 AND TABLE_NAME = @p1 ORDER BY ORDINAL_POSITION',
      [schemaName, tableName],
      { dataDir, returnsRows: true }
    );
    tables.push({
      name: fullName,
      columns: colRes.rows.map((c) => ({
        name: String(c.COLUMN_NAME ?? ''),
        type: String(c.DATA_TYPE ?? 'nvarchar'),
        nullable: String(c.IS_NULLABLE ?? 'YES') === 'YES',
        isPrimaryKey: false,
      })),
    });
  }
  return { dialect, tables, durationMs: Date.now() - started };
}

/**
 * Ensures the bundled Demo SQLite database (`<dataDir>/demo-ops.db`) exists with
 * a sample `demo_customers` table so users can test DB nodes & DB Components immediately.
 */
export function ensureDemoSqliteDatabase(dataDir: string): string {
  const dbFile = path.resolve(dataDir, 'demo-ops.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS demo_customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL,
        department TEXT NOT NULL DEFAULT 'GENERAL',
        role TEXT NOT NULL DEFAULT 'MEMBER',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM demo_customers').get() as
      | { cnt?: number }
      | undefined;
    if (!countRow || Number(countRow.cnt ?? 0) === 0) {
      const insert = db.prepare(
        'INSERT INTO demo_customers (email, full_name, department, role, status) VALUES (?, ?, ?, ?, ?)'
      );
      insert.run('somchai.demo@company.co.th', 'สมชาย ใจดี', 'DEPT_IT', 'ADMIN', 'ACTIVE');
      insert.run('suda.demo@company.co.th', 'สุดา สุขใจ', 'DEPT_SALES', 'MEMBER', 'ACTIVE');
      insert.run('napa.demo@company.co.th', 'นภา สายลม', 'DEPT_HR', 'MANAGER', 'ACTIVE');
    }
  } finally {
    db.close();
  }
  return dbFile;
}
