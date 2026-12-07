import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  kind: text('kind').notNull().default('http'), // 'http' | 'database'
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
  dbConfigEncrypted: text('db_config_encrypted'),
  updatedAt: text('updated_at').notNull(),
});

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  color: text('color').notNull().default('indigo'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  graphJson: text('graph_json').notNull(),
  isLocked: integer('is_locked', { mode: 'boolean' }).notNull().default(false),
  defaultEnv: text('default_env').notNull().default('DEV'),
  reviewStatus: text('review_status').notNull().default('approved'),
  reviewNote: text('review_note').notNull().default(''),
  approvedFingerprint: text('approved_fingerprint'),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  createdBy: text('created_by'),
  // Optimistic-concurrency token: bumps only on canvas-content writes (name/description/graph/env/lock)
  revision: integer('revision').notNull().default(1),
  scheduleEnabled: integer('schedule_enabled', { mode: 'boolean' }).notNull().default(false),
  scheduleCron: text('schedule_cron').notNull().default(''),
  webhookEnabled: integer('webhook_enabled', { mode: 'boolean' }).notNull().default(false),
  webhookTokenEncrypted: text('webhook_token_encrypted'),
  notifyWebhookUrl: text('notify_webhook_url').notNull().default(''),
  notifyOn: text('notify_on').notNull().default('never'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflowVersions = sqliteTable('workflow_versions', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id')
    .notNull()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  versionNumber: integer('version_number').notNull(),
  name: text('name').notNull(),
  graphJson: text('graph_json').notNull(),
  nodeCount: integer('node_count'),
  edgeCount: integer('edge_count'),
  changeSummary: text('change_summary').notNull().default(''),
  createdBy: text('created_by'),
  createdAt: text('created_at').notNull(),
});

export const customNodes = sqliteTable('custom_nodes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  kind: text('kind').notNull().default('code'), // 'code' | 'composite'
  category: text('category').notNull().default('Transform'),
  color: text('color').notNull().default('fuchsia'),
  language: text('language').notNull().default('javascript'),
  mode: text('mode').notNull().default('all_items'),
  timeoutMs: integer('timeout_ms').notNull().default(10000),
  paramsSchemaJson: text('params_schema_json').notNull().default('[]'),
  code: text('code').notNull().default(''),
  inputPortsJson: text('input_ports_json').notNull().default('[]'),
  outputPortsJson: text('output_ports_json').notNull().default('[]'),
  subGraphJson: text('sub_graph_json'),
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
  arrayMappingsJson: text('array_mappings_json').notNull().default('[]'),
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
  triggeredBy: text('triggered_by'),
  triggerType: text('trigger_type').notNull().default('manual'),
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
  logsJson: text('logs_json'),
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
  stepsJson: text('steps_json'),
  extraJson: text('extra_json'),
  createdAt: text('created_at').notNull(),
});

