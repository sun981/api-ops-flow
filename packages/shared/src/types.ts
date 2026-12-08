import { z } from 'zod';

export const EnvTypeSchema = z.enum(['DEV', 'UAT', 'PROD']);
export type EnvType = z.infer<typeof EnvTypeSchema>;

export const HeaderEntrySchema = z.object({
  key: z.string(),
  value: z.string(),
  isSecret: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type HeaderEntry = z.infer<typeof HeaderEntrySchema>;

export const ConnectionKindSchema = z.enum(['http', 'database']);
export type ConnectionKind = z.infer<typeof ConnectionKindSchema>;

export const DbDialectSchema = z.enum(['postgres', 'mysql', 'sqlite', 'mssql']);
export type DbDialect = z.infer<typeof DbDialectSchema>;

export const DbConnectionEnvConfigSchema = z.object({
  dialect: DbDialectSchema.default('postgres'),
  host: z.string().default('localhost'),
  port: z.number().int().min(0).max(65535).optional(),
  database: z.string().default(''),
  username: z.string().default(''),
  password: z.string().default(''),
  ssl: z.boolean().default(false),
  connectionString: z.string().default(''),
});
export type DbConnectionEnvConfig = z.infer<typeof DbConnectionEnvConfigSchema>;

export const ConnectionEnvConfigSchema = z.object({
  env: EnvTypeSchema,
  baseUrl: z.string().default(''),
  headers: z.array(HeaderEntrySchema).default([]),
  dbConfig: DbConnectionEnvConfigSchema.optional(),
});
export type ConnectionEnvConfig = z.infer<typeof ConnectionEnvConfigSchema>;

export const ConnectionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(''),
  kind: ConnectionKindSchema.default('http'),
  envs: z.object({
    DEV: ConnectionEnvConfigSchema,
    UAT: ConnectionEnvConfigSchema,
    PROD: ConnectionEnvConfigSchema,
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

export const NodeTypeSchema = z.enum([
  'excel_input',
  'manual_form',
  'field_mapper',
  'sql_query',
  'code',
  'custom_node',
  'loop',
  'if_condition',
  'switch',
  'set_fields',
  'wait',
  'merge',
  'http_request',
  'db_operation',
  'export_excel',
  'sticky_note',
  'component_input',
  'component_output',
]);
export type NodeType = z.infer<typeof NodeTypeSchema>;

// 1. Excel / CSV Input Node
export const ExcelInputConfigSchema = z.object({
  fileName: z.string().optional(),
  sheetName: z.string().optional(),
  sheets: z.array(z.string()).default([]),
  columns: z.array(z.string()).default([]),
  rows: z.array(z.record(z.unknown())).default([]),
  hasHeader: z.boolean().default(true),
});
export type ExcelInputConfig = z.infer<typeof ExcelInputConfigSchema>;

// 2. Manual Form / JSON Input Node
export const ManualFormFieldSchema = z.object({
  name: z.string(),
  label: z.string().default(''),
  type: z.enum(['string', 'number', 'boolean']).default('string'),
  value: z.string().default(''),
});
export type ManualFormField = z.infer<typeof ManualFormFieldSchema>;

export const ManualFormConfigSchema = z.object({
  mode: z.enum(['form', 'json']).default('form'),
  fields: z.array(ManualFormFieldSchema).default([]),
  rawJson: z.string().default('{}'),
});
export type ManualFormConfig = z.infer<typeof ManualFormConfigSchema>;

// 3. Field Mapper Node (with GET Schema Discovery & Pinning)
export const TargetFieldTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'any',
]);
export type TargetFieldType = z.infer<typeof TargetFieldTypeSchema>;

export const TargetArrayItemFieldSchema = z.object({
  path: z.string().min(1),
  type: TargetFieldTypeSchema.default('string'),
  required: z.boolean().default(false),
  included: z.boolean().default(true),
  isReadOnlyHint: z.boolean().default(false),
  isCustom: z.boolean().default(false),
  sampleValue: z.unknown().optional(),
});
export type TargetArrayItemField = z.infer<typeof TargetArrayItemFieldSchema>;

export const TargetFieldSchema = z.object({
  path: z.string().min(1),
  type: TargetFieldTypeSchema.default('string'),
  required: z.boolean().default(false),
  included: z.boolean().default(true),
  isReadOnlyHint: z.boolean().default(false),
  isCustom: z.boolean().default(false),
  sampleValue: z.unknown().optional(),
  itemType: z.enum(['object', 'primitive']).optional(),
  itemFields: z.array(TargetArrayItemFieldSchema).optional(),
});
export type TargetField = z.infer<typeof TargetFieldSchema>;

export const LookupEntrySchema = z.object({
  from: z.string(),
  to: z.string(),
});
export type LookupEntry = z.infer<typeof LookupEntrySchema>;

export const FieldTransformConfigSchema = z.object({
  trim: z.boolean().default(true),
  caseMode: z.enum(['none', 'lower', 'upper']).default('none'),
  castType: z.enum(['none', 'string', 'number', 'boolean', 'array', 'json']).default('none'),
  lookupTable: z.array(LookupEntrySchema).default([]),
});
export type FieldTransformConfig = z.infer<typeof FieldTransformConfigSchema>;

export const FieldMappingRuleSchema = z.object({
  targetPath: z.string(),
  sourceMode: z.enum(['column', 'static', 'concat', 'split']).default('column'),
  sourceColumn: z.string().optional(),
  staticValue: z.string().optional(),
  defaultValue: z.string().optional(),
  concatColumns: z.array(z.string()).default([]),
  concatSeparator: z.string().default(' '),
  splitColumn: z.string().optional(),
  splitDelimiter: z.string().default(' '),
  splitIndex: z.number().int().min(0).default(0),
  transforms: FieldTransformConfigSchema.default({
    trim: true,
    caseMode: 'none',
    castType: 'none',
    lookupTable: [],
  }),
});
export type FieldMappingRule = z.infer<typeof FieldMappingRuleSchema>;

export const FieldMapperInputPortSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  description: z.string().default(''),
  color: z.string().default('violet'),
});
export type FieldMapperInputPort = z.infer<typeof FieldMapperInputPortSchema>;

export const ArrayChildFilterOperatorSchema = z.enum([
  'eq',
  'neq',
  'contains',
  'not_contains',
  'is_empty',
  'is_not_empty',
]);
export type ArrayChildFilterOperator = z.infer<typeof ArrayChildFilterOperatorSchema>;

export const ArrayChildFilterSchema = z.object({
  column: z.string().default(''),
  operator: ArrayChildFilterOperatorSchema.default('eq'),
  value: z.string().default(''),
});
export type ArrayChildFilter = z.infer<typeof ArrayChildFilterSchema>;

export const ArrayEmptyBehaviorSchema = z.enum(['empty_array', 'omit']);
export type ArrayEmptyBehavior = z.infer<typeof ArrayEmptyBehaviorSchema>;

export const ArrayFieldMappingRuleSchema = z.object({
  targetPath: z.string().min(1),
  childPortId: z.string().default(''),
  parentKeyColumn: z.string().default(''),
  childKeyColumn: z.string().default(''),
  emptyBehavior: ArrayEmptyBehaviorSchema.default('empty_array'),
  itemMode: z.enum(['object', 'primitive']).default('object'),
  itemMappings: z.array(FieldMappingRuleSchema).default([]),
  primitiveRule: FieldMappingRuleSchema.optional(),
  filters: z.array(ArrayChildFilterSchema).default([]),
});
export type ArrayFieldMappingRule = z.infer<typeof ArrayFieldMappingRuleSchema>;

export const SchemaDiscoverySourceSchema = z.object({
  connectionId: z.string().optional(),
  path: z.string().default('/api/v1/users?limit=1'),
  dataPath: z.string().default('$'),
  candidatePaths: z.array(z.string()).default(['$']),
  lastFetchedAt: z.string().optional(),
  sampleResponse: z.unknown().optional(),
});
export type SchemaDiscoverySource = z.infer<typeof SchemaDiscoverySourceSchema>;

