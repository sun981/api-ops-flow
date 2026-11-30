import { spawn } from 'node:child_process';
import {
  computeSqlQueryDiagnostics,
  isValidSqlAlias,
  normalizeJoinKey,
  parseSqlOutputJsonValues,
  stripTrailingSemicolons,
  validateReadOnlySqlQuery,
  type SqlQueryConfig,
  type SqlQueryDialect,
  type SqlQueryPreviewResult,
  type SqlTableInput,
} from '@api-ops/shared';

const RESULT_MARKER = '__API_OPS_SQL_RESULT__:';
const MAX_OUTPUT_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_INPUT_ROWS = 250_000;
const SQLITE_MAX_PAGE_COUNT = 16384; // ~64 MB at default 4 KB page size

export interface SqlQueryRunInput {
  sql: string;
  tables: SqlTableInput[];
  dialect?: SqlQueryDialect;
  parseJsonColumns?: boolean;
  omitNullFields?: boolean;
  timeoutMs?: number;
  maxRows?: number;
  signal?: AbortSignal;
}

export interface SqlQueryRunResult {
  dialect: SqlQueryDialect;
  columns: string[];
  items: Record<string, unknown>[];
  rowCount: number;
  durationMs: number;
}

const SQL_WORKER_SCRIPT = `
const fs = require('node:fs');
const { DatabaseSync, constants } = require('node:sqlite');

function quoteIdent(ident) {
  return '"' + String(ident).replace(/"/g, '""') + '"';
}

function toSqliteBindValue(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

const FORBIDDEN_FUNCTIONS = new Set([
  'load_extension',
  'readfile',
  'writefile',
  'edit',
  'fts3_tokenizer',
  'sqlite_compileoption_get',
  'sqlite_compileoption_used',
]);

const FORBIDDEN_SYSTEM_TABLES = new Set([
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_master',
  'sqlite_temp_schema',
]);

function main() {
  const raw = fs.readFileSync(0, 'utf8');
  const payload = JSON.parse(raw);
  const sql = String(payload.sql || '');
  const tables = Array.isArray(payload.tables) ? payload.tables : [];
  const maxRows = Math.max(1, Math.min(50000, Number(payload.maxRows || 10000)));
  const maxPageCount = Math.max(512, Math.min(65536, Number(payload.maxPageCount || ${SQLITE_MAX_PAGE_COUNT})));

  let db;
  try {
    db = new DatabaseSync(':memory:', { allowExtension: false, defensive: true });
    db.exec(
      'PRAGMA trusted_schema = OFF; ' +
      'PRAGMA temp_store = MEMORY; ' +
      'PRAGMA max_page_count = ' + maxPageCount + ';'
    );

    // Load only the explicitly wired input tables into isolated :memory: SQLite
    for (const tbl of tables) {
      const alias = String(tbl.alias || '');
      const declaredCols = Array.isArray(tbl.columns) ? tbl.columns.map(String) : [];
      const rows = Array.isArray(tbl.rows) ? tbl.rows : [];

      const colSet = new Set();
      for (const c of declaredCols) {
        if (c && c.trim()) colSet.add(c);
      }
      for (let i = 0; i < Math.min(rows.length, 200); i++) {
        const r = rows[i];
        if (r && typeof r === 'object' && !Array.isArray(r)) {
          for (const k of Object.keys(r)) {
            if (k && k.trim()) colSet.add(k);
          }
        }
      }

      const cols = Array.from(colSet);
      const effectiveCols = cols.length > 0 ? cols : ['_empty'];
      const colDefs = effectiveCols.map((c) => quoteIdent(c)).join(', ');
      db.exec('CREATE TABLE ' + quoteIdent(alias) + ' (' + colDefs + ');');

      if (rows.length > 0 && cols.length > 0) {
        const placeholders = cols.map(() => '?').join(', ');
        const insertSql =
          'INSERT INTO ' +
          quoteIdent(alias) +
          ' (' +
          cols.map((c) => quoteIdent(c)).join(', ') +
          ') VALUES (' +
          placeholders +
          ')';
        const insertStmt = db.prepare(insertSql);
        db.exec('BEGIN');
        try {
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i] && typeof rows[i] === 'object' ? rows[i] : {};
            const vals = cols.map((c) => toSqliteBindValue(r[c]));
            insertStmt.run(...vals);
          }
          db.exec('COMMIT');
        } catch (insertErr) {
          try { db.exec('ROLLBACK'); } catch {}
          throw insertErr;
        }
      }
    }

    // Lock down the in-memory database strictly to read-only queries BEFORE preparing user SQL
    db.exec('PRAGMA query_only = ON;');

    db.setAuthorizer((action, arg1, arg2, dbName) => {
      if (action === constants.SQLITE_SELECT) return constants.SQLITE_OK;
      if (action === constants.SQLITE_RECURSIVE) return constants.SQLITE_OK;
      if (action === constants.SQLITE_FUNCTION) {
        const fn = String(arg2 || '').toLowerCase();
        if (FORBIDDEN_FUNCTIONS.has(fn)) return constants.SQLITE_DENY;
        return constants.SQLITE_OK;
      }
      if (action === constants.SQLITE_READ) {
        if (dbName && dbName !== 'main') return constants.SQLITE_DENY;
        const tblName = String(arg1 || '').toLowerCase();
        if (FORBIDDEN_SYSTEM_TABLES.has(tblName)) return constants.SQLITE_DENY;
        return constants.SQLITE_OK;
      }
      return constants.SQLITE_DENY;
    });

    const stmt = db.prepare(sql);
    const colMeta = stmt.columns();
    const columns = colMeta.map((c) => c.name);
    const outRows = [];

    for (const rawRow of stmt.iterate()) {
      if (outRows.length >= maxRows) {
        throw new Error(
          'SQL query exceeded maximum output row limit (' +
            maxRows +
            ' rows). Pre-aggregate child tables in a CTE before LEFT JOINing or add a LIMIT clause.'
        );
      }
      const clean = {};
      for (const key of Object.keys(rawRow)) {
        const v = rawRow[key];
        if (v instanceof Uint8Array) {
          clean[key] = Buffer.from(v).toString('base64');
        } else {
          clean[key] = v;
        }
      }
      outRows.push(clean);
    }

    db.close();
    process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: true, columns, rows: outRows }));
  } catch (err) {
    try { if (db) db.close(); } catch {}
    const message = err && err.message ? String(err.message) : String(err);
    process.stdout.write('${RESULT_MARKER}' + JSON.stringify({ ok: false, error: message }));
  }
}

main();
`;

