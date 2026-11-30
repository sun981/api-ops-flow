import {
  normalizeJoinKey,
  type MultiTableKeyIssue,
  type MultiTableOrphanRow,
  type MultiTableParentWithoutChildren,
} from './fieldMapperEngine.js';
import type { SqlQueryConfig, SqlQueryDialect } from './types.js';

export interface SqlTableInput {
  portId: string;
  alias: string;
  label: string;
  columns: string[];
  rows: Record<string, unknown>[];
  joinKeyColumn?: string;
}

export interface SqlQueryTableStat {
  portId: string;
  alias: string;
  label: string;
  isPrimary: boolean;
  joinKeyColumn: string | null;
  totalRows: number;
  matchedRows: number;
  orphanRows: number;
  parentsWithMatches: number;
  parentsWithoutMatches: number;
}

export interface SqlQueryDiagnostics {
  dialect: SqlQueryDialect;
  tableCount: number;
  primaryPortId: string | null;
  primaryAlias: string | null;
  primaryKeyColumn: string | null;
  outputKeyColumn: string | null;
  primaryRowCount: number;
  payloadCount: number;
  emptyPrimaryKeys: MultiTableKeyIssue[];
  duplicatePrimaryKeys: MultiTableKeyIssue[];
  duplicateOutputKeys: MultiTableKeyIssue[];
  orphanChildRows: MultiTableOrphanRow[];
  parentsWithoutChildren: MultiTableParentWithoutChildren[];
  tableStats: SqlQueryTableStat[];
}

export interface SqlQueryPreviewResult {
  ok: true;
  dialect: SqlQueryDialect;
  columns: string[];
  items: Record<string, unknown>[];
  totalCount: number;
  availableReferenceIds: string[];
  filteredReferenceId: string | null;
  durationMs: number;
  diagnostics: SqlQueryDiagnostics;
  fatalKeyErrors: string[];
}

const FORBIDDEN_TOP_KEYWORDS = new Set([
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'VACUUM',
  'REINDEX',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'EXPLAIN',
  'LOAD_EXTENSION',
]);

const FORBIDDEN_SYSTEM_TABLES = new Set([
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_master',
  'sqlite_temp_schema',
]);

const ALLOWED_LEADING_KEYWORDS = new Set(['SELECT', 'WITH', 'VALUES']);

function normalizeColCompare(name: string): string {
  return name.toLowerCase().replace(/[\s_\-./()]+/g, '').trim();
}

export function isValidSqlAlias(alias: string): { valid: boolean; reason?: string } {
  const trimmed = alias.trim();
  if (!trimmed) return { valid: false, reason: 'Table alias cannot be empty' };
  if (trimmed.length > 64) {
    return { valid: false, reason: 'Table alias must be 64 characters or fewer' };
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    return {
      valid: false,
      reason: 'Table alias must start with a letter/underscore and contain only letters, digits, and underscores',
    };
  }
  if (trimmed.toLowerCase().startsWith('sqlite_')) {
    return { valid: false, reason: 'Table alias cannot start with reserved prefix "sqlite_"' };
  }
  return { valid: true };
}

