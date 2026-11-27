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

export const ConnectionEnvConfigSchema = z.object({
  env: EnvTypeSchema,
  baseUrl: z.string().default(''),
  headers: z.array(HeaderEntrySchema).default([]),
});
export type ConnectionEnvConfig = z.infer<typeof ConnectionEnvConfigSchema>;

export const ConnectionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(''),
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
  'code',
  'custom_node',
  'loop',
  'if_condition',
  'switch',
  'set_fields',
  'wait',
  'merge',
  'http_request',
  'export_excel',
  'sticky_note',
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

export const TargetFieldSchema = z.object({
  path: z.string().min(1),
  type: TargetFieldTypeSchema.default('string'),
  required: z.boolean().default(false),
  included: z.boolean().default(true),
  isReadOnlyHint: z.boolean().default(false),
  isCustom: z.boolean().default(false),
  sampleValue: z.unknown().optional(),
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
  castType: z.enum(['none', 'string', 'number', 'boolean', 'array']).default('none'),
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
  targetFields: z.array(TargetFieldSchema).default([]),
  mappings: z.array(FieldMappingRuleSchema).default([]),
  presetId: z.string().optional(),
});
export type FieldMapperConfig = z.infer<typeof FieldMapperConfigSchema>;

// 3b. Code Node (JavaScript / Python)
export const CodeLanguageSchema = z.enum(['javascript', 'python']);
export type CodeLanguage = z.infer<typeof CodeLanguageSchema>;

export const CodeExecutionModeSchema = z.enum(['all_items', 'per_item']);
export type CodeExecutionMode = z.infer<typeof CodeExecutionModeSchema>;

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
  mode: CodeExecutionModeSchema.default('all_items'),
  timeoutMs: z.number().int().min(500).max(60000).default(10000),
  code: z.string().default(DEFAULT_JS_ALL_ITEMS_CODE),
});
export type CodeNodeConfig = z.infer<typeof CodeNodeConfigSchema>;

// 3c. Custom Reusable Node (Human or AI Agent via MCP)
export const ReviewStatusSchema = z.enum(['pending_review', 'approved', 'rejected']);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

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

export const CustomNodeDefinitionSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(''),
  category: z.enum(['Input', 'Transform', 'Control', 'Action', 'Output']).default('Transform'),
  color: z.string().default('fuchsia'),
  language: CodeLanguageSchema.default('javascript'),
  mode: CodeExecutionModeSchema.default('all_items'),
  timeoutMs: z.number().int().min(500).max(60000).default(10000),
  paramsSchema: z.array(CustomNodeParamSchema).default([]),
  code: z.string(),
  sampleInput: z.array(z.unknown()).default([]),
  lastTestOutput: z.unknown().optional(),
  reviewStatus: ReviewStatusSchema.default('pending_review'),
  createdBy: z.string().default('human'),
  reviewNote: z.string().default(''),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomNodeDefinition = z.infer<typeof CustomNodeDefinitionSchema>;

export const CustomNodeInstanceConfigSchema = z.object({
  customNodeId: z.string().default(''),
  customNodeName: z.string().default(''),
  params: z.record(z.unknown()).default({}),
});
export type CustomNodeInstanceConfig = z.infer<typeof CustomNodeInstanceConfigSchema>;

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

// 5e. Sticky Note (Canvas Documentation Annotation — never executes)
export const StickyNoteColorSchema = z.enum(['amber', 'sky', 'emerald', 'rose', 'violet']);
export type StickyNoteColor = z.infer<typeof StickyNoteColorSchema>;

export const StickyNoteConfigSchema = z.object({
  title: z.string().default('Note'),
  text: z.string().default('อธิบายขั้นตอนหรือเงื่อนไขของ Workflow ที่นี่...'),
  color: StickyNoteColorSchema.default('amber'),
  width: z.number().min(180).max(640).default(280),
  height: z.number().min(100).max(480).default(160),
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
  fileSource: z.enum(['uploaded', 'base64', 'url']).default('uploaded'),
  fileId: z.string().default(''),
  fileName: z.string().default(''),
  mimeType: z.string().default(''),
  base64Data: z.string().default(''),
  fileUrl: z.string().default(''),
});
export type MultipartField = z.infer<typeof MultipartFieldSchema>;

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