export async function runSandboxedSqlQuery(input: SqlQueryRunInput): Promise<SqlQueryRunResult> {
  const dialect: SqlQueryDialect = input.dialect ?? 'sqlite';
  const validation = validateReadOnlySqlQuery(input.sql);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid SQL query');
  }

  const seenAliases = new Set<string>();
  let totalInputRows = 0;
  for (const tbl of input.tables) {
    const aliasCheck = isValidSqlAlias(tbl.alias);
    if (!aliasCheck.valid) {
      throw new Error(`Invalid table alias "${tbl.alias}": ${aliasCheck.reason}`);
    }
    const key = tbl.alias.trim().toLowerCase();
    if (seenAliases.has(key)) {
      throw new Error(`Duplicate table alias "${tbl.alias}". Each input table must have a unique SQL alias.`);
    }
    seenAliases.add(key);
    totalInputRows += tbl.rows.length;
  }

  if (totalInputRows > MAX_TOTAL_INPUT_ROWS) {
    throw new Error(
      `Total input rows across connected tables (${totalInputRows.toLocaleString()}) exceeds sandbox limit (${MAX_TOTAL_INPUT_ROWS.toLocaleString()} rows)`
    );
  }

  const cleanSql = stripTrailingSemicolons(input.sql);
  const timeoutMs = Math.min(30000, Math.max(500, input.timeoutMs ?? 5000));
  const maxRows = Math.min(50000, Math.max(1, input.maxRows ?? 10000));
  const started = Date.now();

  const rawResult = await new Promise<{ columns: string[]; rows: Record<string, unknown>[] }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--max-old-space-size=256', '-e', SQL_WORKER_SCRIPT],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            NODE_NO_WARNINGS: '1',
            TZ: process.env.TZ ?? 'UTC',
          },
          windowsHide: true,
        }
      );

      let stdout = '';
      let stderr = '';
      let settled = false;

      const finishErr = (msg: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        reject(new Error(msg));
      };

      const finishOk = (res: { columns: string[]; rows: Record<string, unknown>[] }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        resolve(res);
      };

      const onAbort = () => {
        child.kill();
        finishErr('SQL query execution stopped by user');
      };

      if (input.signal) {
        if (input.signal.aborted) {
          child.kill();
          return finishErr('SQL query execution stopped by user');
        }
        input.signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        child.kill();
        finishErr(`SQL query timed out after ${timeoutMs}ms`);
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > MAX_OUTPUT_BYTES) {
          child.kill();
          finishErr('SQL query output exceeded maximum size limit (15 MB)');
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        finishErr(`Failed to start isolated SQL worker: ${err.message}`);
      });

      child.on('close', (exitCode) => {
        if (settled) return;
        const markerIdx = stdout.lastIndexOf(RESULT_MARKER);
        if (markerIdx === -1) {
          const detail = stderr.trim() || stdout.trim() || `Worker exited with code ${exitCode}`;
          return finishErr(`SQL sandbox execution failed: ${detail}`);
        }

        const jsonStr = stdout.slice(markerIdx + RESULT_MARKER.length).trim();
        try {
          const parsed = JSON.parse(jsonStr) as {
            ok: boolean;
            columns?: string[];
            rows?: Record<string, unknown>[];
            error?: string;
          };
          if (!parsed.ok) {
            return finishErr(parsed.error || 'SQL query execution failed');
          }
          return finishOk({
            columns: parsed.columns ?? [],
            rows: parsed.rows ?? [],
          });
        } catch (parseErr) {
          return finishErr(
            `Failed to parse SQL worker output: ${
              parseErr instanceof Error ? parseErr.message : String(parseErr)
            }`
          );
        }
      });

      const stdinPayload = JSON.stringify({
        sql: cleanSql,
        tables: input.tables.map((t) => ({
          alias: t.alias.trim(),
          columns: t.columns,
          rows: t.rows,
        })),
        maxRows,
        maxPageCount: SQLITE_MAX_PAGE_COUNT,
      });

      child.stdin.write(stdinPayload, 'utf8');
      child.stdin.end();
    }
  );

  const items = parseSqlOutputJsonValues(rawResult.rows, {
    parseJsonColumns: input.parseJsonColumns !== false,
    omitNullFields: Boolean(input.omitNullFields),
  });

  return {
    dialect,
    columns: rawResult.columns,
    items,
    rowCount: items.length,
    durationMs: Date.now() - started,
  };
}