export const FieldMapperConfigSchema = z.object({
  schemaSource: SchemaDiscoverySourceSchema.default({
    path: '/api/v1/users?limit=1',
    dataPath: '$',
    candidatePaths: ['$'],
  }),
  inputPorts: z.array(FieldMapperInputPortSchema).default([]),
  primaryPortId: z.string().optional(),
  primaryKeyColumn: z.string().optional(),
  failOnOrphanChildRows: z.boolean().default(false),
  targetFields: z.array(TargetFieldSchema).default([]),
  mappings: z.array(FieldMappingRuleSchema).default([]),
  arrayMappings: z.array(ArrayFieldMappingRuleSchema).default([]),
  presetId: z.string().optional(),
});
export type FieldMapperConfig = z.infer<typeof FieldMapperConfigSchema>;

// 3a. SQL Query Node (Sandboxed In-Memory Multi-CSV SQL Join & JSON Array Aggregation)
export const SqlQueryDialectSchema = z.enum(['sqlite']);
export type SqlQueryDialect = z.infer<typeof SqlQueryDialectSchema>;

export const SqlQueryInputPortSchema = z.object({
  id: z.string().min(1),
  alias: z.string().min(1),
  label: z.string().default(''),
  description: z.string().default(''),
  color: z.string().default('cyan'),
  joinKeyColumn: z.string().optional(),
});
export type SqlQueryInputPort = z.infer<typeof SqlQueryInputPortSchema>;

export const DEFAULT_SQL_QUERY = `-- Read-only in-memory SQLite 3 (JSON1 enabled: json_group_array, json_object, json)
-- Tip: Aggregate each child table by key in a CTE BEFORE LEFT JOINing to the primary table.
SELECT *
FROM requests`;

export const SqlQueryConfigSchema = z.object({
  dialect: SqlQueryDialectSchema.default('sqlite'),
  inputPorts: z.array(SqlQueryInputPortSchema).default([]),
  primaryPortId: z.string().optional(),
  primaryKeyColumn: z.string().optional(),
  outputKeyColumn: z.string().optional(),
  failOnKeyErrors: z.boolean().default(true),
  failOnOrphanChildRows: z.boolean().default(false),
  sql: z.string().default(DEFAULT_SQL_QUERY),
  parseJsonColumns: z.boolean().default(true),
  omitNullFields: z.boolean().default(false),
  timeoutMs: z.number().int().min(500).max(30000).default(5000),
  maxRows: z.number().int().min(1).max(50000).default(10000),
});
export type SqlQueryConfig = z.infer<typeof SqlQueryConfigSchema>;

// 3b. Code Node (JavaScript / Python)
export const CodeLanguageSchema = z.enum(['javascript', 'python']);
export type CodeLanguage = z.infer<typeof CodeLanguageSchema>;

export const CodeExecutionModeSchema = z.enum(['all_items', 'per_item']);
export type CodeExecutionMode = z.infer<typeof CodeExecutionModeSchema>;

export const CodeInputBindingSchema = z.object({
  name: z.string().default(''),
  value: z.string().default(''),
});
export type CodeInputBinding = z.infer<typeof CodeInputBindingSchema>;

export const DEFAULT_JS_CODE = `// Read values mapped in Inputs via \`inputs.<name>\` and return any JSON object or array
return {
  id: String(inputs.id ?? ''),
  name: String(inputs.name ?? '').trim(),
};`;

export const DEFAULT_PY_CODE = `# Read values mapped in Inputs via \`inputs.get("<name>")\` and return any dict or list
return {
    "id": str(inputs.get("id", "")),
    "name": str(inputs.get("name", "")).strip(),
}`;

// Legacy default templates kept exported for backward compatibility
export const DEFAULT_JS_ALL_ITEMS_CODE = `// Available: items (array), rows (alias), nodes (all upstream outputs), context
// Tip: return an array of items to pass downstream (e.g. to Field Mapper or Loop)
return items.map((item, index) => ({
  ...item,
  _processedIndex: index + 1,
}));`;

export const DEFAULT_JS_PER_ITEM_CODE = `// Available: item, index, originalRow, nodes (all upstream outputs), context
// Tip: return transformed object, or return null to skip/filter this row
return {
  ...item,
  _processedIndex: index + 1,
};`;

export const DEFAULT_PY_ALL_ITEMS_CODE = `# Available: items (list), rows (alias), nodes (dict of upstream outputs), context
# Tip: return a list of dicts to pass downstream (e.g. to Field Mapper or Loop)
return [
    {**item, "_processedIndex": i + 1}
    for i, item in enumerate(items)
]`;

export const DEFAULT_PY_PER_ITEM_CODE = `# Available: item (dict), index (int), original_row (dict), nodes (dict), context
# Tip: return a dict, or return None to skip/filter this row
return {
    **item,
    "_processedIndex": index + 1,
}`;

export const CodeNodeConfigSchema = z.object({
  language: CodeLanguageSchema.default('javascript'),
  inputs: z.array(CodeInputBindingSchema).default([]),
  mode: CodeExecutionModeSchema.default('all_items'),
  timeoutMs: z.number().int().min(500).max(60000).default(10000),
  code: z.string().default(DEFAULT_JS_CODE),
});
export type CodeNodeConfig = z.infer<typeof CodeNodeConfigSchema>;

export interface CodeExecutionErrorDetails {
  name: string;
  message: string;
  line?: number;
  column?: number;
  snippet?: string;
  stack?: string;
  logs: string[];
  durationMs: number;
  language: CodeLanguage;
}

// 3c. Custom Reusable Node & ComfyUI-Style Composite Component (Human or AI Agent via MCP)
export const ReviewStatusSchema = z.enum(['pending_review', 'approved', 'rejected']);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

export const CustomNodeKindSchema = z.enum(['code', 'composite']);
export type CustomNodeKind = z.infer<typeof CustomNodeKindSchema>;

export const ComponentPortSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  description: z.string().default(''),
  color: z.string().default('indigo'),
});
export type ComponentPort = z.infer<typeof ComponentPortSchema>;

export const CustomNodeParamSchema = z.object({
  name: z.string().min(1),
  label: z.string().default(''),
  type: z.enum(['string', 'number', 'boolean', 'select', 'json']).default('string'),
  required: z.boolean().default(false),
  defaultValue: z.string().default(''),
  description: z.string().default(''),
  options: z.array(z.string()).default([]),
});
export type CustomNodeParam = z.infer<typeof CustomNodeParamSchema>;

export const CustomNodeInstanceConfigSchema = z.object({
  customNodeId: z.string().default(''),
  customNodeName: z.string().default(''),
  kind: CustomNodeKindSchema.optional(),
  params: z.record(z.unknown()).default({}),
});
export type CustomNodeInstanceConfig = z.infer<typeof CustomNodeInstanceConfigSchema>;

// 3d. Component Boundary Nodes (used inside Composite Component subgraphs)
export const ComponentInputConfigSchema = z.object({
  ports: z
    .array(ComponentPortSchema)
    .default([{ id: 'in', label: 'In', description: '', color: 'indigo' }]),
  sampleInput: z.record(z.unknown()).default({}),
});
export type ComponentInputConfig = z.infer<typeof ComponentInputConfigSchema>;

export const ComponentOutputConfigSchema = z.object({
  portId: z.string().default('out'),
  portLabel: z.string().default('Out'),
  color: z.string().default('emerald'),
  outputExpression: z.string().default('{{input}}'),
});
export type ComponentOutputConfig = z.infer<typeof ComponentOutputConfigSchema>;

// 4. Loop Node
export const LoopConfigSchema = z.object({
  sourceExpression: z.string().default(''),
  concurrency: z.number().int().min(1).max(20).default(1),
  delayMs: z.number().int().min(0).max(60000).default(150),
  stopOnConsecutiveErrors: z.number().int().min(0).max(1000).default(5),
  continueOnError: z.boolean().default(true),
});
export type LoopConfig = z.infer<typeof LoopConfigSchema>;

// 5. If Condition Node
export const ConditionOperatorSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'not_contains',
  'is_empty',
  'is_not_empty',
  'in_range',
]);
export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;

export const ConditionRuleSchema = z.object({
  left: z.string().default(''),
  operator: ConditionOperatorSchema.default('eq'),
  right: z.string().default(''),
});
export type ConditionRule = z.infer<typeof ConditionRuleSchema>;

export const IfConditionConfigSchema = z.object({
  combinator: z.enum(['AND', 'OR']).default('AND'),
  conditions: z.array(ConditionRuleSchema).default([
    { left: '{{http_1.status}}', operator: 'in_range', right: '200..299' },
  ]),
});
export type IfConditionConfig = z.infer<typeof IfConditionConfigSchema>;

