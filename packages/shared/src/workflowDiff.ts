import type {
  CodeDiffLine,
  CodeNodeConfig,
  CustomNodeInstanceConfig,
  DataScopeSummary,
  DbOperationConfig,
  DestinationImpact,
  EdgeDiffEntry,
  EnvType,
  ExcelInputConfig,
  ExportExcelConfig,
  FieldDiffEntry,
  FieldMapperConfig,
  HttpRequestConfig,
  IfConditionConfig,
  LoopConfig,
  ManualFormConfig,
  MergeConfig,
  NodeDiffEntry,
  ReviewRiskAlert,
  SetFieldsConfig,
  SqlQueryConfig,
  SwitchConfig,
  WaitConfig,
  WorkflowChangeDiff,
  WorkflowDraftSnapshot,
  WorkflowEdge,
  WorkflowNode,
} from './types.js';
import { isMutatingDbOperation } from './types.js';

export const REDACTED_SECRET_PLACEHOLDER = '<REDACTED_SECRET>';

const SENSITIVE_KEY_RE =
  /(authorization|cookie|set-cookie|token|secret|password|passwd|pwd|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|credential|bearer|x-auth|session[-_]?id|connection[-_]?string|webhook[-_]?token)/i;

const BEARER_OR_JWT_RE = /\b(Bearer\s+[A-Za-z0-9\-._~+/]+=*|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})\b/g;

export interface SafeConnectionMeta {
  id: string;
  name: string;
  kind: 'http' | 'database';
  envs: Record<
    EnvType,
    {
      baseUrl: string;
      dbSummary?: string; // e.g. "postgres://host:5432/mydb" (NO password!)
    }
  >;
}

function redactStringSecrets(input: string, extraSecrets: readonly string[]): string {
  let out = input.replace(BEARER_OR_JWT_RE, (m) =>
    m.toLowerCase().startsWith('bearer ') ? `Bearer ${REDACTED_SECRET_PLACEHOLDER}` : REDACTED_SECRET_PLACEHOLDER
  );
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join(REDACTED_SECRET_PLACEHOLDER);
    }
  }
  return out;
}

/**
 * Recursively masks all sensitive header/key/password/token values and any known
 * decrypted connection secrets so secrets can NEVER appear in diffs or preview evidence.
 */
export function redactSecretsDeep<T>(value: T, extraSecrets: readonly string[] = []): T {
  const validSecrets = extraSecrets.filter((s) => typeof s === 'string' && s.trim().length >= 4);

  const walk = (v: unknown, keyHint?: string): unknown => {
    if (v === null || v === undefined) return v;

    if (typeof v === 'string') {
      if (keyHint && SENSITIVE_KEY_RE.test(keyHint)) {
        if (!v.trim()) return '';
        if (/^bearer\s+/i.test(v.trim())) return `Bearer ${REDACTED_SECRET_PLACEHOLDER}`;
        return REDACTED_SECRET_PLACEHOLDER;
      }
      return redactStringSecrets(v, validSecrets);
    }

    if (typeof v === 'number' || typeof v === 'boolean') {
      if (keyHint && SENSITIVE_KEY_RE.test(keyHint)) return REDACTED_SECRET_PLACEHOLDER;
      return v;
    }

    if (Array.isArray(v)) {
      // Special handling for HeaderEntry-like arrays ({ key, value, isSecret?, enabled? })
      return v.map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const obj = item as Record<string, unknown>;
          if (typeof obj.key === 'string' && 'value' in obj) {
            const isSens = Boolean(obj.isSecret) || SENSITIVE_KEY_RE.test(obj.key);
            const cleaned: Record<string, unknown> = {};
            for (const [k, fv] of Object.entries(obj)) {
              if (k === 'value' && isSens) {
                const strVal = typeof fv === 'string' ? fv : String(fv ?? '');
                cleaned[k] = !strVal.trim()
                  ? ''
                  : /^bearer\s+/i.test(strVal.trim())
                    ? `Bearer ${REDACTED_SECRET_PLACEHOLDER}`
                    : REDACTED_SECRET_PLACEHOLDER;
              } else {
                cleaned[k] = walk(fv, k);
              }
            }
            return cleaned;
          }
        }
        return walk(item);
      });
    }

    if (typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, fv] of Object.entries(v as Record<string, unknown>)) {
        out[k] = walk(fv, k);
      }
      return out;
    }

    return v;
  };

  return walk(value) as T;
}

/**
 * Computes a clean line-by-line diff (LCS-based for reasonable file sizes, fallback for huge inputs)
 * for inspecting Code Node and SQL Query changes.
 */
export function buildSimpleLineDiff(beforeText: string, afterText: string): CodeDiffLine[] {
  const a = beforeText.replace(/\r\n/g, '\n').split('\n');
  const b = afterText.replace(/\r\n/g, '\n').split('\n');

  if (a.length * b.length > 160_000) {
    // Lightweight fallback for very large scripts
    const lines: CodeDiffLine[] = [];
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      if (a[i] === b[i]) {
        lines.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] ?? '' });
      } else {
        if (i < a.length) lines.push({ kind: 'removed', oldLine: i + 1, text: a[i] });
        if (i < b.length) lines.push({ kind: 'added', newLine: i + 1, text: b[i] });
      }
    }
    return lines;
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: CodeDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'context', oldLine: i + 1, newLine: j + 1, text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'removed', oldLine: i + 1, text: a[i] });
      i += 1;
    } else {
      result.push({ kind: 'added', newLine: j + 1, text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ kind: 'removed', oldLine: i + 1, text: a[i] });
    i += 1;
  }
  while (j < n) {
    result.push({ kind: 'added', newLine: j + 1, text: b[j] });
    j += 1;
  }
  return result;
}