export async function runSqlQueryPreview(params: {
  config: SqlQueryConfig;
  tables: SqlTableInput[];
  referenceId?: string | null;
  limit?: number;
  signal?: AbortSignal;
}): Promise<SqlQueryPreviewResult> {
  const { config, tables, signal } = params;
  const runRes = await runSandboxedSqlQuery({
    sql: config.sql,
    tables,
    dialect: config.dialect,
    parseJsonColumns: config.parseJsonColumns,
    omitNullFields: config.omitNullFields,
    timeoutMs: config.timeoutMs,
    maxRows: config.maxRows,
    signal,
  });

  const { diagnostics, fatalKeyErrors } = computeSqlQueryDiagnostics(tables, config, runRes.items);

  // Collect available Reference IDs from output rows (or primary table) for selector dropdown
  const availableRefIds: string[] = [];
  const seenRefs = new Set<string>();
  const outKeyCol = diagnostics.outputKeyColumn;
  if (outKeyCol) {
    for (const row of runRes.items) {
      const k = normalizeJoinKey(row[outKeyCol]);
      if (k && !seenRefs.has(k)) {
        seenRefs.add(k);
        availableRefIds.push(k);
      }
    }
  } else if (diagnostics.primaryKeyColumn && diagnostics.primaryPortId) {
    const primaryTbl = tables.find((t) => t.portId === diagnostics.primaryPortId);
    if (primaryTbl) {
      for (const row of primaryTbl.rows) {
        const k = normalizeJoinKey(row[diagnostics.primaryKeyColumn]);
        if (k && !seenRefs.has(k)) {
          seenRefs.add(k);
          availableRefIds.push(k);
        }
      }
    }
  }

  const requestedRef =
    params.referenceId && params.referenceId.trim() !== ''
      ? normalizeJoinKey(params.referenceId)
      : null;
  const limit = Math.min(200, Math.max(1, params.limit ?? 50));

  let previewItems = runRes.items;
  if (requestedRef) {
    if (outKeyCol) {
      previewItems = runRes.items.filter((row) => normalizeJoinKey(row[outKeyCol]) === requestedRef);
    } else {
      previewItems = runRes.items.filter((row) =>
        Object.values(row).some(
          (v) => (typeof v === 'string' || typeof v === 'number') && normalizeJoinKey(v) === requestedRef
        )
      );
    }
  } else {
    previewItems = runRes.items.slice(0, limit);
  }

  return {
    ok: true,
    dialect: runRes.dialect,
    columns: runRes.columns,
    items: previewItems,
    totalCount: runRes.items.length,
    availableReferenceIds: availableRefIds.slice(0, 500),
    filteredReferenceId: requestedRef,
    durationMs: runRes.durationMs,
    diagnostics,
    fatalKeyErrors,
  };
}
