import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { eq } from 'drizzle-orm';
import * as schema from './schema.js';
import { encryptText } from '../security/crypto.js';
import { ensureDefaultAdmin } from '../services/authService.js';
import { createWorkflowVersion } from '../services/versionService.js';
import {
  buildDemoCompositeComponents,
  buildDemoWorkflowGraph,
  buildStarterCustomNodes,
  buildStarterWikiData,
  DEMO_CONNECTION_ID,
  DEMO_DB_CONNECTION_ID,
  DEMO_PRESET_ID,
  DEMO_WORKFLOW_ID,
} from './seed.js';
import { ensureDemoSqliteDatabase } from '../services/dbDriverService.js';

export interface DbContext {
  sqlite: DatabaseSync;
  db: ReturnType<typeof drizzle<typeof schema>>;
  dataDir: string;
}

function sanitizeParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'bigint') return p;
    if (p instanceof Uint8Array) return p;
    return JSON.stringify(p);
  });
}

function ensureColumn(sqlite: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has(column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export function createDatabase(dataDirInput?: string): DbContext {
  const dataDir = dataDirInput ?? path.resolve(process.env.DATA_DIR ?? path.join(process.cwd(), 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'api-ops.db');

  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');

  initTables(sqlite);

  const db = drizzle(
    async (sqlStr, params, method) => {
      const stmt = sqlite.prepare(sqlStr);
      const bound = sanitizeParams(params);
      if (method === 'run') {
        stmt.run(...bound);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        const row = stmt.get(...bound) as unknown[] | undefined;
        return { rows: row as unknown as unknown[] };
      }
      const rows = stmt.all(...bound) as unknown as unknown[][];
      return { rows };
    },
    { schema }
  );

  return { sqlite, db, dataDir };
}

function initTables(sqlite: DatabaseSync): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'http',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connection_envs (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      env TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      headers_encrypted TEXT NOT NULL,
      db_config_encrypted TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(connection_id, env)
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'indigo',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      graph_json TEXT NOT NULL,
      is_locked INTEGER NOT NULL DEFAULT 0,
      default_env TEXT NOT NULL DEFAULT 'DEV',
      review_status TEXT NOT NULL DEFAULT 'approved',
      review_note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      schedule_enabled INTEGER NOT NULL DEFAULT 0,
      schedule_cron TEXT NOT NULL DEFAULT '',
      webhook_enabled INTEGER NOT NULL DEFAULT 0,
      webhook_token_encrypted TEXT,
      notify_webhook_url TEXT NOT NULL DEFAULT '',
      notify_on TEXT NOT NULL DEFAULT 'never',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_versions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      name TEXT NOT NULL,
      graph_json TEXT NOT NULL,
      change_summary TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'code',
      category TEXT NOT NULL DEFAULT 'Transform',
      color TEXT NOT NULL DEFAULT 'fuchsia',
      language TEXT NOT NULL DEFAULT 'javascript',
      mode TEXT NOT NULL DEFAULT 'all_items',
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      params_schema_json TEXT NOT NULL DEFAULT '[]',
      code TEXT NOT NULL DEFAULT '',
      input_ports_json TEXT NOT NULL DEFAULT '[]',
      output_ports_json TEXT NOT NULL DEFAULT '[]',
      sub_graph_json TEXT,
      sample_input_json TEXT NOT NULL DEFAULT '[]',
      last_test_output_json TEXT,
      review_status TEXT NOT NULL DEFAULT 'pending_review',
      created_by TEXT NOT NULL DEFAULT 'human',
      review_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mapping_presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_fields_json TEXT NOT NULL,
      mappings_json TEXT NOT NULL,
      array_mappings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS executions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      workflow_name TEXT NOT NULL,
      env TEXT NOT NULL,
      mode TEXT NOT NULL,
      target_node_id TEXT,
      parent_execution_id TEXT,
      triggered_by TEXT,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL,
      total_items INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      export_file_name TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS execution_node_runs (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      node_type TEXT NOT NULL,
      node_label TEXT NOT NULL,
      status TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      output_preview_json TEXT,
      output_json TEXT,
      logs_json TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS execution_item_logs (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      loop_node_id TEXT NOT NULL,
      item_index INTEGER NOT NULL,
      status TEXT NOT NULL,
      original_row_json TEXT,
      mapped_payload_json TEXT,
      http_method TEXT,
      request_url TEXT,
      masked_headers_json TEXT,
      request_body_json TEXT,
      http_status INTEGER,
      response_body_json TEXT,
      error_message TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      steps_json TEXT,
      extra_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_item_patches (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      item_log_id TEXT NOT NULL REFERENCES execution_item_logs(id) ON DELETE CASCADE,
      item_index INTEGER NOT NULL,
      previous_payload_json TEXT,
      next_payload_json TEXT NOT NULL,
      changed_paths_json TEXT NOT NULL DEFAULT '[]',
      reason TEXT NOT NULL DEFAULT '',
      patched_by TEXT NOT NULL DEFAULT 'human',
      actor_type TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'operator',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS uploaded_files (
      id TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_shelves (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'indigo',
      icon TEXT NOT NULL DEFAULT 'book',
      connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
      overview_notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_pages (
      id TEXT PRIMARY KEY,
      shelf_id TEXT NOT NULL REFERENCES wiki_shelves(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      section TEXT NOT NULL DEFAULT '',
      page_type TEXT NOT NULL DEFAULT 'endpoint',
      source TEXT NOT NULL DEFAULT 'official_docs',
      http_method TEXT,
      path TEXT NOT NULL DEFAULT '',
      query_params_json TEXT NOT NULL DEFAULT '[]',
      required_headers_json TEXT NOT NULL DEFAULT '[]',
      request_sample_json TEXT NOT NULL DEFAULT '',
      response_sample_json TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      content TEXT NOT NULL DEFAULT '',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      last_verified_at TEXT,
      verified_by TEXT,
      created_by TEXT NOT NULL DEFAULT 'human',
      updated_by TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wiki_page_revisions (
      id TEXT PRIMARY KEY,
      page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
      revision_number INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      change_summary TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT 'human',
      author_type TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_node_comments (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'human',
      author_type TEXT NOT NULL DEFAULT 'human',
      body TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_change_drafts (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending_review',
      draft_revision INTEGER NOT NULL DEFAULT 1,
      base_version_number INTEGER NOT NULL DEFAULT 1,
      ai_summary TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'mcp-agent',
      base_snapshot_json TEXT NOT NULL,
      draft_snapshot_json TEXT NOT NULL,
      approval_fingerprint TEXT NOT NULL DEFAULT '',
      approved_fingerprint TEXT,
      approved_revision INTEGER,
      approved_by TEXT,
      approved_at TEXT,
      approved_workflow_version_id TEXT,
      last_decision_note TEXT NOT NULL DEFAULT '',
      last_decided_by TEXT,
      last_decided_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_review_decisions (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES workflow_change_drafts(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      draft_revision INTEGER NOT NULL,
      decision TEXT NOT NULL,
      actor TEXT NOT NULL,
      actor_type TEXT NOT NULL DEFAULT 'human',
      note TEXT NOT NULL DEFAULT '',
      approval_fingerprint TEXT NOT NULL DEFAULT '',
      target_env TEXT NOT NULL DEFAULT 'DEV',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_audit_logs (
      id TEXT PRIMARY KEY,
      rpc_id TEXT,
      rpc_method TEXT NOT NULL,
      tool_name TEXT,
      client_info TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      http_status INTEGER NOT NULL DEFAULT 200,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      request_chars INTEGER NOT NULL DEFAULT 0,
      raw_response_chars INTEGER NOT NULL DEFAULT 0,
      response_chars INTEGER NOT NULL DEFAULT 0,
      est_response_tokens INTEGER NOT NULL DEFAULT 0,
      was_truncated INTEGER NOT NULL DEFAULT 0,
      inner_truncated INTEGER NOT NULL DEFAULT 0,
      cap_stage TEXT NOT NULL DEFAULT 'none',
      workflow_id TEXT,
      execution_id TEXT,
      request_args_json TEXT,
      response_body TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_item_logs_execution ON execution_item_logs(execution_id, item_index);
    CREATE INDEX IF NOT EXISTS idx_item_logs_exec_loop ON execution_item_logs(execution_id, loop_node_id, item_index, created_at);
    CREATE INDEX IF NOT EXISTS idx_item_patches_execution ON execution_item_patches(execution_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_item_patches_item ON execution_item_patches(item_log_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_node_runs_execution ON execution_node_runs(execution_id);
    CREATE INDEX IF NOT EXISTS idx_executions_started ON executions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_custom_nodes_status ON custom_nodes(review_status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_versions_wf ON workflow_versions(workflow_id, version_number DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_uploaded_files_created ON uploaded_files(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wiki_pages_shelf ON wiki_pages(shelf_id, section, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wiki_revisions_page ON wiki_page_revisions(page_id, revision_number DESC);
    CREATE INDEX IF NOT EXISTS idx_node_comments_wf_node ON workflow_node_comments(workflow_id, node_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_workflow_drafts_wf ON workflow_change_drafts(workflow_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_review_decisions_draft ON workflow_review_decisions(draft_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_created ON mcp_audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_tool ON mcp_audit_logs(tool_name, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_status ON mcp_audit_logs(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mcp_audit_truncated ON mcp_audit_logs(was_truncated, created_at DESC);
  `);

  // Safe idempotent migrations for existing SQLite databases
  ensureColumn(sqlite, 'workflows', 'project_id', 'TEXT');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_workflows_project ON workflows(project_id);');
  ensureColumn(sqlite, 'workflows', 'review_status', "TEXT NOT NULL DEFAULT 'approved'");
  ensureColumn(sqlite, 'workflows', 'review_note', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, 'workflows', 'approved_fingerprint', 'TEXT');
  ensureColumn(sqlite, 'workflows', 'approved_by', 'TEXT');
  ensureColumn(sqlite, 'workflows', 'approved_at', 'TEXT');
  ensureColumn(sqlite, 'workflows', 'schedule_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(sqlite, 'workflows', 'schedule_cron', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, 'workflows', 'webhook_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(sqlite, 'workflows', 'webhook_token_encrypted', 'TEXT');
  ensureColumn(sqlite, 'workflows', 'notify_webhook_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, 'workflows', 'notify_on', "TEXT NOT NULL DEFAULT 'never'");
  ensureColumn(sqlite, 'workflows', 'revision', 'INTEGER NOT NULL DEFAULT 1');

  ensureColumn(sqlite, 'executions', 'triggered_by', 'TEXT');
  ensureColumn(sqlite, 'executions', 'trigger_type', "TEXT NOT NULL DEFAULT 'manual'");

  ensureColumn(sqlite, 'connections', 'kind', "TEXT NOT NULL DEFAULT 'http'");
  ensureColumn(sqlite, 'connection_envs', 'db_config_encrypted', 'TEXT');
  ensureColumn(sqlite, 'custom_nodes', 'kind', "TEXT NOT NULL DEFAULT 'code'");
  ensureColumn(sqlite, 'custom_nodes', 'input_ports_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, 'custom_nodes', 'output_ports_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, 'custom_nodes', 'sub_graph_json', 'TEXT');

  ensureColumn(sqlite, 'execution_item_logs', 'steps_json', 'TEXT');
  ensureColumn(sqlite, 'execution_item_logs', 'extra_json', 'TEXT');
  ensureColumn(sqlite, 'execution_node_runs', 'logs_json', 'TEXT');
  ensureColumn(sqlite, 'mapping_presets', 'array_mappings_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, 'workflow_versions', 'node_count', 'INTEGER');
  ensureColumn(sqlite, 'workflow_versions', 'edge_count', 'INTEGER');
  // Idempotent backfill: only rows written before the counts existed (NULL) are touched.
  sqlite.exec(
    `UPDATE workflow_versions
        SET node_count = json_array_length(graph_json, '$.nodes'),
            edge_count = json_array_length(graph_json, '$.edges')
      WHERE node_count IS NULL OR edge_count IS NULL`
  );
}

export async function seedStarterData(ctx: DbContext): Promise<void> {
  await ensureDefaultAdmin(ctx);

  const existingConn = await ctx.db
    .select()
    .from(schema.connections)
    .where(eq(schema.connections.id, DEMO_CONNECTION_ID))
    .get();

  const now = new Date().toISOString();
  const demoBaseUrl = process.env.DEMO_API_BASE_URL ?? 'http://localhost:4100';

  if (!existingConn) {
    await ctx.db.insert(schema.connections).values({
      id: DEMO_CONNECTION_ID,
      name: 'Demo Low-code Platform',
      description: 'Starter connection pointing to the bundled Mock Low-code API for safe testing',
      createdAt: now,
      updatedAt: now,
    });

    const devHeaders = JSON.stringify([
      { key: 'X-API-Key', value: 'demo-secret-key-2026', isSecret: true, enabled: true },
      { key: 'X-Platform-Tenant', value: 'thai-hq', isSecret: false, enabled: true },
    ]);

    const envs = [
      { env: 'DEV', baseUrl: demoBaseUrl, headers: devHeaders },
      { env: 'UAT', baseUrl: demoBaseUrl, headers: devHeaders },
      { env: 'PROD', baseUrl: 'https://api.your-lowcode-platform.com', headers: devHeaders },
    ];

    for (const e of envs) {
      await ctx.db.insert(schema.connectionEnvs).values({
        id: `${DEMO_CONNECTION_ID}_${e.env.toLowerCase()}`,
        connectionId: DEMO_CONNECTION_ID,
        env: e.env,
        baseUrl: e.baseUrl,
        headersEncrypted: encryptText(e.headers, ctx.dataDir),
        updatedAt: now,
      });
    }
  }

  const existingWf = await ctx.db
    .select()
    .from(schema.workflows)
    .where(eq(schema.workflows.id, DEMO_WORKFLOW_ID))
    .get();

  if (!existingWf) {
    const graph = buildDemoWorkflowGraph();
    await ctx.db.insert(schema.workflows).values({
      id: DEMO_WORKFLOW_ID,
      name: 'Add Users from Excel (Demo)',
      description:
        'ตัวอย่าง Pipeline เพิ่มรายชื่อ User จากไฟล์ Excel ผ่าน GET Schema Discovery + Drag & Drop Mapper + Loop + HTTP POST + Export Report',
      graphJson: JSON.stringify(graph),
      isLocked: false,
      defaultEnv: 'DEV',
      createdBy: 'system',
      createdAt: now,
      updatedAt: now,
    });

    await createWorkflowVersion(ctx, {
      workflowId: DEMO_WORKFLOW_ID,
      name: 'Add Users from Excel (Demo)',
      graph,
      changeSummary: 'Initial starter workflow',
      createdBy: 'system',
    });

    const mapperNode = graph.nodes.find((n) => n.id === 'mapper_1');
    const mapperConfig = mapperNode?.data.config as {
      targetFields?: unknown[];
      mappings?: unknown[];
    };

    const existingPreset = await ctx.db
      .select()
      .from(schema.mappingPresets)
      .where(eq(schema.mappingPresets.id, DEMO_PRESET_ID))
      .get();

    if (!existingPreset && mapperConfig) {
        await ctx.db.insert(schema.mappingPresets).values({
        id: DEMO_PRESET_ID,
        name: 'HR New Hires → Low-code User API',
        description: 'Preset จับคู่ไฟล์รายชื่อพนักงานใหม่จากฝ่าย HR เข้า User Schema (แยกชื่อ-นามสกุล + Lookup ตำแหน่ง/แผนก)',
        targetFieldsJson: JSON.stringify(mapperConfig.targetFields ?? []),
        mappingsJson: JSON.stringify(mapperConfig.mappings ?? []),
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Seed Demo SQLite Database Connection + Starter ComfyUI-Style DB Composite Components
  ensureDemoSqliteDatabase(ctx.dataDir);
  const existingDbConn = await ctx.db
    .select()
    .from(schema.connections)
    .where(eq(schema.connections.id, DEMO_DB_CONNECTION_ID))
    .get();

  if (!existingDbConn) {
    await ctx.db.insert(schema.connections).values({
      id: DEMO_DB_CONNECTION_ID,
      name: 'Demo SQLite Operations DB',
      description:
        'Bundled local SQLite database (demo-ops.db, table: demo_customers) for testing DB Operation nodes & DB Composite Components',
      kind: 'database',
      createdAt: now,
      updatedAt: now,
    });

    const sqliteDbCfg = JSON.stringify({
      dialect: 'sqlite',
      host: '',
      database: 'demo-ops.db',
      username: '',
      password: '',
      ssl: false,
      connectionString: '',
    });

    for (const env of ['DEV', 'UAT', 'PROD'] as const) {
      await ctx.db.insert(schema.connectionEnvs).values({
        id: `${DEMO_DB_CONNECTION_ID}_${env.toLowerCase()}`,
        connectionId: DEMO_DB_CONNECTION_ID,
        env,
        baseUrl: '',
        headersEncrypted: encryptText('[]', ctx.dataDir),
        dbConfigEncrypted: encryptText(sqliteDbCfg, ctx.dataDir),
        updatedAt: now,
      });
    }
  }

  const seededCompFlag = await ctx.db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'starter_db_components_seeded'))
    .get();

  if (!seededCompFlag) {
    for (const comp of buildDemoCompositeComponents()) {
      const existingComp = await ctx.db
        .select()
        .from(schema.customNodes)
        .where(eq(schema.customNodes.id, comp.id))
        .get();
      if (!existingComp) {
        await ctx.db.insert(schema.customNodes).values({
          id: comp.id,
          name: comp.name,
          description: comp.description,
          kind: comp.kind,
          category: comp.category,
          color: comp.color,
          language: 'javascript',
          mode: 'per_item',
          timeoutMs: 15000,
          paramsSchemaJson: JSON.stringify(comp.paramsSchema),
          code: '',
          inputPortsJson: JSON.stringify(comp.inputPorts),
          outputPortsJson: JSON.stringify(comp.outputPorts),
          subGraphJson: JSON.stringify(comp.subGraph),
          sampleInputJson: JSON.stringify(comp.sampleInput),
          lastTestOutputJson: null,
          reviewStatus: 'approved',
          createdBy: 'system',
          reviewNote: 'Starter DB Composite Component',
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    await ctx.db
      .insert(schema.appSettings)
      .values({
        key: 'starter_db_components_seeded',
        value: '1',
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  // Seed Default Starter Code Custom Nodes (e.g. Local Folder File Matcher) once per DB
  const seededLocalFileNodesFlag = await ctx.db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'starter_local_file_nodes_seeded'))
    .get();

  if (!seededLocalFileNodesFlag) {
    for (const cnode of buildStarterCustomNodes()) {
      const existingNode = await ctx.db
        .select()
        .from(schema.customNodes)
        .where(eq(schema.customNodes.id, cnode.id))
        .get();
      if (!existingNode) {
        await ctx.db.insert(schema.customNodes).values({
          id: cnode.id,
          name: cnode.name,
          description: cnode.description,
          kind: cnode.kind,
          category: cnode.category,
          color: cnode.color,
          language: cnode.language,
          mode: cnode.mode,
          timeoutMs: cnode.timeoutMs,
          paramsSchemaJson: JSON.stringify(cnode.paramsSchema),
          code: cnode.code,
          inputPortsJson: '[]',
          outputPortsJson: '[]',
          subGraphJson: null,
          sampleInputJson: JSON.stringify(cnode.sampleInput),
          lastTestOutputJson: null,
          reviewStatus: 'approved',
          createdBy: 'system',
          reviewNote: 'Built-in Starter Custom Node',
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    await ctx.db
      .insert(schema.appSettings)
      .values({
        key: 'starter_local_file_nodes_seeded',
        value: '1',
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  // Seed Starter API Wiki Shelf (Mock Enterprise API :4100) once per DB
  const seededWikiFlag = await ctx.db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'starter_wiki_seeded'))
    .get();

  if (!seededWikiFlag) {
    const starterWiki = buildStarterWikiData();
    const existingShelf = await ctx.db
      .select()
      .from(schema.wikiShelves)
      .where(eq(schema.wikiShelves.id, starterWiki.shelf.id))
      .get();

    if (!existingShelf) {
      await ctx.db.insert(schema.wikiShelves).values({
        id: starterWiki.shelf.id,
        name: starterWiki.shelf.name,
        slug: starterWiki.shelf.slug,
        description: starterWiki.shelf.description,
        color: starterWiki.shelf.color,
        icon: starterWiki.shelf.icon,
        connectionId: starterWiki.shelf.connectionId,
        overviewNotes: starterWiki.shelf.overviewNotes,
        createdBy: 'system',
        createdAt: now,
        updatedAt: now,
      });
    }

    for (const page of starterWiki.pages) {
      const existingPage = await ctx.db
        .select()
        .from(schema.wikiPages)
        .where(eq(schema.wikiPages.id, page.id))
        .get();
      if (!existingPage) {
        await ctx.db.insert(schema.wikiPages).values({
          id: page.id,
          shelfId: page.shelfId,
          title: page.title,
          section: page.section,
          pageType: page.pageType,
          source: page.source,
          httpMethod: page.httpMethod,
          path: page.path,
          queryParamsJson: JSON.stringify(page.queryParams),
          requiredHeadersJson: JSON.stringify(page.requiredHeaders),
          requestSampleJson: page.requestSampleJson,
          responseSampleJson: page.responseSampleJson,
          tagsJson: JSON.stringify(page.tags),
          content: page.content,
          verificationStatus: page.verificationStatus,
          lastVerifiedAt: now,
          verifiedBy: 'system',
          createdBy: 'system',
          updatedBy: 'system',
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    await ctx.db
      .insert(schema.appSettings)
      .values({
        key: 'starter_wiki_seeded',
        value: '1',
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  // One-time safe sync of system-owned starter Demo Wiki pages to match Mock Enterprise API (:4100)
  // (only updates pages still owned by updated_by='system', never overwrites human edits)
  const wikiV2Flag = await ctx.db
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, 'starter_wiki_mock_schema_v2'))
    .get();

  if (!wikiV2Flag) {
    const starterWiki = buildStarterWikiData();
    const existingShelf = await ctx.db
      .select()
      .from(schema.wikiShelves)
      .where(eq(schema.wikiShelves.id, starterWiki.shelf.id))
      .get();
    if (existingShelf && existingShelf.createdBy === 'system') {
      await ctx.db
        .update(schema.wikiShelves)
        .set({
          overviewNotes: starterWiki.shelf.overviewNotes,
          updatedAt: now,
        })
        .where(eq(schema.wikiShelves.id, starterWiki.shelf.id));
    }
    for (const page of starterWiki.pages) {
      const existingPage = await ctx.db
        .select()
        .from(schema.wikiPages)
        .where(eq(schema.wikiPages.id, page.id))
        .get();
      if (existingPage && existingPage.updatedBy === 'system') {
        await ctx.db
          .update(schema.wikiPages)
          .set({
            queryParamsJson: JSON.stringify(page.queryParams),
            requiredHeadersJson: JSON.stringify(page.requiredHeaders),
            requestSampleJson: page.requestSampleJson,
            responseSampleJson: page.responseSampleJson,
            content: page.content,
            updatedAt: now,
          })
          .where(eq(schema.wikiPages.id, page.id));
      }
    }
    await ctx.db
      .insert(schema.appSettings)
      .values({
        key: 'starter_wiki_mock_schema_v2',
        value: '1',
        updatedAt: now,
      })
      .onConflictDoNothing();
  }
}