function stableJson(val: unknown): string {
  return JSON.stringify(val ?? null);
}

function looksLikeProdTarget(nameOrUrl: string): boolean {
  return /\bprod(uction)?\b/i.test(nameOrUrl);
}

function resolveHttpDestination(
  cfg: Partial<HttpRequestConfig>,
  env: EnvType,
  connMap: Map<string, SafeConnectionMeta>
): {
  connectionName: string;
  targetUrl: string;
  method: string;
  isMutating: boolean;
  isProd: boolean;
} {
  const method = String(cfg.method ?? 'POST').toUpperCase();
  const pathStr = String(cfg.path ?? '/').trim();
  const conn = cfg.connectionId ? connMap.get(cfg.connectionId) : undefined;
  const baseUrl = conn?.envs?.[env]?.baseUrl?.replace(/\/+$/, '') ?? '';
  const isAbs = /^https?:\/\//i.test(pathStr);
  const targetUrl = isAbs ? pathStr : baseUrl ? `${baseUrl}${pathStr.startsWith('/') ? '' : '/'}${pathStr}` : pathStr || '/';
  const connectionName = conn?.name ?? (cfg.connectionId || '(Direct URL)');
  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const isProd = env === 'PROD' || looksLikeProdTarget(connectionName) || looksLikeProdTarget(targetUrl);
  return { connectionName, targetUrl, method, isMutating, isProd };
}

function resolveDbDestination(
  cfg: Partial<DbOperationConfig>,
  env: EnvType,
  connMap: Map<string, SafeConnectionMeta>
): {
  connectionName: string;
  targetDb: string;
  operation: string;
  isMutating: boolean;
  isProd: boolean;
} {
  const op = String(cfg.operation ?? 'select').toLowerCase();
  const conn = cfg.connectionId ? connMap.get(cfg.connectionId) : undefined;
  const dbSummary = conn?.envs?.[env]?.dbSummary || conn?.name || cfg.connectionId || '(No DB Connection)';
  const tablePart = op === 'raw_sql' ? 'RAW SQL' : String(cfg.table ?? '(no table)');
  const targetDb = `${dbSummary} · ${tablePart}`;
  const connectionName = conn?.name ?? (cfg.connectionId || '(Unbound DB)');
  const isMutating = isMutatingDbOperation({
    operation: (cfg.operation ?? 'select') as DbOperationConfig['operation'],
    rawSql: cfg.rawSql,
  });
  const isProd = env === 'PROD' || looksLikeProdTarget(connectionName) || looksLikeProdTarget(targetDb);
  return { connectionName, targetDb, operation: op.toUpperCase(), isMutating, isProd };
}

function pushIfChanged(
  list: FieldDiffEntry[],
  entry: Omit<FieldDiffEntry, 'before' | 'after'> & { before: unknown; after: unknown },
  secrets: readonly string[]
) {
  const cleanBefore = redactSecretsDeep(entry.before, secrets);
  const cleanAfter = redactSecretsDeep(entry.after, secrets);
  if (stableJson(cleanBefore) === stableJson(cleanAfter)) return;
  list.push({
    ...entry,
    before: cleanBefore,
    after: cleanAfter,
  });
}

