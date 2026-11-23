import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { eq } from 'drizzle-orm';
import * as schema from './schema.js';
import { encryptText } from '../security/crypto.js';
import {
  buildDemoWorkflowGraph,
  DEMO_CONNECTION_ID,
  DEMO_PRESET_ID,
  DEMO_WORKFLOW_ID,
} from './seed.js';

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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connection_envs (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      env TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      headers_encrypted TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(connection_id, env)
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      graph_json TEXT NOT NULL,
      is_locked INTEGER NOT NULL DEFAULT 0,
      default_env TEXT NOT NULL DEFAULT 'DEV',
      review_status TEXT NOT NULL DEFAULT 'approved',
      review_note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Transform',
      color TEXT NOT NULL DEFAULT 'fuchsia',
      language TEXT NOT NULL DEFAULT 'javascript',
      mode TEXT NOT NULL DEFAULT 'all_items',
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      params_schema_json TEXT NOT NULL DEFAULT '[]',
      code TEXT NOT NULL,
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
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_item_logs_execution ON execution_item_logs(execution_id, item_index);
    CREATE INDEX IF NOT EXISTS idx_node_runs_execution ON execution_node_runs(execution_id);
    CREATE INDEX IF NOT EXISTS idx_executions_started ON executions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_custom_nodes_status ON custom_nodes(review_status, updated_at DESC);
  `);

  // Safe idempotent migrations for existing SQLite databases
  const wfCols = sqlite.prepare('PRAGMA table_info(workflows)').all() as Array<{ name: string }>;
  const colNames = new Set(wfCols.map((c) => c.name));
  if (!colNames.has('review_status')) {
    sqlite.exec("ALTER TABLE workflows ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved';");
  }
  if (!colNames.has('review_note')) {
    sqlite.exec("ALTER TABLE workflows ADD COLUMN review_note TEXT NOT NULL DEFAULT '';");
  }
}

export async function seedStarterData(ctx: DbContext): Promise<void> {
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
}