// 5b. Switch Multi-Branch Router Node
export const SwitchCaseSchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  operator: ConditionOperatorSchema.default('eq'),
  value: z.string().default(''),
});
export type SwitchCase = z.infer<typeof SwitchCaseSchema>;

export const SwitchConfigSchema = z.object({
  valueExpression: z.string().default('{{input.role}}'),
  cases: z.array(SwitchCaseSchema).default([
    { id: 'case_1', label: 'Case 1', operator: 'eq', value: 'ROLE_ADMIN' },
    { id: 'case_2', label: 'Case 2', operator: 'eq', value: 'ROLE_USER' },
  ]),
});
export type SwitchConfig = z.infer<typeof SwitchConfigSchema>;

// 5c. Set / Edit Fields (No-Code Transform Node)
export const SetFieldAssignmentSchema = z.object({
  key: z.string().default(''),
  value: z.string().default(''),
  valueType: z.enum(['auto', 'string', 'number', 'boolean', 'json']).default('auto'),
});
export type SetFieldAssignment = z.infer<typeof SetFieldAssignmentSchema>;

export const SetFieldsConfigSchema = z.object({
  keepExisting: z.boolean().default(true),
  fields: z.array(SetFieldAssignmentSchema).default([
    { key: 'normalizedEmail', value: '{{input.email | trim | lower}}', valueType: 'string' },
  ]),
});
export type SetFieldsConfig = z.infer<typeof SetFieldsConfigSchema>;

// 5d. Wait / Delay Node
export const WaitConfigSchema = z.object({
  delayMs: z.number().int().min(0).max(60000).default(1000),
  note: z.string().default(''),
});
export type WaitConfig = z.infer<typeof WaitConfigSchema>;

// 5e. Sticky Note / Section Frame (Canvas Documentation & Grouping — never executes)
export const StickyNoteColorSchema = z.enum([
  'amber',
  'sky',
  'emerald',
  'rose',
  'violet',
  'cyan',
  'slate',
]);
export type StickyNoteColor = z.infer<typeof StickyNoteColorSchema>;

export const StickyNoteVariantSchema = z.enum(['note', 'section']);
export type StickyNoteVariant = z.infer<typeof StickyNoteVariantSchema>;

export const StickyNoteBadgeSchema = z.enum([
  'note',
  'warning',
  'done',
  'wip',
  'spec',
  'ref',
  'none',
]);
export type StickyNoteBadge = z.infer<typeof StickyNoteBadgeSchema>;

export const StickyNoteFontSizeSchema = z.enum(['sm', 'md', 'lg']);
export type StickyNoteFontSize = z.infer<typeof StickyNoteFontSizeSchema>;

export const StickyNoteConfigSchema = z.object({
  title: z.string().default('Note'),
  text: z.string().default('อธิบายขั้นตอนหรือเงื่อนไขของ Workflow ที่นี่...'),
  color: StickyNoteColorSchema.default('amber'),
  variant: StickyNoteVariantSchema.default('note'),
  badge: StickyNoteBadgeSchema.default('note'),
  fontSize: StickyNoteFontSizeSchema.default('sm'),
  collapsed: z.boolean().default(false),
  pinned: z.boolean().default(false),
  width: z.number().min(180).max(2400).default(280),
  height: z.number().min(90).max(1800).default(160),
});
export type StickyNoteConfig = z.infer<typeof StickyNoteConfigSchema>;

// 6. Merge / Collect Node
export const MergeConfigSchema = z.object({
  mode: z.enum(['collect', 'combine']).default('collect'),
  includeOriginalRow: z.boolean().default(true),
  extraFields: z
    .array(
      z.object({
        key: z.string(),
        expression: z.string(),
      })
    )
    .default([]),
});
export type MergeConfig = z.infer<typeof MergeConfigSchema>;

// 7. HTTP Request Node
export const KeyValuePairSchema = z.object({
  key: z.string(),
  value: z.string(),
  enabled: z.boolean().default(true),
});
export type KeyValuePair = z.infer<typeof KeyValuePairSchema>;

export const MultipartFieldSchema = z.object({
  key: z.string().default('file'),
  type: z.enum(['text', 'file']).default('text'),
  enabled: z.boolean().default(true),
  value: z.string().default(''),
  fileSource: z.enum(['uploaded', 'base64', 'url', 'local_path']).default('uploaded'),
  fileId: z.string().default(''),
  fileName: z.string().default(''),
  mimeType: z.string().default(''),
  base64Data: z.string().default(''),
  fileUrl: z.string().default(''),
  localPath: z.string().default(''),
});
export type MultipartField = z.infer<typeof MultipartFieldSchema>;

export interface LocalAllowedRootEntry {
  path: string;
  exists: boolean;
  source: 'env' | 'settings';
}

export interface LocalFileRootsConfig {
  configuredRoots: string[];
  envRoots: string[];
  effectiveRoots: LocalAllowedRootEntry[];
  maxFileMb: number;
}

export interface UploadedFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export const HttpRequestConfigSchema = z.object({
  connectionId: z.string().optional(),
  wikiPageId: z.string().optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'),
  path: z.string().default('/api/v1/users'),
  queryParams: z.array(KeyValuePairSchema).default([]),
  headers: z.array(KeyValuePairSchema).default([]),
  bodyMode: z.enum(['mapped', 'json', 'multipart', 'none']).default('mapped'),
  bodyExpression: z.string().default('{{input}}'),
  rawBody: z.string().default('{}'),
  multipartFields: z.array(MultipartFieldSchema).default([]),
  timeoutMs: z.number().int().min(500).max(120000).default(15000),
  retries: z.number().int().min(0).max(5).default(0),
  retryDelayMs: z.number().int().min(100).max(30000).default(1000),
});
export type HttpRequestConfig = z.infer<typeof HttpRequestConfigSchema>;

// 7b. Database Operation Node (PostgreSQL / MySQL / SQLite / MS SQL Server)
export const DbOperationTypeSchema = z.enum(['select', 'insert', 'update', 'delete', 'raw_sql']);
export type DbOperationType = z.infer<typeof DbOperationTypeSchema>;

export const DbValueTypeSchema = z.enum(['auto', 'string', 'number', 'boolean', 'null', 'json']);
export type DbValueType = z.infer<typeof DbValueTypeSchema>;

export const DbColumnValueSchema = z.object({
  column: z.string().default(''),
  value: z.string().default(''),
  valueType: DbValueTypeSchema.default('auto'),
});
export type DbColumnValue = z.infer<typeof DbColumnValueSchema>;

export const DbWhereOperatorSchema = z.enum([
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'LIKE',
  'IN',
  'IS NULL',
  'IS NOT NULL',
]);
export type DbWhereOperator = z.infer<typeof DbWhereOperatorSchema>;

export const DbWhereClauseSchema = z.object({
  column: z.string().default(''),
  operator: DbWhereOperatorSchema.default('='),
  value: z.string().default(''),
  valueType: DbValueTypeSchema.default('auto'),
});
export type DbWhereClause = z.infer<typeof DbWhereClauseSchema>;

export const DbRawParamSchema = z.object({
  name: z.string().default(''),
  value: z.string().default(''),
  valueType: DbValueTypeSchema.default('auto'),
});
export type DbRawParam = z.infer<typeof DbRawParamSchema>;

export const DbOperationConfigSchema = z.object({
  connectionId: z.string().optional(),
  operation: DbOperationTypeSchema.default('select'),
  table: z.string().default(''),
  selectColumns: z.string().default('*'),
  columns: z.array(DbColumnValueSchema).default([]),
  where: z.array(DbWhereClauseSchema).default([]),
  orderBy: z.string().default(''),
  limit: z.number().int().min(0).max(10000).default(100),
  returning: z.boolean().default(true),
  allowBulkWithoutWhere: z.boolean().default(false),
  rawSql: z.string().default('SELECT * FROM demo_customers LIMIT 20'),
  rawParams: z.array(DbRawParamSchema).default([]),
  timeoutMs: z.number().int().min(500).max(120000).default(15000),
});
export type DbOperationConfig = z.infer<typeof DbOperationConfigSchema>;