function diffNodeConfigs(
  type: WorkflowNode['type'],
  baseCfgRaw: Record<string, unknown>,
  draftCfgRaw: Record<string, unknown>,
  baseEnv: EnvType,
  draftEnv: EnvType,
  connMap: Map<string, SafeConnectionMeta>,
  secrets: readonly string[]
): {
  fieldDiffs: FieldDiffEntry[];
  destinationChanged: boolean;
  isProdEscalation: boolean;
} {
  const fieldDiffs: FieldDiffEntry[] = [];
  let destinationChanged = false;
  let isProdEscalation = false;

  switch (type) {
    case 'field_mapper': {
      const b = baseCfgRaw as Partial<FieldMapperConfig>;
      const d = draftCfgRaw as Partial<FieldMapperConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'primaryPortId',
          label: 'Primary Table Port',
          category: 'join_key',
          before: b.primaryPortId ?? null,
          after: d.primaryPortId ?? null,
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'primaryKeyColumn',
          label: 'Primary Join Key (Reference ID)',
          category: 'join_key',
          before: b.primaryKeyColumn ?? null,
          after: d.primaryKeyColumn ?? null,
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'failOnOrphanChildRows',
          label: 'Fail on Orphan Child Rows',
          category: 'join_key',
          before: Boolean(b.failOnOrphanChildRows),
          after: Boolean(d.failOnOrphanChildRows),
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'inputPorts',
          label: 'CSV Input Ports',
          category: 'mapping',
          before: (b.inputPorts ?? []).map((p) => `${p.id} (${p.label})`),
          after: (d.inputPorts ?? []).map((p) => `${p.id} (${p.label})`),
          severity: 'info',
        },
        secrets
      );

      // Array Mappings (join keys & item mappings)
      const bArrMap = new Map((b.arrayMappings ?? []).map((a) => [a.targetPath, a]));
      const dArrMap = new Map((d.arrayMappings ?? []).map((a) => [a.targetPath, a]));
      const allArrTargets = new Set([...bArrMap.keys(), ...dArrMap.keys()]);
      for (const targetPath of allArrTargets) {
        const ba = bArrMap.get(targetPath);
        const da = dArrMap.get(targetPath);
        if (!ba || !da) {
          pushIfChanged(
            fieldDiffs,
            {
              path: `arrayMappings.${targetPath}`,
              label: `Array Mapping "${targetPath}[]"`,
              category: 'join_key',
              before: ba ?? null,
              after: da ?? null,
              severity: 'warning',
            },
            secrets
          );
          continue;
        }
        pushIfChanged(
          fieldDiffs,
          {
            path: `arrayMappings.${targetPath}.joinKey`,
            label: `Array "${targetPath}[]" Join Key`,
            category: 'join_key',
            before: {
              childPortId: ba.childPortId,
              parentKeyColumn: ba.parentKeyColumn || b.primaryKeyColumn || '',
              childKeyColumn: ba.childKeyColumn,
            },
            after: {
              childPortId: da.childPortId,
              parentKeyColumn: da.parentKeyColumn || d.primaryKeyColumn || '',
              childKeyColumn: da.childKeyColumn,
            },
            severity: 'warning',
          },
          secrets
        );
        pushIfChanged(
          fieldDiffs,
          {
            path: `arrayMappings.${targetPath}.emptyBehavior`,
            label: `Array "${targetPath}[]" Empty Behavior`,
            category: 'mapping',
            before: ba.emptyBehavior,
            after: da.emptyBehavior,
            severity: 'info',
          },
          secrets
        );
        pushIfChanged(
          fieldDiffs,
          {
            path: `arrayMappings.${targetPath}.filters`,
            label: `Array "${targetPath}[]" Row Filters`,
            category: 'condition',
            before: ba.filters ?? [],
            after: da.filters ?? [],
            severity: 'warning',
          },
          secrets
        );
        pushIfChanged(
          fieldDiffs,
          {
            path: `arrayMappings.${targetPath}.itemMappings`,
            label: `Array "${targetPath}[]" Item Field Mappings`,
            category: 'mapping',
            before: ba.itemMode === 'primitive' ? ba.primitiveRule : ba.itemMappings,
            after: da.itemMode === 'primitive' ? da.primitiveRule : da.itemMappings,
            severity: 'info',
          },
          secrets
        );
      }

      // Scalar field mappings
      const bMap = new Map((b.mappings ?? []).map((m) => [m.targetPath, m]));
      const dMap = new Map((d.mappings ?? []).map((m) => [m.targetPath, m]));
      for (const targetPath of new Set([...bMap.keys(), ...dMap.keys()])) {
        pushIfChanged(
          fieldDiffs,
          {
            path: `mappings.${targetPath}`,
            label: `Field Mapping "${targetPath}"`,
            category: 'mapping',
            before: bMap.get(targetPath) ?? null,
            after: dMap.get(targetPath) ?? null,
            severity: 'info',
          },
          secrets
        );
      }
      break;
    }

    case 'sql_query': {
      const b = baseCfgRaw as Partial<SqlQueryConfig>;
      const d = draftCfgRaw as Partial<SqlQueryConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'primaryKeyColumn',
          label: 'Primary Join Key (Reference ID)',
          category: 'join_key',
          before: b.primaryKeyColumn ?? null,
          after: d.primaryKeyColumn ?? null,
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'inputPorts',
          label: 'SQL Table Aliases & Join Keys',
          category: 'join_key',
          before: (b.inputPorts ?? []).map((p) => ({
            id: p.id,
            alias: p.alias,
            joinKeyColumn: p.joinKeyColumn ?? null,
          })),
          after: (d.inputPorts ?? []).map((p) => ({
            id: p.id,
            alias: p.alias,
            joinKeyColumn: p.joinKeyColumn ?? null,
          })),
          severity: 'warning',
        },
        secrets
      );
      if ((b.sql ?? '') !== (d.sql ?? '')) {
        const cleanB = redactSecretsDeep(b.sql ?? '', secrets);
        const cleanD = redactSecretsDeep(d.sql ?? '', secrets);
        fieldDiffs.push({
          path: 'sql',
          label: 'SQL Query',
          category: 'sql',
          before: cleanB,
          after: cleanD,
          severity: 'warning',
          codeDiff: buildSimpleLineDiff(cleanB, cleanD),
        });
      }
      pushIfChanged(
        fieldDiffs,
        {
          path: 'parseJsonColumns',
          label: 'Parse JSON Arrays/Objects',
          category: 'mapping',
          before: b.parseJsonColumns !== false,
          after: d.parseJsonColumns !== false,
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'omitNullFields',
          label: 'Omit NULL Fields',
          category: 'mapping',
          before: Boolean(b.omitNullFields),
          after: Boolean(d.omitNullFields),
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'http_request': {
      const b = baseCfgRaw as Partial<HttpRequestConfig>;
      const d = draftCfgRaw as Partial<HttpRequestConfig>;
      const bDest = resolveHttpDestination(b, baseEnv, connMap);
      const dDest = resolveHttpDestination(d, draftEnv, connMap);

      if (
        bDest.targetUrl !== dDest.targetUrl ||
        bDest.connectionName !== dDest.connectionName ||
        bDest.method !== dDest.method ||
        baseEnv !== draftEnv
      ) {
        destinationChanged = true;
      }
      if (!bDest.isProd && dDest.isProd) {
        isProdEscalation = true;
      }

      pushIfChanged(
        fieldDiffs,
        {
          path: 'method',
          label: 'HTTP Method',
          category: 'destination',
          before: bDest.method,
          after: dDest.method,
          severity: dDest.isMutating ? 'warning' : 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'connectionId',
          label: 'Connection & Environment',
          category: 'destination',
          before: `${baseEnv} · ${bDest.connectionName}`,
          after: `${draftEnv} · ${dDest.connectionName}`,
          severity: isProdEscalation ? 'critical' : 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'targetUrl',
          label: 'Target Endpoint URL',
          category: 'destination',
          before: bDest.targetUrl,
          after: dDest.targetUrl,
          severity: isProdEscalation ? 'critical' : 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'bodyMode',
          label: 'Request Body Mode',
          category: 'mapping',
          before: b.bodyMode ?? 'mapped',
          after: d.bodyMode ?? 'mapped',
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'bodyExpression',
          label: 'Body Expression',
          category: 'mapping',
          before: b.bodyExpression ?? '{{input}}',
          after: d.bodyExpression ?? '{{input}}',
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'rawBody',
          label: 'Raw JSON Body Template',
          category: 'mapping',
          before: b.rawBody ?? '',
          after: d.rawBody ?? '',
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'queryParams',
          label: 'Query Parameters',
          category: 'destination',
          before: b.queryParams ?? [],
          after: d.queryParams ?? [],
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'headers',
          label: 'Custom Headers (Secrets Masked)',
          category: 'security',
          before: b.headers ?? [],
          after: d.headers ?? [],
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'multipartFields',
          label: 'Multipart Form / File Fields',
          category: 'mapping',
          before: b.multipartFields ?? [],
          after: d.multipartFields ?? [],
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'db_operation': {
      const b = baseCfgRaw as Partial<DbOperationConfig>;
      const d = draftCfgRaw as Partial<DbOperationConfig>;
      const bDest = resolveDbDestination(b, baseEnv, connMap);
      const dDest = resolveDbDestination(d, draftEnv, connMap);

      if (
        bDest.targetDb !== dDest.targetDb ||
        bDest.operation !== dDest.operation ||
        baseEnv !== draftEnv
      ) {
        destinationChanged = true;
      }
      if (!bDest.isProd && dDest.isProd) {
        isProdEscalation = true;
      }

      pushIfChanged(
        fieldDiffs,
        {
          path: 'operation',
          label: 'DB Operation',
          category: 'destination',
          before: bDest.operation,
          after: dDest.operation,
          severity: dDest.isMutating ? 'warning' : 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'targetDb',
          label: 'Database Target',
          category: 'destination',
          before: `${baseEnv} · ${bDest.targetDb}`,
          after: `${draftEnv} · ${dDest.targetDb}`,
          severity: isProdEscalation ? 'critical' : 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'where',
          label: 'WHERE Conditions',
          category: 'condition',
          before: b.where ?? [],
          after: d.where ?? [],
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'allowBulkWithoutWhere',
          label: 'Allow Bulk Without WHERE',
          category: 'security',
          before: Boolean(b.allowBulkWithoutWhere),
          after: Boolean(d.allowBulkWithoutWhere),
          severity: d.allowBulkWithoutWhere ? 'critical' : 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'columns',
          label: 'Column Assignments',
          category: 'mapping',
          before: b.columns ?? [],
          after: d.columns ?? [],
          severity: 'info',
        },
        secrets
      );
      if ((b.rawSql ?? '') !== (d.rawSql ?? '')) {
        const cleanB = redactSecretsDeep(b.rawSql ?? '', secrets);
        const cleanD = redactSecretsDeep(d.rawSql ?? '', secrets);
        fieldDiffs.push({
          path: 'rawSql',
          label: 'Raw SQL Statement',
          category: 'sql',
          before: cleanB,
          after: cleanD,
          severity: 'warning',
          codeDiff: buildSimpleLineDiff(cleanB, cleanD),
        });
      }
      break;
    }

    case 'code': {
      const b = baseCfgRaw as Partial<CodeNodeConfig>;
      const d = draftCfgRaw as Partial<CodeNodeConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'language',
          label: 'Code Language',
          category: 'code',
          before: b.language ?? 'javascript',
          after: d.language ?? 'javascript',
          severity: 'warning',
        },
        secrets
      );
      if ((b.mode ?? 'all_items') !== (d.mode ?? 'all_items')) {
        pushIfChanged(
          fieldDiffs,
          {
            path: 'mode',
            label: 'Execution Mode (Legacy)',
            category: 'code',
            before: b.mode ?? 'all_items',
            after: d.mode ?? 'all_items',
            severity: 'info',
          },
          secrets
        );
      }
      const bInputs = new Map<string, string>();
      for (const inp of b.inputs ?? []) {
        const k = String(inp?.name ?? '').trim();
        if (k) bInputs.set(k, String(inp?.value ?? ''));
      }
      const dInputs = new Map<string, string>();
      for (const inp of d.inputs ?? []) {
        const k = String(inp?.name ?? '').trim();
        if (k) dInputs.set(k, String(inp?.value ?? ''));
      }
      const allInputKeys = Array.from(new Set([...bInputs.keys(), ...dInputs.keys()]));
      for (const key of allInputKeys) {
        pushIfChanged(
          fieldDiffs,
          {
            path: `inputs.${key}`,
            label: `Input: inputs.${key}`,
            category: 'mapping',
            before: bInputs.has(key) ? bInputs.get(key) : undefined,
            after: dInputs.has(key) ? dInputs.get(key) : undefined,
            severity: 'info',
          },
          secrets
        );
      }
      if ((b.code ?? '') !== (d.code ?? '')) {
        const cleanB = redactSecretsDeep(b.code ?? '', secrets);
        const cleanD = redactSecretsDeep(d.code ?? '', secrets);
        fieldDiffs.push({
          path: 'code',
          label: 'Script Code',
          category: 'code',
          before: cleanB,
          after: cleanD,
          severity: 'warning',
          codeDiff: buildSimpleLineDiff(cleanB, cleanD),
        });
      }
      break;
    }

    case 'if_condition': {
      const b = baseCfgRaw as Partial<IfConditionConfig>;
      const d = draftCfgRaw as Partial<IfConditionConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'combinator',
          label: 'Rule Combinator',
          category: 'condition',
          before: b.combinator ?? 'AND',
          after: d.combinator ?? 'AND',
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'conditions',
          label: 'Condition Rules',
          category: 'condition',
          before: b.conditions ?? [],
          after: d.conditions ?? [],
          severity: 'warning',
        },
        secrets
      );
      break;
    }

    case 'switch': {
      const b = baseCfgRaw as Partial<SwitchConfig>;
      const d = draftCfgRaw as Partial<SwitchConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'valueExpression',
          label: 'Switch Value Expression',
          category: 'condition',
          before: b.valueExpression ?? '{{input}}',
          after: d.valueExpression ?? '{{input}}',
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'cases',
          label: 'Switch Cases',
          category: 'condition',
          before: b.cases ?? [],
          after: d.cases ?? [],
          severity: 'warning',
        },
        secrets
      );
      break;
    }

    case 'custom_node': {
      const b = baseCfgRaw as Partial<CustomNodeInstanceConfig>;
      const d = draftCfgRaw as Partial<CustomNodeInstanceConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'customNodeId',
          label: 'Custom Node / Component',
          category: 'code',
          before: b.customNodeName || b.customNodeId || null,
          after: d.customNodeName || d.customNodeId || null,
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'params',
          label: 'Parameters',
          category: 'mapping',
          before: b.params ?? {},
          after: d.params ?? {},
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'excel_input': {
      const b = baseCfgRaw as Partial<ExcelInputConfig>;
      const d = draftCfgRaw as Partial<ExcelInputConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'fileName',
          label: 'Input File Name',
          category: 'data',
          before: b.fileName ?? null,
          after: d.fileName ?? null,
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'columns',
          label: 'Columns',
          category: 'data',
          before: b.columns ?? [],
          after: d.columns ?? [],
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'rowCount',
          label: 'Input Row Count (Data Scope)',
          category: 'data',
          before: Array.isArray(b.rows) ? b.rows.length : 0,
          after: Array.isArray(d.rows) ? d.rows.length : 0,
          severity: 'warning',
        },
        secrets
      );
      break;
    }

    case 'set_fields': {
      const b = baseCfgRaw as Partial<SetFieldsConfig>;
      const d = draftCfgRaw as Partial<SetFieldsConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'keepExisting',
          label: 'Keep Existing Fields',
          category: 'mapping',
          before: b.keepExisting !== false,
          after: d.keepExisting !== false,
          severity: 'info',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'fields',
          label: 'Field Assignments',
          category: 'mapping',
          before: b.fields ?? [],
          after: d.fields ?? [],
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'loop': {
      const b = baseCfgRaw as Partial<LoopConfig>;
      const d = draftCfgRaw as Partial<LoopConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'sourceExpression',
          label: 'Loop Source Expression',
          category: 'data',
          before: b.sourceExpression ?? '',
          after: d.sourceExpression ?? '',
          severity: 'warning',
        },
        secrets
      );
      pushIfChanged(
        fieldDiffs,
        {
          path: 'concurrency',
          label: 'Concurrency / Delay',
          category: 'general',
          before: { concurrency: b.concurrency ?? 1, delayMs: b.delayMs ?? 0 },
          after: { concurrency: d.concurrency ?? 1, delayMs: d.delayMs ?? 0 },
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'manual_form': {
      const b = baseCfgRaw as Partial<ManualFormConfig>;
      const d = draftCfgRaw as Partial<ManualFormConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'payload',
          label: 'Manual Input Payload',
          category: 'data',
          before: b.mode === 'json' ? b.rawJson : b.fields,
          after: d.mode === 'json' ? d.rawJson : d.fields,
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'merge': {
      const b = baseCfgRaw as Partial<MergeConfig>;
      const d = draftCfgRaw as Partial<MergeConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'mode',
          label: 'Merge Mode & Extra Fields',
          category: 'mapping',
          before: { mode: b.mode, extraFields: b.extraFields ?? [] },
          after: { mode: d.mode, extraFields: d.extraFields ?? [] },
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'wait': {
      const b = baseCfgRaw as Partial<WaitConfig>;
      const d = draftCfgRaw as Partial<WaitConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'delayMs',
          label: 'Delay (ms)',
          category: 'general',
          before: b.delayMs ?? 1000,
          after: d.delayMs ?? 1000,
          severity: 'info',
        },
        secrets
      );
      break;
    }

    case 'export_excel': {
      const b = baseCfgRaw as Partial<ExportExcelConfig>;
      const d = draftCfgRaw as Partial<ExportExcelConfig>;
      pushIfChanged(
        fieldDiffs,
        {
          path: 'exportConfig',
          label: 'Export Format / Mode',
          category: 'general',
          before: { format: b.format, arrayMode: b.arrayMode, fileName: b.fileName },
          after: { format: d.format, arrayMode: d.arrayMode, fileName: d.fileName },
          severity: 'info',
        },
        secrets
      );
      break;
    }

    default: {
      // Generic top-level key fallback for remaining node types
      const keys = new Set([...Object.keys(baseCfgRaw), ...Object.keys(draftCfgRaw)]);
      for (const k of keys) {
        pushIfChanged(
          fieldDiffs,
          {
            path: k,
            label: k,
            category: 'general',
            before: baseCfgRaw[k] ?? null,
            after: draftCfgRaw[k] ?? null,
            severity: 'info',
          },
          secrets
        );
      }
      break;
    }
  }

  return { fieldDiffs, destinationChanged, isProdEscalation };
}