// 8. Export Excel / CSV Node
export const ExportExtractFieldSchema = z.object({
  columnName: z.string(),
  path: z.string(),
});
export type ExportExtractField = z.infer<typeof ExportExtractFieldSchema>;

export const ExportExcelConfigSchema = z.object({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  fileName: z.string().default('execution-report'),
  includeOriginalFields: z.boolean().default(true),
  includeMetaColumns: z.boolean().default(true),
  extractResponseFields: z.array(ExportExtractFieldSchema).default([]),
});
export type ExportExcelConfig = z.infer<typeof ExportExcelConfigSchema>;

export type NodeConfigMap = {
  excel_input: ExcelInputConfig;
  manual_form: ManualFormConfig;
  field_mapper: FieldMapperConfig;
  code: CodeNodeConfig;
  custom_node: CustomNodeInstanceConfig;
  loop: LoopConfig;
  if_condition: IfConditionConfig;
  switch: SwitchConfig;
  set_fields: SetFieldsConfig;
  wait: WaitConfig;
  merge: MergeConfig;
  http_request: HttpRequestConfig;
  export_excel: ExportExcelConfig;
  sticky_note: StickyNoteConfig;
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

export interface Workflow {
  id: string;
  name: string;
  description: string;
  graph: WorkflowGraph;
  isLocked: boolean;
  defaultEnv: EnvType;
  reviewStatus: ReviewStatus;
  reviewNote: string;
  createdBy: string | null;
  scheduleEnabled?: boolean;
  scheduleCron?: string;
  webhookEnabled?: boolean;
  notifyWebhookUrl?: string;
  notifyOn?: NotifyOn;
  createdAt: string;
  updatedAt: string;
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

export interface WorkflowVersionDiff {
  fromVersion: number;
  toVersion: number;
  addedNodes: Array<{ id: string; label: string; type: NodeType }>;
  removedNodes: Array<{ id: string; label: string; type: NodeType }>;
  modifiedNodes: Array<{ id: string; label: string; type: NodeType; changes: string[] }>;
  edgesAdded: number;
  edgesRemoved: number;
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

export const ConnectionRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(''),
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
    defaultEnv: EnvTypeSchema.default('DEV'),
    graph: WorkflowGraphSchema,
  }),
  customNodes: z.array(CustomNodeDefinitionSchema).default([]),
  connectionRefs: z.array(ConnectionRefSchema).default([]),
});
export type WorkflowExportBundle = z.infer<typeof WorkflowExportBundleSchema>;

export interface MappingPreset {
  id: string;
  name: string;
  description: string;
  targetFields: TargetField[];
  mappings: FieldMappingRule[];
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
export type ExecutionStatus = 'running' | 'completed' | 'failed' | 'stopped';
export type ItemStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped';
export type TriggerType = 'manual' | 'schedule' | 'webhook' | 'mcp';

export interface ExecutionSummary {
  id: string;
  workflowId: string;
  workflowName: string;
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
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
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
  errorMessage: string | null;
  durationMs: number;
}

export interface ExecutionItemLog {
  id: string;
  executionId: string;
  loopNodeId: string;
  itemIndex: number;
  status: ItemStatus;
  originalRow: Record<string, unknown> | null;
  mappedPayload: unknown;
  httpMethod: string | null;
  requestUrl: string | null;
  maskedHeaders: Record<string, string> | null;
  requestBody: unknown;
  httpStatus: number | null;
  responseBody: unknown;
  errorMessage: string | null;
  durationMs: number;
  steps?: ExecutionStepLog[];
  createdAt: string;
}

export interface ExecutionDetail extends ExecutionSummary {
  nodeRuns: ExecutionNodeRun[];
  itemLogs: ExecutionItemLog[];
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
      dataPreview?: string;
      durationMs?: number;
      error?: string | null;
    }
  | {
      type: 'loop:progress';
      loopNodeId: string;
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
  | { type: 'item:logged'; item: ExecutionItemLog }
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
    case 'export_excel':
      return ExportExcelConfigSchema.parse({});
    case 'sticky_note':
      return StickyNoteConfigSchema.parse({});
  }
}