export function isMutatingDbSql(sql: string): boolean {
  const cleaned = sql
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  if (!cleaned) return false;
  // Multi-statement SQL or any DDL/DML keyword is conservatively treated as mutating
  const strippedTrailingSemi = cleaned.replace(/;\s*$/, '');
  if (strippedTrailingSemi.includes(';')) return true;
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|MERGE|EXEC|EXECUTE|GRANT|REVOKE|CALL)\b/i.test(strippedTrailingSemi)) {
    return true;
  }
  return !/^(SELECT|WITH|SHOW|EXPLAIN|DESCRIBE|DESC|PRAGMA)\b/i.test(strippedTrailingSemi);
}

export function isMutatingDbOperation(cfg: Partial<DbOperationConfig>): boolean {
  const op = cfg.operation ?? 'select';
  if (op === 'insert' || op === 'update' || op === 'delete') return true;
  if (op === 'raw_sql') return isMutatingDbSql(String(cfg.rawSql ?? ''));
  return false;
}

// 8. Export Excel / CSV Node
export const ExportExtractFieldSchema = z.object({
  columnName: z.string(),
  path: z.string(),
});
export type ExportExtractField = z.infer<typeof ExportExtractFieldSchema>;

export const ExportFormatSchema = z.enum(['xlsx', 'csv', 'csv_zip']);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export const ExportDataSourceSchema = z.enum(['auto', 'upstream_items', 'execution_logs']);
export type ExportDataSource = z.infer<typeof ExportDataSourceSchema>;

export const ExportArrayModeSchema = z.enum(['multi_sheet', 'delimiter', 'json', 'explode']);
export type ExportArrayMode = z.infer<typeof ExportArrayModeSchema>;

export const ExportExcelConfigSchema = z.object({
  format: ExportFormatSchema.default('xlsx'),
  fileName: z.string().default('execution-report'),
  dataSource: ExportDataSourceSchema.default('auto'),
  arrayMode: ExportArrayModeSchema.default('multi_sheet'),
  parentKeyField: z.string().default(''),
  arrayDelimiter: z.string().default('; '),
  flattenNestedObjects: z.boolean().default(true),
  includeArrayCounts: z.boolean().default(true),
  explodeField: z.string().default(''),
  preserveLeadingZeros: z.boolean().default(true),
  includeOriginalFields: z.boolean().default(true),
  includeMetaColumns: z.boolean().default(true),
  extractResponseFields: z.array(ExportExtractFieldSchema).default([]),
});
export type ExportExcelConfig = z.infer<typeof ExportExcelConfigSchema>;

export type NodeConfigMap = {
  excel_input: ExcelInputConfig;
  manual_form: ManualFormConfig;
  field_mapper: FieldMapperConfig;
  sql_query: SqlQueryConfig;
  code: CodeNodeConfig;
  custom_node: CustomNodeInstanceConfig;
  loop: LoopConfig;
  if_condition: IfConditionConfig;
  switch: SwitchConfig;
  set_fields: SetFieldsConfig;
  wait: WaitConfig;
  merge: MergeConfig;
  http_request: HttpRequestConfig;
  db_operation: DbOperationConfig;
  export_excel: ExportExcelConfig;
  sticky_note: StickyNoteConfig;
  component_input: ComponentInputConfig;
  component_output: ComponentOutputConfig;
};