export const executionItemPatches = sqliteTable('execution_item_patches', {
  id: text('id').primaryKey(),
  executionId: text('execution_id')
    .notNull()
    .references(() => executions.id, { onDelete: 'cascade' }),
  itemLogId: text('item_log_id')
    .notNull()
    .references(() => executionItemLogs.id, { onDelete: 'cascade' }),
  itemIndex: integer('item_index').notNull(),
  previousPayloadJson: text('previous_payload_json'),
  nextPayloadJson: text('next_payload_json').notNull(),
  changedPathsJson: text('changed_paths_json').notNull().default('[]'),
  reason: text('reason').notNull().default(''),
  patchedBy: text('patched_by').notNull().default('human'),
  actorType: text('actor_type').notNull().default('human'), // 'mcp' | 'human'
  createdAt: text('created_at').notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('operator'), // 'admin' | 'builder' | 'operator'
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const uploadedFiles = sqliteTable('uploaded_files', {
  id: text('id').primaryKey(),
  originalName: text('original_name').notNull(),
  storedName: text('stored_name').notNull(),
  mimeType: text('mime_type').notNull().default('application/octet-stream'),
  sizeBytes: integer('size_bytes').notNull().default(0),
  uploadedBy: text('uploaded_by').notNull().default('human'),
  createdAt: text('created_at').notNull(),
});

export const wikiShelves = sqliteTable('wiki_shelves', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  slug: text('slug').notNull(),
  description: text('description').notNull().default(''),
  color: text('color').notNull().default('indigo'),
  icon: text('icon').notNull().default('book'),
  connectionId: text('connection_id').references(() => connections.id, { onDelete: 'set null' }),
  overviewNotes: text('overview_notes').notNull().default(''),
  createdBy: text('created_by').notNull().default('human'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const wikiPages = sqliteTable('wiki_pages', {
  id: text('id').primaryKey(),
  shelfId: text('shelf_id')
    .notNull()
    .references(() => wikiShelves.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  section: text('section').notNull().default(''),
  pageType: text('page_type').notNull().default('endpoint'), // 'guide' | 'endpoint'
  source: text('source').notNull().default('official_docs'), // 'official_docs' | 'network_capture' | 'agent_discovered' | 'other'
  httpMethod: text('http_method'),
  path: text('path').notNull().default(''),
  queryParamsJson: text('query_params_json').notNull().default('[]'),
  requiredHeadersJson: text('required_headers_json').notNull().default('[]'),
  requestSampleJson: text('request_sample_json').notNull().default(''),
  responseSampleJson: text('response_sample_json').notNull().default(''),
  tagsJson: text('tags_json').notNull().default('[]'),
  content: text('content').notNull().default(''),
  verificationStatus: text('verification_status').notNull().default('verified'), // 'verified' | 'ai_draft' | 'updated_by_ai'
  lastVerifiedAt: text('last_verified_at'),
  verifiedBy: text('verified_by'),
  createdBy: text('created_by').notNull().default('human'),
  updatedBy: text('updated_by').notNull().default('human'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const wikiPageRevisions = sqliteTable('wiki_page_revisions', {
  id: text('id').primaryKey(),
  pageId: text('page_id')
    .notNull()
    .references(() => wikiPages.id, { onDelete: 'cascade' }),
  revisionNumber: integer('revision_number').notNull(),
  snapshotJson: text('snapshot_json').notNull(),
  changeSummary: text('change_summary').notNull().default(''),
  author: text('author').notNull().default('human'),
  authorType: text('author_type').notNull().default('human'), // 'human' | 'agent'
  createdAt: text('created_at').notNull(),
});

export const workflowNodeComments = sqliteTable('workflow_node_comments', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id')
    .notNull()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  nodeId: text('node_id').notNull(),
  author: text('author').notNull().default('human'),
  authorType: text('author_type').notNull().default('human'), // 'human' | 'agent'
  body: text('body').notNull(),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  resolved: integer('resolved', { mode: 'boolean' }).notNull().default(false),
  resolvedBy: text('resolved_by'),
  resolvedAt: text('resolved_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflowChangeDrafts = sqliteTable('workflow_change_drafts', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id')
    .notNull()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('pending_review'),
  draftRevision: integer('draft_revision').notNull().default(1),
  baseVersionNumber: integer('base_version_number').notNull().default(1),
  aiSummary: text('ai_summary').notNull().default(''),
  createdBy: text('created_by').notNull().default('mcp-agent'),
  baseSnapshotJson: text('base_snapshot_json').notNull(),
  draftSnapshotJson: text('draft_snapshot_json').notNull(),
  approvalFingerprint: text('approval_fingerprint').notNull().default(''),
  approvedFingerprint: text('approved_fingerprint'),
  approvedRevision: integer('approved_revision'),
  approvedBy: text('approved_by'),
  approvedAt: text('approved_at'),
  approvedWorkflowVersionId: text('approved_workflow_version_id'),
  lastDecisionNote: text('last_decision_note').notNull().default(''),
  lastDecidedBy: text('last_decided_by'),
  lastDecidedAt: text('last_decided_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflowReviewDecisions = sqliteTable('workflow_review_decisions', {
  id: text('id').primaryKey(),
  draftId: text('draft_id')
    .notNull()
    .references(() => workflowChangeDrafts.id, { onDelete: 'cascade' }),
  workflowId: text('workflow_id')
    .notNull()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  draftRevision: integer('draft_revision').notNull(),
  decision: text('decision').notNull(), // 'submitted' | 'approved' | 'changes_requested' | 'invalidated'
  actor: text('actor').notNull(),
  actorType: text('actor_type').notNull().default('human'), // 'human' | 'agent' | 'system'
  note: text('note').notNull().default(''),
  approvalFingerprint: text('approval_fingerprint').notNull().default(''),
  targetEnv: text('target_env').notNull().default('DEV'),
  createdAt: text('created_at').notNull(),
});

export const mcpAuditLogs = sqliteTable('mcp_audit_logs', {
  id: text('id').primaryKey(),
  rpcId: text('rpc_id'),
  rpcMethod: text('rpc_method').notNull(),
  toolName: text('tool_name'),
  clientInfo: text('client_info').notNull().default(''),
  status: text('status').notNull(), // 'ok' | 'tool_error' | 'rpc_error' | 'auth_error'
  httpStatus: integer('http_status').notNull().default(200),
  durationMs: integer('duration_ms').notNull().default(0),
  requestChars: integer('request_chars').notNull().default(0),
  rawResponseChars: integer('raw_response_chars').notNull().default(0),
  responseChars: integer('response_chars').notNull().default(0),
  estResponseTokens: integer('est_response_tokens').notNull().default(0),
  wasTruncated: integer('was_truncated', { mode: 'boolean' }).notNull().default(false),
  innerTruncated: integer('inner_truncated', { mode: 'boolean' }).notNull().default(false),
  capStage: text('cap_stage').notNull().default('none'), // 'none' | 'pass_1'..'pass_4' | 'hard_fallback'
  workflowId: text('workflow_id'),
  executionId: text('execution_id'),
  requestArgsJson: text('request_args_json'),
  responseBody: text('response_body'),
  errorMessage: text('error_message'),
  createdAt: text('created_at').notNull(),
});