export function sanitizeSqlAlias(raw: string, existingAliases?: Iterable<string>): string {
  const stripped = raw
    .trim()
    .replace(/\.(csv|tsv|xlsx|xls|json)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');

  let base = stripped || 'table';
  if (/^[0-9]/.test(base) || base.startsWith('sqlite_')) {
    base = `t_${base}`;
  }
  base = base.slice(0, 56);

  const taken = new Set<string>();
  if (existingAliases) {
    for (const a of existingAliases) {
      taken.add(a.toLowerCase());
    }
  }
  if (!taken.has(base)) return base;

  let idx = 2;
  while (taken.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

interface SqlToken {
  kind: 'word' | 'quoted' | 'punct';
  value: string;
}

function tokenizeSqlForValidation(sql: string): { tokens: SqlToken[]; error?: string } {
  const tokens: SqlToken[] = [];
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { tokens, error: 'Unterminated block comment /* ... */ in SQL query' };
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { tokens, error: 'Unterminated string literal in SQL query' };
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      i += 1;
      let buf = '';
      let closed = false;
      while (i < len) {
        if (sql[i] === '"') {
          if (i + 1 < len && sql[i + 1] === '"') {
            buf += '"';
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        buf += sql[i];
        i += 1;
      }
      if (!closed) return { tokens, error: 'Unterminated double-quoted identifier in SQL query' };
      tokens.push({ kind: 'quoted', value: buf });
      continue;
    }

    // Backtick-quoted identifier
    if (ch === '`') {
      i += 1;
      let buf = '';
      let closed = false;
      while (i < len) {
        if (sql[i] === '`') {
          if (i + 1 < len && sql[i + 1] === '`') {
            buf += '`';
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        buf += sql[i];
        i += 1;
      }
      if (!closed) return { tokens, error: 'Unterminated backtick identifier in SQL query' };
      tokens.push({ kind: 'quoted', value: buf });
      continue;
    }

    // Bracket-quoted identifier [col]
    if (ch === '[') {
      i += 1;
      let buf = '';
      let closed = false;
      while (i < len) {
        if (sql[i] === ']') {
          i += 1;
          closed = true;
          break;
        }
        buf += sql[i];
        i += 1;
      }
      if (!closed) return { tokens, error: 'Unterminated bracket identifier in SQL query' };
      tokens.push({ kind: 'quoted', value: buf });
      continue;
    }

    // Semicolon / parentheses / punctuation
    if (ch === ';' || ch === '(' || ch === ')' || ch === ',' || ch === '.') {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      let start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(sql[i])) i += 1;
      tokens.push({ kind: 'word', value: sql.slice(start, i) });
      continue;
    }

    // Skip numbers and operators
    i += 1;
  }

  return { tokens };
}

/**
 * Validates that a SQL query is strictly a single read-only SELECT / WITH / VALUES statement
 * with no DDL/DML/PRAGMA/ATTACH/system-table access.
 */
export function validateReadOnlySqlQuery(sql: string): { valid: boolean; error?: string } {
  const raw = sql.trim();
  if (!raw) {
    return { valid: false, error: 'SQL query cannot be empty' };
  }

  const { tokens, error } = tokenizeSqlForValidation(raw);
  if (error) return { valid: false, error };
  if (tokens.length === 0) {
    return { valid: false, error: 'SQL query contains no executable statement' };
  }

  // Reject multi-statement queries (only allow optional trailing semicolon(s) at the very end)
  let seenSemi = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'punct' && t.value === ';') {
      seenSemi = true;
      continue;
    }
    if (seenSemi) {
      return {
        valid: false,
        error: 'Multiple SQL statements are not allowed; provide a single read-only SELECT / WITH query',
      };
    }
  }

  // Determine first keyword (skipping leading open parens for parenthesized SELECT)
  let firstIdx = 0;
  while (firstIdx < tokens.length && tokens[firstIdx].kind === 'punct' && tokens[firstIdx].value === '(') {
    firstIdx += 1;
  }
  const firstTok = tokens[firstIdx];
  if (!firstTok || firstTok.kind !== 'word' || !ALLOWED_LEADING_KEYWORDS.has(firstTok.value.toUpperCase())) {
    return {
      valid: false,
      error: `Only read-only SELECT / WITH queries are allowed (got "${firstTok?.value ?? ''}")`,
    };
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];

    if (t.kind === 'quoted') {
      if (FORBIDDEN_SYSTEM_TABLES.has(t.value.toLowerCase())) {
        return {
          valid: false,
          error: `Access to internal SQLite catalog "${t.value}" is prohibited`,
        };
      }
      continue;
    }

    if (t.kind !== 'word') continue;
    const upper = t.value.toUpperCase();
    const lower = t.value.toLowerCase();

    if (FORBIDDEN_SYSTEM_TABLES.has(lower)) {
      return {
        valid: false,
        error: `Access to internal SQLite catalog "${t.value}" is prohibited`,
      };
    }

    if (FORBIDDEN_TOP_KEYWORDS.has(upper)) {
      return {
        valid: false,
        error: `Statement/keyword "${upper}" is prohibited in read-only SQL Query sandbox`,
      };
    }

    // Allow scalar REPLACE(x, a, b) function, but strictly block REPLACE INTO
    if (upper === 'REPLACE' && next && next.kind === 'word' && next.value.toUpperCase() === 'INTO') {
      return {
        valid: false,
        error: 'Statement "REPLACE INTO" is prohibited in read-only SQL Query sandbox',
      };
    }
  }

  return { valid: true };
}

/**
 * Strips trailing semicolons cleanly after validation.
 */
export function stripTrailingSemicolons(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '').trim();
}

/**
 * Safely parses JSON array (`[...]`) and plain JSON object (`{...}`) string values
 * returned by SQLite JSON functions (`json_group_array`, `json_object`, `json`)
 * into real JavaScript arrays/objects without ever touching primitives like `"00127"`.
 */