// Graph structures (compatible with React Flow)
export const WorkflowNodeSchema = z.object({
  id: z.string(),
  type: NodeTypeSchema,
  position: z.object({
    x: z.number(),
    y: z.number(),
  }),
  data: z.object({
    label: z.string(),
    nodeNumber: z.number().int().positive().optional(),
    disabled: z.boolean().optional(),
    pinnedOutput: z.unknown().optional(),
    note: z.string().optional(),
    showNoteOnCanvas: z.boolean().optional(),
    config: z.record(z.unknown()),
  }),
});
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const WorkflowEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  label: z.string().optional(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowGraphSchema = z.object({
  nodes: z.array(WorkflowNodeSchema),
  edges: z.array(WorkflowEdgeSchema),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

// Flexible graph/patch schemas (used by MCP authoring tools where position & edge.id are optional)
export const FlexibleWorkflowNodeSchema = z.object({
  id: z.string().min(1),
  type: NodeTypeSchema,
  position: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  data: z.object({
    label: z.string(),
    nodeNumber: z.number().int().positive().optional(),
    disabled: z.boolean().optional(),
    pinnedOutput: z.unknown().optional(),
    note: z.string().optional(),
    showNoteOnCanvas: z.boolean().optional(),
    config: z.record(z.unknown()).default({}),
  }),
});

export const FlexibleWorkflowEdgeSchema = z.object({
  id: z.string().optional(),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  label: z.string().optional(),
});

export const FlexibleWorkflowGraphSchema = z.object({
  nodes: z.array(FlexibleWorkflowNodeSchema),
  edges: z.array(FlexibleWorkflowEdgeSchema),
});

export const WorkflowPatchNodeSchema = z.object({
  id: z.string().min(1),
  type: NodeTypeSchema.optional(),
  position: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  replaceConfig: z.boolean().optional(),
  data: z
    .object({
      label: z.string().optional(),
      nodeNumber: z.number().int().positive().optional(),
      disabled: z.boolean().optional(),
      pinnedOutput: z.unknown().optional(),
      note: z.string().optional(),
      showNoteOnCanvas: z.boolean().optional(),
      config: z.record(z.unknown()).optional(),
    })
    .optional(),
});

export const CustomNodeDefinitionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(''),
  kind: CustomNodeKindSchema.default('code'),
  category: z.enum(['Input', 'Transform', 'Control', 'Action', 'Output']).default('Transform'),
  color: z.string().default('fuchsia'),
  language: CodeLanguageSchema.default('javascript'),
  mode: CodeExecutionModeSchema.default('all_items'),
  timeoutMs: z.number().int().min(500).max(60000).default(10000),
  paramsSchema: z.array(CustomNodeParamSchema).default([]),
  code: z.string().default(''),
  inputPorts: z
    .array(ComponentPortSchema)
    .default([{ id: 'in', label: 'In', description: '', color: 'indigo' }]),
  outputPorts: z
    .array(ComponentPortSchema)
    .default([{ id: 'out', label: 'Out', description: '', color: 'indigo' }]),
  subGraph: WorkflowGraphSchema.optional(),
  sampleInput: z.array(z.unknown()).default([]),
  lastTestOutput: z.unknown().optional(),
  reviewStatus: ReviewStatusSchema.default('pending_review'),
  createdBy: z.string().default('human'),
  reviewNote: z.string().default(''),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomNodeDefinition = z.infer<typeof CustomNodeDefinitionSchema>;

export const NotifyOnSchema = z.enum(['never', 'errors_only', 'always']);
export type NotifyOn = z.infer<typeof NotifyOnSchema>;

export interface WorkflowAutomationSettings {
  scheduleEnabled: boolean;
  scheduleCron: string;
  webhookEnabled: boolean;
  webhookToken?: string;
  notifyWebhookUrl: string;
  notifyOn: NotifyOn;
}

export const ProjectColorSchema = z.enum([
  'indigo',
  'emerald',
  'sky',
  'amber',
  'rose',
  'violet',
  'cyan',
  'slate',
]);
export type ProjectColor = z.infer<typeof ProjectColorSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(''),
  color: ProjectColorSchema.default('indigo'),
  workflowCount: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

export interface Workflow {
  id: string;
  name: string;
  description: string;
  projectId?: string | null;
  graph: WorkflowGraph;
  isLocked: boolean;
  defaultEnv: EnvType;
  reviewStatus: ReviewStatus;
  reviewNote: string;
  approvedFingerprint?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  createdBy: string | null;
  /** Optimistic-concurrency token; bumps only on canvas-content writes. */
  revision: number;
  scheduleEnabled?: boolean;
  scheduleCron?: string;
  webhookEnabled?: boolean;
  notifyWebhookUrl?: string;
  notifyOn?: NotifyOn;
  createdAt: string;
  updatedAt: string;
}

/** Workflow without its (potentially tens-of-MB) graph; used by list/save responses with `?graph=none`. */
export type WorkflowListItem = Omit<Workflow, 'graph'> & {
  nodeCount: number;
  edgeCount: number;
};

export function toWorkflowListItem(wf: Workflow): WorkflowListItem {
  const { graph, ...meta } = wf;
  return { ...meta, nodeCount: graph.nodes.length, edgeCount: graph.edges.length };
}

export interface WorkflowVersion {
  id: string;
  workflowId: string;
  versionNumber: number;
  name: string;
  graph: WorkflowGraph;
  changeSummary: string;
  createdBy: string | null;
  createdAt: string;
}

export type WorkflowVersionSummary = Omit<WorkflowVersion, 'graph'> & {
  nodeCount: number;
  edgeCount: number;
};

export interface WorkflowVersionDiff {
  fromVersion: number;
  toVersion: number;
  addedNodes: Array<{ id: string; label: string; type: NodeType }>;
  removedNodes: Array<{ id: string; label: string; type: NodeType }>;
  modifiedNodes: Array<{ id: string; label: string; type: NodeType; changes: string[] }>;
  edgesAdded: number;
  edgesRemoved: number;
}

// =========================================================================
// Review AI Changes: Separate Drafts, Secret-Safe Diff, Trace Evidence & Decisions
// =========================================================================
export const WorkflowDraftStatusSchema = z.enum([
  'pending_review',
  'approved',
  'changes_requested',
  'needs_re_review',
]);
export type WorkflowDraftStatus = z.infer<typeof WorkflowDraftStatusSchema>;

export const WorkflowReviewDecisionTypeSchema = z.enum([
  'submitted',
  'approved',
  'changes_requested',
  'invalidated',
]);
export type WorkflowReviewDecisionType = z.infer<typeof WorkflowReviewDecisionTypeSchema>;

export interface WorkflowDraftSnapshot {
  name: string;
  description: string;
  defaultEnv: EnvType;
  graph: WorkflowGraph;
}

export interface WorkflowReviewDecisionRecord {
  id: string;
  draftId: string;
  workflowId: string;
  draftRevision: number;
  decision: WorkflowReviewDecisionType;
  actor: string;
  actorType: 'human' | 'agent' | 'system';
  note: string;
  approvalFingerprint: string;
  targetEnv: EnvType;
  createdAt: string;
}

export interface CodeDiffLine {
  kind: 'context' | 'added' | 'removed';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface FieldDiffEntry {
  path: string;
  label: string;
  category:
    | 'general'
    | 'join_key'
    | 'mapping'
    | 'condition'
    | 'destination'
    | 'code'
    | 'sql'
    | 'security'
    | 'data';
  before: unknown;
  after: unknown;
  severity: 'info' | 'warning' | 'critical';
  codeDiff?: CodeDiffLine[];
}

export interface NodeDiffEntry {
  id: string;
  type: NodeType;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  baseLabel?: string;
  draftLabel?: string;
  baseNode?: WorkflowNode;
  draftNode?: WorkflowNode;
  fieldDiffs: FieldDiffEntry[];
  destinationChanged: boolean;
  isProdEscalation: boolean;
  summary: string;
}

export interface EdgeDiffEntry {
  id: string;
  key: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
  status: 'added' | 'removed' | 'unchanged';
}

export interface DestinationImpact {
  nodeId: string;
  nodeLabel: string;
  nodeType: 'http_request' | 'db_operation';
  env: EnvType;
  methodOrOp: string;
  connectionId?: string;
  connectionName: string;
  targetUrlOrDb: string;
  isMutating: boolean;
  isProd: boolean;
  diffStatus: 'added' | 'modified' | 'unchanged';
  changedFrom?: {
    env: EnvType;
    methodOrOp: string;
    connectionName: string;
    targetUrlOrDb: string;
  } | null;
}

export interface ReviewRiskAlert {
  code:
    | 'env_prod_escalation'
    | 'connection_prod_escalation'
    | 'destination_changed'
    | 'mutating_action_added'
    | 'code_changed'
    | 'join_key_changed'
    | 'approval_invalidated';
  severity: 'warning' | 'critical';
  title: string;
  detail: string;
  nodeId?: string;
}

export interface DataScopeSummary {
  baseTotalRows: number;
  draftTotalRows: number;
  changed: boolean;
  tables: Array<{
    nodeId: string;
    label: string;
    fileName?: string;
    baseRowCount: number;
    draftRowCount: number;
  }>;
}

export interface WorkflowChangeDiff {
  envChange: {
    from: EnvType;
    to: EnvType;
    changed: boolean;
    isProdEscalation: boolean;
  };
  nameChange?: { from: string; to: string } | null;
  descriptionChange?: { from: string; to: string } | null;
  riskAlerts: ReviewRiskAlert[];
  nodeDiffs: NodeDiffEntry[];
  edgeDiffs: EdgeDiffEntry[];
  destinations: DestinationImpact[];
  dataScope: DataScopeSummary;
  stats: {
    addedNodes: number;
    removedNodes: number;
    modifiedNodes: number;
    unchangedNodes: number;
    addedEdges: number;
    removedEdges: number;
    totalFieldChanges: number;
  };
}

export interface WorkflowChangeDraft {
  id: string;
  workflowId: string;
  status: WorkflowDraftStatus;
  draftRevision: number;
  baseVersionNumber: number;
  aiSummary: string;
  createdBy: string;
  baseSnapshot: WorkflowDraftSnapshot;
  draftSnapshot: WorkflowDraftSnapshot;
  currentFingerprint: string;
  approvedFingerprint: string | null;
  approvedRevision: number | null;
  approvedBy: string | null;
  approvedAt: string | null;
  approvedWorkflowVersionId: string | null;
  isApprovalValid: boolean;
  invalidationReasons: string[];
  lastDecisionNote: string;
  lastDecidedBy: string | null;
  lastDecidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  diff?: WorkflowChangeDiff;
  decisions?: WorkflowReviewDecisionRecord[];
}

export interface DraftTraceSourceTable {
  nodeId: string;
  nodeLabel: string;
  fileName?: string;
  totalRows: number;
  matchedRowCount: number;
  columns: string[];
  matchedRows: Record<string, unknown>[];
}

export interface DraftTraceRequestPreview {
  kind: 'http' | 'database';
  env: EnvType;
  methodOrOp: string;
  connectionName: string;
  targetUrlOrDb: string;
  maskedHeaders?: Record<string, string>;
  body?: unknown;
  sql?: string;
  params?: unknown[];
  isMutating: boolean;
  outboundSent: false;
}

export interface DraftTraceStep {
  nodeId: string;
  nodeNumber?: number;
  nodeLabel: string;
  nodeType: NodeType;
  diffStatus: 'added' | 'removed' | 'modified' | 'unchanged';
  traceStatus: 'simulated' | 'preview_only' | 'skipped' | 'untested' | 'error';
  summary: string;
  reason?: string;
  outputSample?: unknown;
  arrayLengths?: Record<string, number>;
  requestPreview?: DraftTraceRequestPreview;
  diagnosticsSummary?: {
    payloadCount?: number;
    emptyPrimaryKeys?: number;
    duplicatePrimaryKeys?: number;
    orphanChildRows?: number;
    parentsWithoutChildren?: number;
  };
}

export interface DraftTracePreviewResult {
  workflowId: string;
  draftId: string | null;
  draftRevision: number | null;
  env: EnvType;
  outboundHttpRequestsSent: 0;
  outboundDbWritesSent: 0;
  selectedReferenceId: string | null;
  availableReferenceIds: string[];
  sourceTables: DraftTraceSourceTable[];
  steps: DraftTraceStep[];
  finalPayloads: Array<{
    nodeId: string;
    nodeLabel: string;
    nodeType: 'http_request' | 'db_operation' | 'field_mapper' | 'sql_query';
    env: EnvType;
    methodOrOp?: string;
    targetUrlOrDb?: string;
    maskedHeaders?: Record<string, string>;
    payload: unknown;
    arrayLengths: Record<string, number>;
  }>;
  testedSummary: {
    simulatedCount: number;
    previewOnlyCount: number;
    skippedCount: number;
    untestedCount: number;
    errorCount: number;
  };
  untestedNodes: Array<{
    nodeId: string;
    nodeLabel: string;
    nodeType: NodeType;
    reason: string;
  }>;
  durationMs: number;
}

export const UserRoleSchema = z.enum(['admin', 'builder', 'operator']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// API Wiki (Knowledge Bookshelf) & Node Comments
export const WikiPageTypeSchema = z.enum(['guide', 'endpoint']);
export type WikiPageType = z.infer<typeof WikiPageTypeSchema>;

export const WikiSourceSchema = z.enum([
  'official_docs',
  'network_capture',
  'agent_discovered',
  'other',
]);
export type WikiSource = z.infer<typeof WikiSourceSchema>;

export const WikiVerificationStatusSchema = z.enum([
  'verified',
  'ai_draft',
  'updated_by_ai',
]);
export type WikiVerificationStatus = z.infer<typeof WikiVerificationStatusSchema>;

export const WikiHttpMethodSchema = z.enum([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);
export type WikiHttpMethod = z.infer<typeof WikiHttpMethodSchema>;

export const WikiHeaderSpecSchema = z.object({
  key: z.string().min(1),
  required: z.boolean().default(false),
  description: z.string().default(''),
  sampleValue: z.string().default(''),
});
export type WikiHeaderSpec = z.infer<typeof WikiHeaderSpecSchema>;

export const WikiQueryParamSpecSchema = z.object({
  key: z.string().min(1),
  required: z.boolean().default(false),
  type: z.enum(['string', 'number', 'boolean', 'array', 'json']).default('string'),
  description: z.string().default(''),
  sampleValue: z.string().default(''),
});
export type WikiQueryParamSpec = z.infer<typeof WikiQueryParamSpecSchema>;

export const WikiShelfSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string().default(''),
  color: ProjectColorSchema.default('indigo'),
  icon: z.string().default('book'),
  connectionId: z.string().nullable().optional().default(null),
  connectionName: z.string().nullable().optional(),
  overviewNotes: z.string().default(''),
  pageCount: z.number().int().nonnegative().optional(),
  unverifiedCount: z.number().int().nonnegative().optional(),
  createdBy: z.string().default('human'),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WikiShelf = z.infer<typeof WikiShelfSchema>;

export const WikiWorkflowUsageSchema = z.object({
  workflowId: z.string(),
  workflowName: z.string(),
  nodeId: z.string(),
  nodeLabel: z.string(),
  matchType: z.enum(['linked', 'path_match']).default('linked'),
});
export type WikiWorkflowUsage = z.infer<typeof WikiWorkflowUsageSchema>;

export const WikiPageSchema = z.object({
  id: z.string(),
  shelfId: z.string(),
  shelfName: z.string().optional(),
  title: z.string().min(1),
  section: z.string().default(''),
  pageType: WikiPageTypeSchema.default('endpoint'),
  source: WikiSourceSchema.default('official_docs'),
  httpMethod: WikiHttpMethodSchema.nullable().optional().default(null),
  path: z.string().default(''),
  queryParams: z.array(WikiQueryParamSpecSchema).default([]),
  requiredHeaders: z.array(WikiHeaderSpecSchema).default([]),
  requestSampleJson: z.string().default(''),
  responseSampleJson: z.string().default(''),
  tags: z.array(z.string()).default([]),
  content: z.string().default(''),
  verificationStatus: WikiVerificationStatusSchema.default('verified'),
  lastVerifiedAt: z.string().nullable().optional().default(null),
  verifiedBy: z.string().nullable().optional().default(null),
  createdBy: z.string().default('human'),
  updatedBy: z.string().default('human'),
  revisionCount: z.number().int().nonnegative().optional(),
  usages: z.array(WikiWorkflowUsageSchema).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WikiPage = z.infer<typeof WikiPageSchema>;

export interface WikiPageSummary {
  id: string;
  shelfId: string;
  shelfName?: string;
  title: string;
  section: string;
  pageType: WikiPageType;
  source: WikiSource;
  httpMethod: WikiHttpMethod | null;
  path: string;
  tags: string[];
  summary: string;
  verificationStatus: WikiVerificationStatus;
  lastVerifiedAt: string | null;
  createdBy: string;
  updatedBy: string;
  updatedAt: string;
}

export const WikiPageRevisionSnapshotSchema = z.object({
  title: z.string(),
  section: z.string().default(''),
  pageType: WikiPageTypeSchema.default('endpoint'),
  source: WikiSourceSchema.default('official_docs'),
  httpMethod: WikiHttpMethodSchema.nullable().optional().default(null),
  path: z.string().default(''),
  queryParams: z.array(WikiQueryParamSpecSchema).default([]),
  requiredHeaders: z.array(WikiHeaderSpecSchema).default([]),
  requestSampleJson: z.string().default(''),
  responseSampleJson: z.string().default(''),
  tags: z.array(z.string()).default([]),
  content: z.string().default(''),
});
export type WikiPageRevisionSnapshot = z.infer<typeof WikiPageRevisionSnapshotSchema>;

export const WikiPageRevisionSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  revisionNumber: z.number().int().positive(),
  snapshot: WikiPageRevisionSnapshotSchema,
  changeSummary: z.string().default(''),
  author: z.string().default('human'),
  authorType: z.enum(['human', 'agent']).default('human'),
  createdAt: z.string(),
});
export type WikiPageRevision = z.infer<typeof WikiPageRevisionSchema>;

export const WikiExportPageSchema = z.object({
  title: z.string().min(1),
  section: z.string().default(''),
  pageType: WikiPageTypeSchema.default('endpoint'),
  source: WikiSourceSchema.default('official_docs'),
  httpMethod: WikiHttpMethodSchema.nullable().optional().default(null),
  path: z.string().default(''),
  queryParams: z.array(WikiQueryParamSpecSchema).default([]),
  requiredHeaders: z.array(WikiHeaderSpecSchema).default([]),
  requestSampleJson: z.string().default(''),
  responseSampleJson: z.string().default(''),
  tags: z.array(z.string()).default([]),
  content: z.string().default(''),
  verificationStatus: WikiVerificationStatusSchema.default('verified'),
  lastVerifiedAt: z.string().nullable().optional().default(null),
});
export type WikiExportPage = z.infer<typeof WikiExportPageSchema>;

export const WikiExportShelfSchema = z.object({
  name: z.string().min(1),
  slug: z.string().optional(),
  description: z.string().default(''),
  color: ProjectColorSchema.default('indigo'),
  icon: z.string().default('book'),
  connectionName: z.string().nullable().optional(),
  overviewNotes: z.string().default(''),
  pages: z.array(WikiExportPageSchema).default([]),
});
export type WikiExportShelf = z.infer<typeof WikiExportShelfSchema>;

export const WikiExportBundleSchema = z.object({
  schemaVersion: z.literal('1.0').default('1.0'),
  exportedAt: z.string().optional(),
  shelves: z.array(WikiExportShelfSchema).default([]),
});
export type WikiExportBundle = z.infer<typeof WikiExportBundleSchema>;

export const NodeCommentAuthorTypeSchema = z.enum(['human', 'agent']);
export type NodeCommentAuthorType = z.infer<typeof NodeCommentAuthorTypeSchema>;

export const WorkflowNodeCommentSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  nodeId: z.string(),
  author: z.string().default('human'),
  authorType: NodeCommentAuthorTypeSchema.default('human'),
  body: z.string().min(1),
  pinned: z.boolean().default(false),
  resolved: z.boolean().default(false),
  resolvedBy: z.string().nullable().optional().default(null),
  resolvedAt: z.string().nullable().optional().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkflowNodeComment = z.infer<typeof WorkflowNodeCommentSchema>;

export const WorkflowExportNodeCommentSchema = z.object({
  nodeId: z.string(),
  author: z.string().default('human'),
  authorType: NodeCommentAuthorTypeSchema.default('human'),
  body: z.string().min(1),
  pinned: z.boolean().default(false),
  resolved: z.boolean().default(false),
  createdAt: z.string().optional(),
});
export type WorkflowExportNodeComment = z.infer<typeof WorkflowExportNodeCommentSchema>;

export interface NodeCommentSummary {
  total: number;
  unresolved: number;
  pinnedCount: number;
  latestComment?: {
    author: string;
    authorType: NodeCommentAuthorType;
    body: string;
    createdAt: string;
    pinned: boolean;
  } | null;
}

export const ConnectionRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(''),
  kind: ConnectionKindSchema.default('http'),
  dialect: DbDialectSchema.optional(),
  headerKeys: z.array(z.string()).default([]),
});
export type ConnectionRef = z.infer<typeof ConnectionRefSchema>;

export const WorkflowExportBundleSchema = z.object({
  schemaVersion: z.literal('1.0').default('1.0'),
  exportedAt: z.string().optional(),
  strippedExcelRows: z.boolean().default(false),
  workflow: z.object({
    name: z.string().min(1),
    description: z.string().default(''),
    projectName: z.string().nullable().optional(),
    defaultEnv: EnvTypeSchema.default('DEV'),
    graph: WorkflowGraphSchema,
  }),
  customNodes: z.array(CustomNodeDefinitionSchema).default([]),
  connectionRefs: z.array(ConnectionRefSchema).default([]),
  nodeComments: z.array(WorkflowExportNodeCommentSchema).default([]),
});
export type WorkflowExportBundle = z.infer<typeof WorkflowExportBundleSchema>;

export interface MappingPreset {
  id: string;
  name: string;
  description: string;
  targetFields: TargetField[];
  mappings: FieldMappingRule[];
  arrayMappings?: ArrayFieldMappingRule[];
  createdAt: string;
  updatedAt: string;
}

export type ExecutionMode =
  | 'full'
  | 'run_to_node'
  | 'test_first_row'
  | 'retry_failed'
  | 'dry_run'
  | 'resume_incomplete';
export type ExecutionStatus = 'running' | 'paused' | 'completed' | 'failed' | 'stopped';
export type ItemStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'stopped';
export type TriggerType = 'manual' | 'schedule' | 'webhook' | 'mcp';

export interface ExecutionItemPatch {
  id: string;
  executionId: string;
  itemLogId: string;
  itemIndex: number;
  previousPayload: unknown;
  nextPayload: unknown;
  changedPaths: string[];
  reason: string;
  patchedBy: string;
  actorType: 'mcp' | 'human';
  createdAt: string;
}

export interface ExecutionFailureSampleItem {
  itemId: string;
  itemIndex: number;
  loopNodeId: string;
  mappedPayload: unknown;
  requestUrl: string | null;
  requestBody: unknown;
  responseBody: unknown;
  errorMessage: string | null;
  failedStepIndex: number | null;
  succeededStepsCount: number;
  patchCount: number;
}

export interface ExecutionFailureGroup {
  groupKey: string;
  failedNodeId: string;
  failedNodeLabel: string;
  failedNodeType: NodeType | string | null;
  httpMethod: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  field: string | null;
  summary: string;
  sampleMessage: string;
  count: number;
  itemIds: string[];
  itemIndices: number[];
  sampleItems: ExecutionFailureSampleItem[];
}

export interface ExecutionFailureSummary {
  executionId: string;
  workflowId: string;
  workflowName: string;
  env: EnvType;
  mode: ExecutionMode;
  status: ExecutionStatus;
  totalItems: number;
  successCount: number;
  failedCount: number;
  stoppedCount: number;
  skippedCount: number;
  totalFailedItems: number;
  groupCount: number;
  groups: ExecutionFailureGroup[];
  pausedReason?: string | null;
}

export interface ExecutionSummary {
  id: string;
  workflowId: string;
  workflowName: string;
  projectId?: string | null;
  env: EnvType;
  mode: ExecutionMode;
  targetNodeId: string | null;
  parentExecutionId: string | null;
  triggeredBy?: string | null;
  triggerType?: TriggerType;
  status: ExecutionStatus;
  totalItems: number;
  successCount: number;
  failedCount: number;
  skippedCount: number;
  exportFileName: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ExecutionNodeRun {
  id: string;
  executionId: string;
  nodeId: string;
  nodeType: NodeType;
  nodeLabel: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  itemCount: number;
  outputPreview: unknown;
  output: unknown;
  /** True when `output` is capped (hydration/SSE) or externalized; full output is available via `/node-runs/:nodeId/output`. */
  outputCapped?: boolean;
  /** Byte length of the full stored `output_json` (when known without reconstructing externalized loop items). */
  outputFullBytes?: number;
  logs?: string[];
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ExecutionNodeOutputResponse {
  nodeId: string;
  executionId: string;
  output: unknown;
  outputFullBytes: number;
}

/**
 * Compact persisted representation of a depth-0 loop node's `output_json` when its full
 * `items` array exceeds the inline threshold and is externalized to `execution_item_logs`.
 */
export interface ExternalizedLoopOutput {
  _itemsExternalized: true;
  _executionId: string;
  _loopNodeId: string;
  _totalItems: number;
  _previewCount: number;
  items: unknown[];
  total: number;
  completed: number;
  successCount: number;
  failedCount: number;
  skippedCount?: number;
  stoppedEarly?: boolean;
  autoStoppedReason: string | null;
  aborted: boolean;
  [key: string]: unknown;
}

export interface ExecutionStepLog {
  nodeId: string;
  nodeLabel: string;
  nodeType: NodeType;
  ok: boolean;
  httpMethod: string | null;
  requestUrl: string | null;
  maskedHeaders: Record<string, string> | null;
  requestBody: unknown;
  httpStatus: number | null;
  responseBody: unknown;
  responseHeaders?: Record<string, string> | null;
  errorMessage: string | null;
  durationMs: number;
  replayed?: boolean;
  dbDialect?: DbDialect | null;
  dbOperation?: DbOperationType | null;
  dbTable?: string | null;
  sql?: string | null;
  affectedRows?: number | null;
  componentPath?: string | null;
}

export interface ExecutionItemLog {
  id: string;
  executionId: string;
  loopNodeId: string;
  itemIndex: number;
  status: ItemStatus;
  originalRow: Record<string, unknown> | null;
  mappedPayload: unknown;
  originalMappedPayload?: unknown;
  httpMethod: string | null;
  requestUrl: string | null;
  maskedHeaders: Record<string, string> | null;
  requestBody: unknown;
  httpStatus: number | null;
  responseBody: unknown;
  errorMessage: string | null;
  durationMs: number;
  steps?: ExecutionStepLog[];
  /** Extra fields produced by a Merge node (`extraFields`) inside a loop iteration. */
  extra?: Record<string, unknown>;
  patches?: ExecutionItemPatch[];
  createdAt: string;
}

/**
 * Issue #8 Stage 3: an `item:logged` item as the SSE replay buffer keeps it. It has what the
 * live item list needs (row, status, HTTP status, error) but no payloads, headers or bodies.
 */
export type SlimExecutionItemLog = Pick<
  ExecutionItemLog,
  | 'id'
  | 'executionId'
  | 'loopNodeId'
  | 'itemIndex'
  | 'status'
  | 'httpMethod'
  | 'httpStatus'
  | 'errorMessage'
  | 'durationMs'
  | 'createdAt'
> & { _slim: true };

export function isSlimExecutionItemLog(
  item: ExecutionItemLog | SlimExecutionItemLog
): item is SlimExecutionItemLog {
  return (item as { _slim?: unknown })._slim === true;
}

export function toSlimExecutionItemLog(item: ExecutionItemLog): SlimExecutionItemLog {
  return {
    id: item.id,
    executionId: item.executionId,
    loopNodeId: item.loopNodeId,
    itemIndex: item.itemIndex,
    status: item.status,
    httpMethod: item.httpMethod,
    httpStatus: item.httpStatus,
    errorMessage: item.errorMessage,
    durationMs: item.durationMs,
    createdAt: item.createdAt,
    _slim: true,
  };
}

export interface ExecutionDetail extends ExecutionSummary {
  nodeRuns: ExecutionNodeRun[];
  itemLogs: ExecutionItemLog[];
  /** True when the caller asked for `items=none`: `itemLogs` is empty on purpose, not because the run logged nothing. */
  itemLogsOmitted?: boolean;
  /** True when the caller asked for `outputs=none`: each `nodeRuns[].output` is null; `outputPreview` is still filled. */
  nodeOutputsOmitted?: boolean;
  /** True when the caller asked for `outputs=capped`: large `nodeRuns[].output` payloads are bounded previews. */
  nodeOutputsCapped?: boolean;
}

/**
 * Optional slimmer views of an execution detail. Defaults return everything (the original contract).
 * Large bulk runs can produce 100+ MB of detail JSON, so callers that only need status or node outputs
 * should ask for less.
 */
export interface ExecutionDetailViewOptions {
  /** `'none'` skips loading `execution_item_logs` (and their patches). Default `'all'`. */
  items?: 'all' | 'none';
  /** `'capped'` bounds large `nodeRuns[].output` blobs (marking `outputCapped: true`); `'none'` drops them. Default `'full'`. */
  outputs?: 'full' | 'capped' | 'none';
}

/** Query for `GET /api/executions/:id/items` (paged item logs). */
export interface ExecutionItemLogPageQuery {
  /** Rows to skip (default 0). */
  offset?: number;
  /** Page size (default 200, max 1000). */
  limit?: number;
  /** Only rows with this status (e.g. `'failed'` to fix & retry). */
  status?: ItemStatus;
}

/** One page of item logs, ordered like `ExecutionDetail.itemLogs` (itemIndex, then createdAt). */
export interface ExecutionItemLogPage {
  items: ExecutionItemLog[];
  /** Rows matching the status filter (all rows when no filter). */
  total: number;
  /** All item logs of the execution, regardless of filter. */
  totalAll: number;
  offset: number;
  limit: number;
  /** Item log count per status over the whole execution (all loop depths, like `itemLogs`). */
  statusCounts: Partial<Record<ItemStatus, number>>;
}

export type ExecutionStreamEvent =
  | { type: 'execution:started'; execution: ExecutionSummary }
  | { type: 'node:started'; nodeId: string; nodeType: NodeType; nodeLabel: string }
  | {
      type: 'node:completed';
      nodeId: string;
      status: 'success' | 'failed';
      itemCount: number;
      outputPreview: unknown;
      output?: unknown;
      outputCapped?: boolean;
      outputFullBytes?: number;
      dataPreview?: string;
      durationMs?: number;
      error?: string | null;
    }
  | {
      type: 'loop:progress';
      loopNodeId: string;
      loopDepth?: number;
      completed: number;
      total: number;
      successCount: number;
      failedCount: number;
    }
  | {
      type: 'loop:node_step';
      loopNodeId: string;
      loopDepth?: number;
      iterationPath?: string;
      nodeId: string;
      nodeType: NodeType;
      nodeLabel: string;
      itemIndex: number;
      total: number;
      phase: 'started' | 'completed';
      status?: 'success' | 'failed';
      branch?: 'true' | 'false';
      durationMs?: number;
      dataPreview?: string;
      error?: string | null;
    }
  | {
      type: 'item:logged';
      /**
       * The full item for live listeners. Events replayed from the run's buffer (a client that
       * connects or reconnects mid-run) carry a {@link SlimExecutionItemLog} instead (Issue #8
       * Stage 3): load full items from `GET /api/executions/:id/items`.
       */
      item: ExecutionItemLog | SlimExecutionItemLog;
      loopDepth?: number;
    }
  | { type: 'execution:paused'; execution: ExecutionSummary; reason: string }
  | { type: 'execution:resumed'; execution: ExecutionSummary; retryFailed: boolean }
  | { type: 'execution:finished'; execution: ExecutionSummary };

export interface ActiveExecutionSnapshot {
  execution: ExecutionSummary;
  currentNodeId: string | null;
  currentNodeLabel: string | null;
  currentRowText: string | null;
  currentDataPreview: string | null;
  completedItems: number;
  totalItems: number;
  successCount: number;
  failedCount: number;
  updatedAt: string;
}

export type ActiveTasksStreamEvent =
  | {
      type: 'active:snapshot';
      active: ActiveExecutionSnapshot[];
      recent: ActiveExecutionSnapshot[];
    }
  | { type: 'active:upsert'; task: ActiveExecutionSnapshot }
  | { type: 'active:removed'; executionId: string };

export function createDefaultNodeConfig(type: NodeType): Record<string, unknown> {
  switch (type) {
    case 'excel_input':
      return ExcelInputConfigSchema.parse({});
    case 'manual_form':
      return ManualFormConfigSchema.parse({});
    case 'field_mapper':
      return FieldMapperConfigSchema.parse({});
    case 'sql_query':
      return SqlQueryConfigSchema.parse({});
    case 'code':
      return CodeNodeConfigSchema.parse({});
    case 'custom_node':
      return CustomNodeInstanceConfigSchema.parse({});
    case 'loop':
      return LoopConfigSchema.parse({});
    case 'if_condition':
      return IfConditionConfigSchema.parse({});
    case 'switch':
      return SwitchConfigSchema.parse({});
    case 'set_fields':
      return SetFieldsConfigSchema.parse({});
    case 'wait':
      return WaitConfigSchema.parse({});
    case 'merge':
      return MergeConfigSchema.parse({});
    case 'http_request':
      return HttpRequestConfigSchema.parse({});
    case 'db_operation':
      return DbOperationConfigSchema.parse({});
    case 'export_excel':
      return ExportExcelConfigSchema.parse({});
    case 'sticky_note':
      return StickyNoteConfigSchema.parse({});
    case 'component_input':
      return ComponentInputConfigSchema.parse({});
    case 'component_output':
      return ComponentOutputConfigSchema.parse({});
  }
}

// ---- Built-in Handbook (read-only docs served from apps/backend/handbook + generated SDK reference) ----
export const HandbookPageSummarySchema = z.object({
  id: z.string(),
  group: z.string(),
  title: z.string(),
  tags: z.array(z.string()).default([]),
  order: z.number(),
  generated: z.boolean(),
});
export type HandbookPageSummary = z.infer<typeof HandbookPageSummarySchema>;

export const HandbookPageSchema = HandbookPageSummarySchema.extend({
  markdown: z.string(),
});
export type HandbookPage = z.infer<typeof HandbookPageSchema>;

// ---- MCP Audit & Context Telemetry ----
export const McpAuditStatusSchema = z.enum(['ok', 'tool_error', 'rpc_error', 'auth_error']);
export type McpAuditStatus = z.infer<typeof McpAuditStatusSchema>;

export const McpCapStageSchema = z.enum([
  'none',
  'pass_1',
  'pass_2',
  'pass_3',
  'pass_4',
  'hard_fallback',
]);
export type McpCapStage = z.infer<typeof McpCapStageSchema>;

export const McpAuditLogSummarySchema = z.object({
  id: z.string(),
  rpcId: z.string().nullable(),
  rpcMethod: z.string(),
  toolName: z.string().nullable(),
  clientInfo: z.string(),
  status: McpAuditStatusSchema,
  httpStatus: z.number(),
  durationMs: z.number(),
  requestChars: z.number(),
  rawResponseChars: z.number(),
  responseChars: z.number(),
  estResponseTokens: z.number(),
  wasTruncated: z.boolean(),
  innerTruncated: z.boolean(),
  capStage: McpCapStageSchema,
  workflowId: z.string().nullable(),
  executionId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
});
export type McpAuditLogSummary = z.infer<typeof McpAuditLogSummarySchema>;

export const McpAuditLogDetailSchema = McpAuditLogSummarySchema.extend({
  requestArgsJson: z.string().nullable(),
  responseBody: z.string().nullable(),
});
export type McpAuditLogDetail = z.infer<typeof McpAuditLogDetailSchema>;

export const McpAuditToolStatsSchema = z.object({
  toolName: z.string(),
  callCount: z.number(),
  errorCount: z.number(),
  truncatedCount: z.number(),
  innerTruncatedCount: z.number(),
  avgRequestChars: z.number(),
  avgRawResponseChars: z.number(),
  avgResponseChars: z.number(),
  maxRawResponseChars: z.number(),
  maxResponseChars: z.number(),
  p95ResponseChars: z.number(),
  totalResponseChars: z.number(),
  totalEstTokens: z.number(),
  avgDurationMs: z.number(),
  maxDurationMs: z.number(),
});
export type McpAuditToolStats = z.infer<typeof McpAuditToolStatsSchema>;

export const McpAuditStatsSchema = z.object({
  totalCalls: z.number(),
  toolCallCount: z.number(),
  errorCount: z.number(),
  truncatedCount: z.number(),
  innerTruncatedCount: z.number(),
  avgResponseChars: z.number(),
  maxResponseChars: z.number(),
  maxRawResponseChars: z.number(),
  totalResponseChars: z.number(),
  totalEstTokens: z.number(),
  avgDurationMs: z.number(),
  retentionMaxRows: z.number(),
  catalogStats: z.object({
    toolsCount: z.number(),
    totalSchemaChars: z.number(),
    estSchemaTokens: z.number(),
    topLargestTools: z.array(
      z.object({
        name: z.string(),
        schemaChars: z.number(),
        estTokens: z.number(),
      })
    ),
  }),
  byMethod: z.array(
    z.object({
      rpcMethod: z.string(),
      callCount: z.number(),
      avgResponseChars: z.number(),
      totalEstTokens: z.number(),
    })
  ),
  byTool: z.array(McpAuditToolStatsSchema),
  recentTruncations: z.array(McpAuditLogSummarySchema),
});
export type McpAuditStats = z.infer<typeof McpAuditStatsSchema>;