function summarizeAddedNodeFields(
  node: WorkflowNode,
  env: EnvType,
  connMap: Map<string, SafeConnectionMeta>,
  secrets: readonly string[]
): FieldDiffEntry[] {
  const { fieldDiffs } = diffNodeConfigs(
    node.type,
    {},
    node.data.config ?? {},
    env,
    env,
    connMap,
    secrets
  );
  return fieldDiffs;
}

function summarizeRemovedNodeFields(
  node: WorkflowNode,
  env: EnvType,
  connMap: Map<string, SafeConnectionMeta>,
  secrets: readonly string[]
): FieldDiffEntry[] {
  const { fieldDiffs } = diffNodeConfigs(
    node.type,
    node.data.config ?? {},
    {},
    env,
    env,
    connMap,
    secrets
  );
  return fieldDiffs;
}

function makeEdgeKey(e: WorkflowEdge): string {
  return `${e.source}:${e.sourceHandle ?? ''}->${e.target}:${e.targetHandle ?? ''}`;
}

function buildDataScopeSummary(
  baseNodes: readonly WorkflowNode[],
  draftNodes: readonly WorkflowNode[]
): DataScopeSummary {
  const countRows = (n: WorkflowNode | undefined): number => {
    if (!n) return 0;
    if (n.type === 'excel_input') {
      const rows = (n.data.config as Partial<ExcelInputConfig>)?.rows;
      return Array.isArray(rows) ? rows.length : 0;
    }
    if (n.type === 'manual_form') return 1;
    return 0;
  };

  const baseMap = new Map(
    baseNodes.filter((n) => n.type === 'excel_input' || n.type === 'manual_form').map((n) => [n.id, n])
  );
  const draftMap = new Map(
    draftNodes.filter((n) => n.type === 'excel_input' || n.type === 'manual_form').map((n) => [n.id, n])
  );
  const allIds = new Set([...baseMap.keys(), ...draftMap.keys()]);

  const tables: DataScopeSummary['tables'] = [];
  let baseTotalRows = 0;
  let draftTotalRows = 0;

  for (const id of allIds) {
    const bn = baseMap.get(id);
    const dn = draftMap.get(id);
    const bCount = countRows(bn);
    const dCount = countRows(dn);
    baseTotalRows += bCount;
    draftTotalRows += dCount;
    tables.push({
      nodeId: id,
      label: dn?.data.label ?? bn?.data.label ?? id,
      fileName:
        ((dn?.data.config as Partial<ExcelInputConfig>)?.fileName ??
          (bn?.data.config as Partial<ExcelInputConfig>)?.fileName) || undefined,
      baseRowCount: bCount,
      draftRowCount: dCount,
    });
  }

  return {
    baseTotalRows,
    draftTotalRows,
    changed:
      baseTotalRows !== draftTotalRows ||
      tables.some((t) => t.baseRowCount !== t.draftRowCount),
    tables,
  };
}