export function parseSqlOutputJsonValues(
  rows: Record<string, unknown>[],
  options?: { parseJsonColumns?: boolean; omitNullFields?: boolean }
): Record<string, unknown>[] {
  const parseJson = options?.parseJsonColumns !== false;
  const omitNull = Boolean(options?.omitNullFields);

  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, rawVal] of Object.entries(row)) {
      if (rawVal === null || rawVal === undefined) {
        if (!omitNull) {
          out[k] = rawVal ?? null;
        }
        continue;
      }

      if (parseJson && typeof rawVal === 'string') {
        const trimmed = rawVal.trim();
        if (
          (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
          (trimmed.startsWith('{') && trimmed.endsWith('}'))
        ) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed) || (typeof parsed === 'object' && parsed !== null)) {
              out[k] = parsed;
              continue;
            }
          } catch {
            // Keep literal string if not valid JSON
          }
        }
      }

      out[k] = rawVal;
    }
    return out;
  });
}

function findMatchingColumn(columns: string[], targetKey: string): string | null {
  if (!targetKey.trim()) return null;
  const exact = columns.find((c) => c === targetKey);
  if (exact) return exact;
  const ci = columns.find((c) => c.toLowerCase() === targetKey.toLowerCase());
  if (ci) return ci;
  const normTarget = normalizeColCompare(targetKey);
  const norm = columns.find((c) => normalizeColCompare(c) === normTarget);
  return norm ?? null;
}

/**
 * Computes consistent Reference ID / Primary Key / Duplicate Output / Orphan Child diagnostics
 * for SQL Query inputs and outputs using the exact same text-key rules as Field Mapper
 * (preserving leading zeros like "00127").
 */
