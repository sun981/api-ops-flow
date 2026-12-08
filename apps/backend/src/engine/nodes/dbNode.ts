import {
  DbOperationConfigSchema,
  isMutatingDbSql,
  type DbDialect,
  type DbOperationConfig,
  type DbOperationType,
  type EnvType,
  type ExecutionStepLog,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../../db/index.js';
import { resolveDbConnectionForExecution } from '../../services/connectionService.js';
import { buildParameterizedSql, executeSqlAgainstDatabase } from '../../services/dbDriverService.js';

/**
 * `db_operation` node handler (Issue #10 PR 3): parameterized SQL against the resolved
 * DB connection, PROD mutation defense-in-depth, dry-run preview and step-log mapping.
 * This module must never import from `executor.ts`.
 */

export interface DbOperationExecOutput {
  ok: boolean;
  operation: DbOperationType;
  dialect: DbDialect;
  table: string;
  sql: string;
  params: unknown[];
  rows: Record<string, unknown>[];
  items: Record<string, unknown>[];
  item: Record<string, unknown> | null;
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | number | null;
  durationMs: number;
  error: string | null;
  _dryRun?: boolean;
}

export async function executeDbOperationNode(
  ctx: DbContext,
  node: WorkflowNode,
  env: EnvType,
  runtimeContext: Record<string, unknown>,
  signal: AbortSignal,
  dryRun = false,
  confirmProd = false
): Promise<DbOperationExecOutput> {
  const cfg: DbOperationConfig = DbOperationConfigSchema.parse(node.data.config);
  const started = Date.now();
  let dialect: DbDialect = 'sqlite';
  let table = cfg.table || '';
  let sql = '';
  let params: unknown[] = [];

  try {
    const { dbConfig } = await resolveDbConnectionForExecution(ctx, cfg.connectionId, env);
    dialect = dbConfig.dialect;
    const built = buildParameterizedSql(cfg, dialect, runtimeContext);
    table = built.table;
    sql = built.sql;
    params = built.params;

    // Defense-in-depth: verify resolved SQL cannot mutate PROD without explicit confirmation
    if (
      env === 'PROD' &&
      !confirmProd &&
      !dryRun &&
      (cfg.operation !== 'select' && (cfg.operation !== 'raw_sql' || isMutatingDbSql(sql)))
    ) {
      throw new Error('Production DB mutation requires explicit confirmation');
    }

    if (dryRun) {
      return {
        ok: true,
        operation: cfg.operation,
        dialect,
        table,
        sql,
        params,
        rows: [],
        items: [],
        item: null,
        rowCount: 0,
        affectedRows: 0,
        lastInsertId: null,
        durationMs: 0,
        error: null,
        _dryRun: true,
      };
    }

    const res = await executeSqlAgainstDatabase(dbConfig, sql, params, {
      dataDir: ctx.dataDir,
      timeoutMs: cfg.timeoutMs,
      returnsRows: built.returnsRows,
      signal,
    });

    return {
      ok: true,
      operation: cfg.operation,
      dialect,
      table,
      sql,
      params,
      rows: res.rows,
      items: res.rows,
      item: res.rows[0] ?? null,
      rowCount: res.rowCount,
      affectedRows: res.affectedRows,
      lastInsertId: res.lastInsertId,
      durationMs: res.durationMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      operation: cfg.operation,
      dialect,
      table,
      sql,
      params,
      rows: [],
      items: [],
      item: null,
      rowCount: 0,
      affectedRows: 0,
      lastInsertId: null,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function dbOutToStepLog(
  node: WorkflowNode,
  dbOut: DbOperationExecOutput,
  componentPath?: string
): ExecutionStepLog {
  return {
    nodeId: node.id,
    nodeLabel: componentPath ? `${componentPath} › ${node.data.label}` : node.data.label,
    nodeType: 'db_operation',
    ok: dbOut.ok,
    httpMethod: `DB ${dbOut.operation.toUpperCase()}`,
    requestUrl: `${dbOut.dialect}://${dbOut.table}`,
    maskedHeaders: null,
    requestBody: { sql: dbOut.sql, params: dbOut.params },
    httpStatus: dbOut.ok ? 200 : 500,
    responseBody: {
      rowCount: dbOut.rowCount,
      affectedRows: dbOut.affectedRows,
      lastInsertId: dbOut.lastInsertId,
      rows: dbOut.rows.slice(0, 20),
      ...(dbOut._dryRun ? { _dryRun: true } : {}),
    },
    errorMessage: dbOut.error,
    durationMs: dbOut.durationMs,
    dbDialect: dbOut.dialect,
    dbOperation: dbOut.operation,
    dbTable: dbOut.table,
    sql: dbOut.sql,
    affectedRows: dbOut.affectedRows,
    componentPath: componentPath ?? null,
  };
}
