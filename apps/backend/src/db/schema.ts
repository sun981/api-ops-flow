import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const connectionEnvs = sqliteTable('connection_envs', {
  id: text('id').primaryKey(),
  connectionId: text('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  env: text('env').notNull(), // 'DEV' | 'UAT' | 'PROD'
  baseUrl: text('base_url').notNull().default(''),
  headersEncrypted: text('headers_encrypted').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  graphJson: text('graph_json').notNull(),
  isLocked: integer('is_locked', { mode: 'boolean' }).notNull().default(false),
  defaultEnv: text('default_env').notNull().default('DEV'),
  reviewStatus: text('review_status').notNull().default('approved'),
  reviewNote: text('review_note').notNull().default(''),
  createdBy: text('created_by'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const customNodes = sqliteTable('custom_nodes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default('Transform'),
  color: text('color').notNull().default('fuchsia'),
  language: text('language').notNull().default('javascript'),
  mode: text('mode').notNull().default('all_items'),
  timeoutMs: integer('timeout_ms').notNull().default(10000),
  paramsSchemaJson: text('params_schema_json').notNull().default('[]'),
  code: text('code').notNull(),
  sampleInputJson: text('sample_input_json').notNull().default('[]'),
  lastTestOutputJson: text('last_test_output_json'),
  reviewStatus: text('review_status').notNull().default('pending_review'),
  createdBy: text('created_by').notNull().default('human'),
  reviewNote: text('review_note').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const mappingPresets = sqliteTable('mapping_presets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  targetFieldsJson: text('target_fields_json').notNull(),
  mappingsJson: text('mappings_json').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const executions = sqliteTable('executions', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id').notNull(),
  workflowName: text('workflow_name').notNull(),
  env: text('env').notNull(),
  mode: text('mode').notNull(),
  targetNodeId: text('target_node_id'),
  parentExecutionId: text('parent_execution_id'),
  status: text('status').notNull(),
  totalItems: integer('total_items').notNull().default(0),
  successCount: integer('success_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  skippedCount: integer('skipped_count').notNull().default(0),
  exportFileName: text('export_file_name'),
  error: text('error'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
});

export const executionNodeRuns = sqliteTable('execution_node_runs', {
  id: text('id').primaryKey(),
  executionId: text('execution_id')
    .notNull()
    .references(() => executions.id, { onDelete: 'cascade' }),
  nodeId: text('node_id').notNull(),
  nodeType: text('node_type').notNull(),
  nodeLabel: text('node_label').notNull(),
  status: text('status').notNull(),
  itemCount: integer('item_count').notNull().default(0),
  outputPreviewJson: text('output_preview_json'),
  outputJson: text('output_json'),
  error: text('error'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
});

export const executionItemLogs = sqliteTable('execution_item_logs', {
  id: text('id').primaryKey(),
  executionId: text('execution_id')
    .notNull()
    .references(() => executions.id, { onDelete: 'cascade' }),
  loopNodeId: text('loop_node_id').notNull(),
  itemIndex: integer('item_index').notNull(),
  status: text('status').notNull(),
  originalRowJson: text('original_row_json'),
  mappedPayloadJson: text('mapped_payload_json'),
  httpMethod: text('http_method'),
  requestUrl: text('request_url'),
  maskedHeadersJson: text('masked_headers_json'),
  requestBodyJson: text('request_body_json'),
  httpStatus: integer('http_status'),
  responseBodyJson: text('response_body_json'),
  errorMessage: text('error_message'),
  durationMs: integer('duration_ms').notNull().default(0),
  createdAt: text('created_at').notNull(),
});