export function computeSqlQueryDiagnostics(
  tables: SqlTableInput[],
  config: Pick<
    SqlQueryConfig,
    'dialect' | 'primaryPortId' | 'primaryKeyColumn' | 'outputKeyColumn' | 'inputPorts'
  >,
  outputRows: Record<string, unknown>[]
): { diagnostics: SqlQueryDiagnostics; fatalKeyErrors: string[] } {
  const primaryTable =
    (config.primaryPortId ? tables.find((t) => t.portId === config.primaryPortId) : undefined) ??
    tables[0] ??
    null;

  const primaryKeyColumn = config.primaryKeyColumn?.trim() || null;
  const emptyPrimaryKeys: MultiTableKeyIssue[] = [];
  const duplicatePrimaryKeys: MultiTableKeyIssue[] = [];
  const duplicateOutputKeys: MultiTableKeyIssue[] = [];
  const orphanChildRows: MultiTableOrphanRow[] = [];
  const parentsWithoutChildren: MultiTableParentWithoutChildren[] = [];
  const tableStats: SqlQueryTableStat[] = [];
  const fatalKeyErrors: string[] = [];

  const primaryKeySet = new Set<string>();
  const primaryKeyEntries: Array<{ rowIndex: number; key: string; row: Record<string, unknown> }> = [];

  if (primaryTable && primaryKeyColumn) {
    const firstSeenByKey = new Map<string, number>();
    primaryTable.rows.forEach((row, rowIndex) => {
      const key = normalizeJoinKey(row[primaryKeyColumn]);
      if (!key) {
        emptyPrimaryKeys.push({
          rowIndex,
          key: '',
          reason: 'empty_primary_key',
          row,
        });
        fatalKeyErrors.push(
          `Primary table "${primaryTable.alias}" row ${rowIndex + 1}: key column "${primaryKeyColumn}" is empty`
        );
        return;
      }
      const prevIdx = firstSeenByKey.get(key);
      if (prevIdx !== undefined) {
        duplicatePrimaryKeys.push({
          rowIndex,
          key,
          reason: 'duplicate_primary_key',
          firstSeenRowIndex: prevIdx,
          row,
        });
        fatalKeyErrors.push(
          `Primary table "${primaryTable.alias}" row ${rowIndex + 1}: duplicate primary key "${key}" (first seen at row ${prevIdx + 1})`
        );
        return;
      }
      firstSeenByKey.set(key, rowIndex);
      primaryKeySet.add(key);
      primaryKeyEntries.push({ rowIndex, key, row });
    });
  }

  // Output key detection + duplicate output key check (catches Cartesian JOIN fan-out bugs!)
  const outputCols =
    outputRows.length > 0 ? Array.from(new Set(outputRows.slice(0, 10).flatMap((r) => Object.keys(r)))) : [];
  const configuredOutKey = config.outputKeyColumn?.trim() || '';
  const resolvedOutputKeyColumn =
    (configuredOutKey && findMatchingColumn(outputCols, configuredOutKey)) ||
    (primaryKeyColumn ? findMatchingColumn(outputCols, primaryKeyColumn) : null) ||
    null;

  if (resolvedOutputKeyColumn) {
    const seenOut = new Map<string, number>();
    outputRows.forEach((row, rowIndex) => {
      const key = normalizeJoinKey(row[resolvedOutputKeyColumn]);
      if (!key) return;
      const firstIdx = seenOut.get(key);
      if (firstIdx !== undefined) {
        duplicateOutputKeys.push({
          rowIndex,
          key,
          reason: 'duplicate_primary_key',
          firstSeenRowIndex: firstIdx,
          row,
        });
      } else {
        seenOut.set(key, rowIndex);
      }
    });
  }

  // Per-table stats & orphan child rows check
  for (const tbl of tables) {
    const isPrimary = primaryTable?.portId === tbl.portId;
    if (isPrimary) {
      tableStats.push({
        portId: tbl.portId,
        alias: tbl.alias,
        label: tbl.label || tbl.alias,
        isPrimary: true,
        joinKeyColumn: primaryKeyColumn,
        totalRows: tbl.rows.length,
        matchedRows: tbl.rows.length - emptyPrimaryKeys.length,
        orphanRows: 0,
        parentsWithMatches: primaryKeyEntries.length,
        parentsWithoutMatches: 0,
      });
      continue;
    }

    const portMeta = (config.inputPorts ?? []).find((p) => p.id === tbl.portId);
    const explicitChildKey = (tbl.joinKeyColumn || portMeta?.joinKeyColumn || '').trim();
    const resolvedChildKey =
      (explicitChildKey && (tbl.columns.includes(explicitChildKey) ? explicitChildKey : findMatchingColumn(tbl.columns, explicitChildKey))) ||
      (primaryKeyColumn ? findMatchingColumn(tbl.columns, primaryKeyColumn) : null);

    let matchedRows = 0;
    let orphanCount = 0;
    const matchedParentKeys = new Set<string>();

    if (primaryKeyColumn && resolvedChildKey) {
      tbl.rows.forEach((childRow, rowIndex) => {
        const key = normalizeJoinKey(childRow[resolvedChildKey]);
        if (!key) {
          orphanCount += 1;
          orphanChildRows.push({
            targetPath: tbl.alias,
            childPortId: tbl.portId,
            childPortLabel: tbl.alias,
            childKeyColumn: resolvedChildKey,
            rowIndex,
            key: '',
            reason: 'empty_child_key',
            row: childRow,
          });
          return;
        }
        if (!primaryKeySet.has(key)) {
          orphanCount += 1;
          orphanChildRows.push({
            targetPath: tbl.alias,
            childPortId: tbl.portId,
            childPortLabel: tbl.alias,
            childKeyColumn: resolvedChildKey,
            rowIndex,
            key,
            reason: 'missing_parent_key',
            row: childRow,
          });
          return;
        }
        matchedRows += 1;
        matchedParentKeys.add(key);
      });

      for (const entry of primaryKeyEntries) {
        if (!matchedParentKeys.has(entry.key)) {
          parentsWithoutChildren.push({
            rowIndex: entry.rowIndex,
            key: entry.key,
            targetPath: tbl.alias,
            behavior: 'empty_array',
          });
        }
      }
    }

    const parentsWithoutMatches =
      primaryKeyColumn && resolvedChildKey
        ? Math.max(0, primaryKeyEntries.length - matchedParentKeys.size)
        : 0;

    tableStats.push({
      portId: tbl.portId,
      alias: tbl.alias,
      label: tbl.label || tbl.alias,
      isPrimary: false,
      joinKeyColumn: resolvedChildKey,
      totalRows: tbl.rows.length,
      matchedRows,
      orphanRows: orphanCount,
      parentsWithMatches: matchedParentKeys.size,
      parentsWithoutMatches,
    });
  }

  return {
    diagnostics: {
      dialect: config.dialect ?? 'sqlite',
      tableCount: tables.length,
      primaryPortId: primaryTable?.portId ?? null,
      primaryAlias: primaryTable?.alias ?? null,
      primaryKeyColumn,
      outputKeyColumn: resolvedOutputKeyColumn,
      primaryRowCount: primaryTable?.rows.length ?? 0,
      payloadCount: outputRows.length,
      emptyPrimaryKeys,
      duplicatePrimaryKeys,
      duplicateOutputKeys,
      orphanChildRows,
      parentsWithoutChildren,
      tableStats,
    },
    fatalKeyErrors,
  };
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function toCamelKey(col: string): string {
  const parts = col
    .trim()
    .split(/[\s_\-./]+/)
    .filter(Boolean);
  if (parts.length === 0) return col;
  return parts
    .map((p, idx) =>
      idx === 0 ? p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1)
    )
    .join('');
}