/**
 * Computes a deterministic, secret-safe, system-verified structural & field-level diff
 * between a Base workflow snapshot and an AI Draft snapshot (completely independent of AI's summary).
 */
export function computeWorkflowChangeDiff(
  base: WorkflowDraftSnapshot,
  draft: WorkflowDraftSnapshot,
  options?: {
    connections?: readonly SafeConnectionMeta[];
    extraSecrets?: readonly string[];
  }
): WorkflowChangeDiff {
  const connMap = new Map((options?.connections ?? []).map((c) => [c.id, c]));
  const secrets = options?.extraSecrets ?? [];

  const envChanged = base.defaultEnv !== draft.defaultEnv;
  const envProdEscalation = base.defaultEnv !== 'PROD' && draft.defaultEnv === 'PROD';

  const riskAlerts: ReviewRiskAlert[] = [];
  if (envProdEscalation) {
    riskAlerts.push({
      code: 'env_prod_escalation',
      severity: 'critical',
      title: `Environment escalated: ${base.defaultEnv} → PROD`,
      detail: `This draft changes the workflow default environment from ${base.defaultEnv} to PROD. Verify every target endpoint and payload before approving.`,
    });
  }

  const baseNodes = new Map(base.graph.nodes.map((n) => [n.id, n]));
  const draftNodes = new Map(draft.graph.nodes.map((n) => [n.id, n]));
  const allNodeIds = new Set([...draftNodes.keys(), ...baseNodes.keys()]);

  const nodeDiffs: NodeDiffEntry[] = [];
  const destinations: DestinationImpact[] = [];
  let addedNodes = 0;
  let removedNodes = 0;
  let modifiedNodes = 0;
  let unchangedNodes = 0;
  let totalFieldChanges = 0;

  for (const id of allNodeIds) {
    const bn = baseNodes.get(id);
    const dn = draftNodes.get(id);

    if (!bn && dn) {
      addedNodes += 1;
      const sanitizedDraft = redactSecretsDeep(dn, secrets);
      const fieldDiffs = summarizeAddedNodeFields(dn, draft.defaultEnv, connMap, secrets);
      let isProdEscalation = false;
      let destinationChanged = false;

      if (dn.type === 'http_request') {
        const dest = resolveHttpDestination(
          dn.data.config as Partial<HttpRequestConfig>,
          draft.defaultEnv,
          connMap
        );
        destinationChanged = true;
        isProdEscalation = dest.isProd;
        destinations.push({
          nodeId: dn.id,
          nodeLabel: dn.data.label,
          nodeType: 'http_request',
          env: draft.defaultEnv,
          methodOrOp: dest.method,
          connectionId: (dn.data.config as Partial<HttpRequestConfig>).connectionId,
          connectionName: dest.connectionName,
          targetUrlOrDb: dest.targetUrl,
          isMutating: dest.isMutating,
          isProd: dest.isProd,
          diffStatus: 'added',
          changedFrom: null,
        });
        if (dest.isProd) {
          riskAlerts.push({
            code: 'connection_prod_escalation',
            severity: 'critical',
            title: `New HTTP node targets PROD: ${dest.method} ${dest.targetUrl}`,
            detail: `Added node "${dn.data.label}" connects to "${dest.connectionName}" (${draft.defaultEnv}).`,
            nodeId: dn.id,
          });
        } else if (dest.isMutating) {
          riskAlerts.push({
            code: 'mutating_action_added',
            severity: 'warning',
            title: `Added mutating HTTP node: ${dest.method} ${dest.targetUrl}`,
            detail: `Node "${dn.data.label}" will send ${dest.method} requests to ${dest.connectionName}.`,
            nodeId: dn.id,
          });
        }
      } else if (dn.type === 'db_operation') {
        const dest = resolveDbDestination(
          dn.data.config as Partial<DbOperationConfig>,
          draft.defaultEnv,
          connMap
        );
        destinationChanged = true;
        isProdEscalation = dest.isProd;
        destinations.push({
          nodeId: dn.id,
          nodeLabel: dn.data.label,
          nodeType: 'db_operation',
          env: draft.defaultEnv,
          methodOrOp: dest.operation,
          connectionId: (dn.data.config as Partial<DbOperationConfig>).connectionId,
          connectionName: dest.connectionName,
          targetUrlOrDb: dest.targetDb,
          isMutating: dest.isMutating,
          isProd: dest.isProd,
          diffStatus: 'added',
          changedFrom: null,
        });
        if (dest.isProd || dest.isMutating) {
          riskAlerts.push({
            code: dest.isProd ? 'connection_prod_escalation' : 'mutating_action_added',
            severity: dest.isProd ? 'critical' : 'warning',
            title: `Added DB ${dest.operation}: ${dest.targetDb}`,
            detail: `Node "${dn.data.label}" targets ${dest.connectionName} (${draft.defaultEnv}).`,
            nodeId: dn.id,
          });
        }
      }

      totalFieldChanges += fieldDiffs.length;
      nodeDiffs.push({
        id: dn.id,
        type: dn.type,
        status: 'added',
        draftLabel: dn.data.label,
        draftNode: sanitizedDraft,
        fieldDiffs,
        destinationChanged,
        isProdEscalation,
        summary: `Added ${dn.type} node "${dn.data.label}"`,
      });
      continue;
    }

    if (bn && !dn) {
      removedNodes += 1;
      const sanitizedBase = redactSecretsDeep(bn, secrets);
      const fieldDiffs = summarizeRemovedNodeFields(bn, base.defaultEnv, connMap, secrets);
      totalFieldChanges += fieldDiffs.length;
      nodeDiffs.push({
        id: bn.id,
        type: bn.type,
        status: 'removed',
        baseLabel: bn.data.label,
        baseNode: sanitizedBase,
        fieldDiffs,
        destinationChanged: bn.type === 'http_request' || bn.type === 'db_operation',
        isProdEscalation: false,
        summary: `Removed ${bn.type} node "${bn.data.label}"`,
      });
      continue;
    }

    if (bn && dn) {
      const sanitizedBase = redactSecretsDeep(bn, secrets);
      const sanitizedDraft = redactSecretsDeep(dn, secrets);
      const fieldDiffs: FieldDiffEntry[] = [];

      if (bn.data.label !== dn.data.label) {
        fieldDiffs.push({
          path: 'label',
          label: 'Node Label',
          category: 'general',
          before: bn.data.label,
          after: dn.data.label,
          severity: 'info',
        });
      }
      if (Boolean(bn.data.disabled) !== Boolean(dn.data.disabled)) {
        fieldDiffs.push({
          path: 'disabled',
          label: 'Node Muted / Bypassed',
          category: 'general',
          before: Boolean(bn.data.disabled),
          after: Boolean(dn.data.disabled),
          severity: 'warning',
        });
      }

      const cfgDiff = diffNodeConfigs(
        dn.type,
        bn.data.config ?? {},
        dn.data.config ?? {},
        base.defaultEnv,
        draft.defaultEnv,
        connMap,
        secrets
      );
      fieldDiffs.push(...cfgDiff.fieldDiffs);

      // Register destination impacts (for both modified and unchanged HTTP/DB nodes)
      if (dn.type === 'http_request') {
        const bDest = resolveHttpDestination(
          bn.data.config as Partial<HttpRequestConfig>,
          base.defaultEnv,
          connMap
        );
        const dDest = resolveHttpDestination(
          dn.data.config as Partial<HttpRequestConfig>,
          draft.defaultEnv,
          connMap
        );
        const changed = cfgDiff.destinationChanged;
        destinations.push({
          nodeId: dn.id,
          nodeLabel: dn.data.label,
          nodeType: 'http_request',
          env: draft.defaultEnv,
          methodOrOp: dDest.method,
          connectionId: (dn.data.config as Partial<HttpRequestConfig>).connectionId,
          connectionName: dDest.connectionName,
          targetUrlOrDb: dDest.targetUrl,
          isMutating: dDest.isMutating,
          isProd: dDest.isProd,
          diffStatus: changed ? 'modified' : 'unchanged',
          changedFrom: changed
            ? {
                env: base.defaultEnv,
                methodOrOp: bDest.method,
                connectionName: bDest.connectionName,
                targetUrlOrDb: bDest.targetUrl,
              }
            : null,
        });
        if (cfgDiff.isProdEscalation) {
          riskAlerts.push({
            code: 'connection_prod_escalation',
            severity: 'critical',
            title: `Destination escalated to PROD on "${dn.data.label}"`,
            detail: `Changed from ${base.defaultEnv} (${bDest.connectionName} · ${bDest.targetUrl}) → ${draft.defaultEnv} (${dDest.connectionName} · ${dDest.targetUrl})`,
            nodeId: dn.id,
          });
        } else if (changed) {
          riskAlerts.push({
            code: 'destination_changed',
            severity: 'warning',
            title: `HTTP destination changed on "${dn.data.label}"`,
            detail: `${bDest.method} ${bDest.targetUrl} → ${dDest.method} ${dDest.targetUrl}`,
            nodeId: dn.id,
          });
        }
      } else if (dn.type === 'db_operation') {
        const bDest = resolveDbDestination(
          bn.data.config as Partial<DbOperationConfig>,
          base.defaultEnv,
          connMap
        );
        const dDest = resolveDbDestination(
          dn.data.config as Partial<DbOperationConfig>,
          draft.defaultEnv,
          connMap
        );
        const changed = cfgDiff.destinationChanged;
        destinations.push({
          nodeId: dn.id,
          nodeLabel: dn.data.label,
          nodeType: 'db_operation',
          env: draft.defaultEnv,
          methodOrOp: dDest.operation,
          connectionId: (dn.data.config as Partial<DbOperationConfig>).connectionId,
          connectionName: dDest.connectionName,
          targetUrlOrDb: dDest.targetDb,
          isMutating: dDest.isMutating,
          isProd: dDest.isProd,
          diffStatus: changed ? 'modified' : 'unchanged',
          changedFrom: changed
            ? {
                env: base.defaultEnv,
                methodOrOp: bDest.operation,
                connectionName: bDest.connectionName,
                targetUrlOrDb: bDest.targetDb,
              }
            : null,
        });
        if (cfgDiff.isProdEscalation) {
          riskAlerts.push({
            code: 'connection_prod_escalation',
            severity: 'critical',
            title: `Database target escalated to PROD on "${dn.data.label}"`,
            detail: `${base.defaultEnv} (${bDest.targetDb}) → ${draft.defaultEnv} (${dDest.targetDb})`,
            nodeId: dn.id,
          });
        }
      }

      if (fieldDiffs.some((f) => f.category === 'join_key')) {
        riskAlerts.push({
          code: 'join_key_changed',
          severity: 'warning',
          title: `Join key changed on "${dn.data.label}"`,
          detail: fieldDiffs
            .filter((f) => f.category === 'join_key')
            .map((f) => f.label)
            .join(', '),
          nodeId: dn.id,
        });
      }
      if (fieldDiffs.some((f) => f.category === 'code' || f.category === 'sql')) {
        riskAlerts.push({
          code: 'code_changed',
          severity: 'warning',
          title: `Code / SQL modified on "${dn.data.label}"`,
          detail: `Inspect line-by-line diff on "${dn.data.label}" before approving.`,
          nodeId: dn.id,
        });
      }

      const isModified = fieldDiffs.length > 0;
      if (isModified) modifiedNodes += 1;
      else unchangedNodes += 1;
      totalFieldChanges += fieldDiffs.length;

      nodeDiffs.push({
        id: dn.id,
        type: dn.type,
        status: isModified ? 'modified' : 'unchanged',
        baseLabel: bn.data.label,
        draftLabel: dn.data.label,
        baseNode: sanitizedBase,
        draftNode: sanitizedDraft,
        fieldDiffs,
        destinationChanged: cfgDiff.destinationChanged,
        isProdEscalation: cfgDiff.isProdEscalation,
        summary: isModified
          ? `Modified ${fieldDiffs.length} setting(s): ${fieldDiffs
              .slice(0, 3)
              .map((f) => f.label)
              .join(', ')}${fieldDiffs.length > 3 ? '…' : ''}`
          : 'Unchanged',
      });
    }
  }

  // Edge diffs
  const baseEdgesByKey = new Map(base.graph.edges.map((e) => [makeEdgeKey(e), e]));
  const draftEdgesByKey = new Map(draft.graph.edges.map((e) => [makeEdgeKey(e), e]));
  const edgeDiffs: EdgeDiffEntry[] = [];
  let addedEdges = 0;
  let removedEdges = 0;

  for (const [key, de] of draftEdgesByKey.entries()) {
    if (baseEdgesByKey.has(key)) {
      edgeDiffs.push({
        id: de.id,
        key,
        source: de.source,
        target: de.target,
        sourceHandle: de.sourceHandle,
        targetHandle: de.targetHandle,
        label: de.label,
        status: 'unchanged',
      });
    } else {
      addedEdges += 1;
      edgeDiffs.push({
        id: de.id,
        key,
        source: de.source,
        target: de.target,
        sourceHandle: de.sourceHandle,
        targetHandle: de.targetHandle,
        label: de.label,
        status: 'added',
      });
    }
  }
  for (const [key, be] of baseEdgesByKey.entries()) {
    if (!draftEdgesByKey.has(key)) {
      removedEdges += 1;
      edgeDiffs.push({
        id: `removed_${be.id}`,
        key,
        source: be.source,
        target: be.target,
        sourceHandle: be.sourceHandle,
        targetHandle: be.targetHandle,
        label: be.label,
        status: 'removed',
      });
    }
  }

  return {
    envChange: {
      from: base.defaultEnv,
      to: draft.defaultEnv,
      changed: envChanged,
      isProdEscalation: envProdEscalation,
    },
    nameChange: base.name !== draft.name ? { from: base.name, to: draft.name } : null,
    descriptionChange:
      base.description !== draft.description
        ? { from: base.description, to: draft.description }
        : null,
    riskAlerts,
    nodeDiffs,
    edgeDiffs,
    destinations,
    dataScope: buildDataScopeSummary(base.graph.nodes, draft.graph.nodes),
    stats: {
      addedNodes,
      removedNodes,
      modifiedNodes,
      unchangedNodes,
      addedEdges,
      removedEdges,
      totalFieldChanges,
    },
  };
}
