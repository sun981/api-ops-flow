---
title: Database & Storage
type: architecture
updated: 2026-11-29
source_files:
  - apps/backend/src/db/schema.ts
  - apps/backend/src/db/index.ts
  - apps/backend/src/db/seed.ts
  - apps/backend/src/services/dbDriverService.ts
---

# Database & Storage

ใช้ built-in **`node:sqlite`** (`DatabaseSync` ของ Node.js 24+) คู่กับ **`drizzle-orm/sqlite-proxy`** โดยเปิด WAL mode (`PRAGMA journal_mode = WAL`) และ Foreign Keys (`PRAGMA foreign_keys = ON`) — ไม่ต้อง compile native C++ addon (`better-sqlite3`)

---

## 1. Storage Layout (`<DATA_DIR>`)

```text
data/ (Docker: /app/data — volume api_ops_data)
├── api-ops.db        # Main SQLite database (WAL mode)
├── demo-ops.db       # Starter SQLite sample DB (table: demo_customers) for testing DB Nodes & DB Components
├── .secret.key       # Auto-generated 32-byte AES-256-GCM key (fallback if APP_SECRET_KEY unset)
├── exports/          # Generated .xlsx / .csv execution reports
└── uploads/          # Uploaded File Vault (files for HTTP multipart/form-data & MCP upload_file)
```

---

## 2. Implementation Invariants (`apps/backend/src/db/index.ts`)

1. **Boolean Sanitization:** `node:sqlite` รับเฉพาะ SQLite primitives (`string`, `number`, `null`, `Uint8Array`) — `sanitizeParams()` แปลง `boolean` เป็น `1`/`0` และ `undefined` เป็น `null` อัตโนมัติก่อน bind
2. **Array Rows for Drizzle Proxy:** เรียก `stmt.setReturnArrays(true)` เพื่อให้โครงสร้างแถวตรงกับ Drizzle `sqlite-proxy`
3. **Zero-Step Idempotent Boot Migrations:** `createDatabase()` รัน `CREATE TABLE IF NOT EXISTS` และ `ALTER TABLE` แบบตรวจคอลัมน์ก่อนเสมอ เพื่อให้ Docker volume เดิม (`api_ops_data`) อัปเกรดได้อัตโนมัติตอนบูตโดยไม่ต้องรัน migration CLI แยก
4. **Starter Seeding (`seedStarterData`):** สร้าง Demo Connection (`conn_demo_lowcode`), Demo Mapping Preset (`preset_hr_users`), Demo Workflow (`wf_demo_add_users`), ตัวอย่าง Custom Nodes และ default MCP settings ครั้งแรกที่ DB ว่าง

---

## 3. Tables Schema (14 Tables — `apps/backend/src/db/schema.ts`)

| Table | Primary Key | Purpose & Notable Columns |
| :--- | :--- | :--- |
| `projects` | `id` | Workflow organization folders/projects (`name`, `description`, `color`: `indigo`/`emerald`/`sky`/`amber`/`rose`/`violet`/`cyan`/`slate`, timestamps) — ลบ Project จะย้าย workflows ข้างในกลับไป `project_id = NULL` อย่างปลอดภัย |
| `connections` | `id` | Platform/Database connection profile (`name`, `description`, `kind`: `'http'` \| `'database'`, timestamps) |
| `connection_envs` | `id` | Config แยกตาม `env` (`DEV`/`UAT`/`PROD`), `base_url`, `headers_encrypted` (AES-256-GCM), `db_config_encrypted` (AES-256-GCM สำหรับ PostgreSQL/MySQL/SQLite/MSSQL), FK `connection_id` cascade |
| `workflows` | `id` | `name`, `description`, `project_id` (nullable FK → `projects.id` ON DELETE SET NULL), `graph_json`, `is_locked`, `default_env`, `review_status`, `review_note`, `created_by`, `schedule_enabled`, `schedule_cron`, `webhook_enabled`, `webhook_token_encrypted` (AES-256-GCM), `notify_webhook_url`, `notify_on` |
| `workflow_versions` | `id` | Immutable workflow snapshots (`workflow_id` FK cascade, `version_number`, `name`, `graph_json`, `change_summary`, `created_by`, `created_at`) สำหรับ Diff & Rollback |
| `custom_nodes` | `id` | Reusable Code (`JS`/`Python`) และ ComfyUI-style Composite Components (`kind`: `'code'` \| `'composite'`, `language`, `mode`, `timeout_ms`, `params_schema_json`, `code`, `input_ports_json`, `output_ports_json`, `sub_graph_json`, `sample_input_json`, `last_test_output_json`, `review_status`, `created_by`, `review_note`) |
| `mapping_presets` | `id` | Reusable Field Mapper templates (`target_fields_json`, `mappings_json`, `array_mappings_json`) |
| `app_settings` | `key` | Key-value settings (`mcp_enabled`, `mcp_token_encrypted`, `auth_enabled`) |
| `executions` | `id` | Top-level audit run summary (`workflow_id`, `env`, `mode`, `target_node_id`, `parent_execution_id`, `triggered_by`, `trigger_type`, `status`, `total_items`, `success_count`, `failed_count`, `skipped_count`, `export_file_name`, `error`, `started_at`, `finished_at`) |
| `execution_node_runs` | `id` | Per-node execution audit (`execution_id` FK cascade, `node_id`, `node_type`, `node_label`, `status`, `item_count`, `output_preview_json`, `output_json`, `error`) |
| `execution_item_logs` | `id` | Permanent per-item HTTP audit log (`execution_id` FK cascade, `loop_node_id`, `item_index`, `status`, `original_row_json`, `mapped_payload_json`, `http_method`, `request_url`, `masked_headers_json`, `request_body_json`, `http_status`, `response_body_json`, `error_message`, `duration_ms`, `steps_json`) |
| `users` | `id` | Opt-in Multi-User accounts (`username` unique, `display_name`, `password_hash` scrypt+salt, `role`: `admin`/`builder`/`operator`, `is_active`) — seed default `admin` / `admin1234` เมื่อตารางว่าง |
| `sessions` | `id` | Active login sessions (`user_id` FK cascade, `token_hash` SHA-256, `expires_at` 7-day TTL) |
| `uploaded_files` | `id` | Metadata ของไฟล์ใน `data/uploads/` (`original_name`, `stored_name`, `mime_type`, `size_bytes`, `uploaded_by`, `created_at`) สำหรับ HTTP `multipart/form-data` และ MCP `upload_file` |

### Related Pages
- [Security & Production Guardrails](../concepts/security-and-guardrails.md)
- [Execution Engine & Nested Loops](../concepts/execution-and-nested-loops.md)
- [ADR-001: Built-in `node:sqlite` + Drizzle Proxy](../decisions/adr-log.md#adr-001-built-in-nodesqlite--drizzle-sqlite-proxy)