/**
 * Generates an idiomatic SQLite CTE + json_group_array(json_object(...)) + LEFT JOIN query
 * for the connected Multi-CSV tables so each child table is pre-aggregated before joining
 * (zero Cartesian fan-out, empty children default to `[]`, leading-zero keys preserved as TEXT).
 */
export function generateMigrationSqlTemplate(
  tables: SqlTableInput[],
  config?: Pick<SqlQueryConfig, 'primaryPortId' | 'primaryKeyColumn' | 'inputPorts'>
): string {
  if (tables.length === 0) {
    return `SELECT *\nFROM requests`;
  }

  const primary =
    (config?.primaryPortId ? tables.find((t) => t.portId === config.primaryPortId) : undefined) ??
    tables[0];
  const children = tables.filter((t) => t.portId !== primary.portId);
  const primaryCols = primary.columns.length > 0 ? primary.columns : ['reference_id'];
  const primaryKey =
    config?.primaryKeyColumn?.trim() ||
    primaryCols.find((c) => /ref|key|id/i.test(c)) ||
    primaryCols[0];

  if (children.length === 0) {
    const selectLines = primaryCols.map((col) => `  p.${quoteIdent(col)} AS ${quoteIdent(toCamelKey(col))}`);
    return `SELECT\n${selectLines.join(',\n')}\nFROM ${quoteIdent(primary.alias)} AS p`;
  }

  const ctes: string[] = [];
  const childSelectLines: string[] = [];
  const joinLines: string[] = [];

  for (const child of children) {
    const portMeta = config?.inputPorts?.find((p) => p.id === child.portId);
    const childKey =
      child.joinKeyColumn?.trim() ||
      portMeta?.joinKeyColumn?.trim() ||
      findMatchingColumn(child.columns, primaryKey) ||
      child.columns[0] ||
      primaryKey;
    const itemCols = child.columns.filter((c) => c !== childKey);
    const colsForObj = itemCols.length > 0 ? itemCols : child.columns;
    const objPairs = colsForObj
      .map((c) => `'${toCamelKey(c).replace(/'/g, "''")}', ${quoteIdent(c)}`)
      .join(', ');
    const cteName = `${child.alias}_agg`;

    ctes.push(
      `${quoteIdent(cteName)} AS (\n` +
        `  SELECT\n` +
        `    TRIM(${quoteIdent(childKey)}) AS _join_key,\n` +
        `    json_group_array(json_object(${objPairs})) AS ${quoteIdent(child.alias)}\n` +
        `  FROM ${quoteIdent(child.alias)}\n` +
        `  WHERE TRIM(COALESCE(${quoteIdent(childKey)}, '')) <> ''\n` +
        `  GROUP BY TRIM(${quoteIdent(childKey)})\n` +
        `)`
    );

    childSelectLines.push(
      `  COALESCE(${quoteIdent(cteName)}.${quoteIdent(child.alias)}, json('[]')) AS ${quoteIdent(child.alias)}`
    );
    joinLines.push(
      `LEFT JOIN ${quoteIdent(cteName)} ON ${quoteIdent(cteName)}._join_key = TRIM(p.${quoteIdent(primaryKey)})`
    );
  }

  const primarySelectLines = primaryCols.map(
    (col) => `  p.${quoteIdent(col)} AS ${quoteIdent(toCamelKey(col))}`
  );

  return (
    `WITH ${ctes.join(',\n')}\n` +
    `SELECT\n` +
    `${[...primarySelectLines, ...childSelectLines].join(',\n')}\n` +
    `FROM ${quoteIdent(primary.alias)} AS p\n` +
    `${joinLines.join('\n')}`
  );
}

/**
 * Lightweight static output column hint extractor for Variable Picker autocomplete
 * before the SQL Query node has been executed.
 */
export function inferSqlSelectAliases(sql: string): string[] {
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  // Find the last top-level SELECT ... FROM segment (after CTEs)
  const matches = Array.from(cleaned.matchAll(/\bAS\s+(?:"([^"]+)"|`([^`]+)`|([A-Za-z_][A-Za-z0-9_]*))/gi));
  const cols: string[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const name = (m[1] || m[2] || m[3] || '').trim();
    if (!name || name === '_join_key' || name.endsWith('_agg') || name.length > 64) continue;
    // Skip obvious table aliases like `FROM requests AS p`
    if (name.length <= 2) continue;
    if (!seen.has(name)) {
      seen.add(name);
      cols.push(name);
    }
  }
  return cols.slice(0, 30);
}
