---
title: Database & Storage
type: architecture
updated: 2026-12-07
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

## 3. Tables Schema (22 Tables — `apps/backend/src/db/schema.ts`)

| Table | Primary Key | Purpose & Notable Columns |
| :--- | :--- | :--- |
| `projects` | `id` | Workflow organization folders/projects (`name`, `description`, `color`: `indigo`/`emerald`/`sky`/`amber`/`rose`/`violet`/`cyan`/`slate`, timestamps) — ลบ Project จะย้าย workflows ข้างในกลับไป `project_id = NULL` อย่างปลอดภัย |
| `connections` | `id` | Platform/Database connection profile (`name`, `description`, `kind`: `'http'` \| `'database'`, timestamps) |
| `connection_envs` | `id` | Config แยกตาม `env` (`DEV`/`UAT`/`PROD`), `base_url`, `headers_encrypted` (AES-256-GCM), `db_config_encrypted` (AES-256-GCM สำหรับ PostgreSQL/MySQL/SQLite/MSSQL), FK `connection_id` cascade |
| `workflows` | `id` | `name`, `description`, `project_id` (nullable FK → `projects.id` ON DELETE SET NULL), `graph_json`, `is_locked`, `default_env`, `review_status`, `review_note`, `approved_fingerprint`, `approved_by`, `approved_at`, `created_by`, **`revision`** (INTEGER, default 1 — Optimistic Concurrency token สำหรับ `PUT ... expectedRevision`; เพิ่มเฉพาะเมื่อเนื้อหาบน Canvas เปลี่ยน: name/description/graph/default_env/is_locked ผ่าน PUT, Approve draft, Rollback, MCP `upload_spreadsheet_to_node` — การ review/automation/rotate token/ย้าย project ไม่เพิ่ม), `schedule_enabled`, `schedule_cron`, `webhook_enabled`, `webhook_token_encrypted` (AES-256-GCM), `notify_webhook_url`, `notify_on` |
| `workflow_versions` | `id` | Immutable workflow snapshots (`workflow_id` FK cascade, `version_number`, `name`, `graph_json`, `node_count`/`edge_count` (nullable INTEGER, เติมตอนสร้างและ backfill ตอน boot ด้วย `json_array_length` สำหรับแถวเก่า), `change_summary`, `created_by`, `created_at`) สำหรับ Diff & Rollback — เลขเวอร์ชันถัดไปหาด้วย `SELECT max(version_number)`; รายการ versions ไม่เคยอ่าน `graph_json`; บันทึกที่เปลี่ยนแค่ตำแหน่งโหนด (layout-only) ไม่สร้าง version (แต่ยังเพิ่ม `revision`); เก็บล่าสุด `WORKFLOW_VERSION_KEEP` เวอร์ชันต่อ workflow (default 50, `0` = เก็บทั้งหมด, ค่าอื่น clamp 5..10000) — Rollback ไปเวอร์ชันที่ถูกลบแล้วตอบ 404 |
| `custom_nodes` | `id` | Reusable Code (`JS`/`Python`) และ ComfyUI-style Composite Components (`kind`: `'code'` \| `'composite'`, `language`, `mode`, `timeout_ms`, `params_schema_json`, `code`, `input_ports_json`, `output_ports_json`, `sub_graph_json`, `sample_input_json`, `last_test_output_json`, `review_status`, `created_by`, `review_note`) |
| `mapping_presets` | `id` | Reusable Field Mapper templates (`target_fields_json`, `mappings_json`, `array_mappings_json`) |
| `app_settings` | `key` | Key-value settings (`mcp_enabled`, `mcp_token_encrypted`, `auth_enabled`) |
| `executions` | `id` | Top-level audit run summary (`workflow_id`, `env`, `mode`, `target_node_id`, `parent_execution_id`, `triggered_by`, `trigger_type`, `status`, `total_items`, `success_count`, `failed_count`, `skipped_count`, `export_file_name`, `error`, `started_at`, `finished_at`) |
| `execution_node_runs` | `id` | Per-node execution audit (`execution_id` FK cascade, `node_id`, `node_type`, `node_label`, `status`, `item_count`, `output_preview_json`, `output_json` [สำหรับ depth-0 `loop` ที่เกิน `50` แถวหรือ `64 KB` จะเก็บเฉพาะ summary + preview slice ≤20 แถวพร้อม marker `_itemsExternalized: true` แทนการเก็บทุกแถวซ้ำ], `logs_json` [capped `console.log` lines from Code nodes], `error`) |
| `execution_item_logs` | `id` | Permanent per-item HTTP/DB audit log (`execution_id` FK cascade, `loop_node_id`, `item_index`, `status`, `original_row_json`, `mapped_payload_json`, `http_method`, `request_url`, `masked_headers_json`, `request_body_json`, `http_status`, `response_body_json`, `error_message`, `duration_ms`, `steps_json`, `extra_json` [Merge `extraFields` ต่อแถว — idempotent boot migration; NULL สำหรับแถวเก่าหรือแถวที่ไม่มี Merge extra], `created_at`) — มี composite index `idx_item_logs_exec_loop(execution_id, loop_node_id, item_index, created_at)` สำหรับ reconstruct loop items อย่างรวดเร็ว |
| `execution_item_patches` | `id` | Permanent audit history of every payload patch made by Human UI or MCP Agent (`execution_id` FK cascade, `item_log_id` FK cascade, `item_index`, `previous_payload_json`, `next_payload_json`, `changed_paths_json`, `reason`, `patched_by`, `actor_type`: `mcp`\|`human`, `created_at`) |
| `users` | `id` | Opt-in Multi-User accounts (`username` unique, `display_name`, `password_hash` scrypt+salt, `role`: `admin`/`builder`/`operator`, `is_active`) — seed default `admin` / `admin1234` เมื่อตารางว่าง |
| `sessions` | `id` | Active login sessions (`user_id` FK cascade, `token_hash` SHA-256, `expires_at` 7-day TTL) |
| `uploaded_files` | `id` | Metadata ของไฟล์ใน `data/uploads/` (`original_name`, `stored_name`, `mime_type`, `size_bytes`, `uploaded_by`, `created_at`) สำหรับ HTTP `multipart/form-data` และ MCP `upload_file` |
| `wiki_shelves` | `id` | ชั้นหนังสือ API Wiki แยกตามระบบ/ผู้ให้บริการ (`name` unique, `slug`, `description`, `color`, `icon`, `connection_id` nullable FK → `connections.id` ON DELETE SET NULL, `overview_notes`, `created_by`) — seed Starter Shelf `Mock Enterprise API (:4100)` ผ่าน `app_settings.starter_wiki_seeded` |
| `wiki_pages` | `id` | หน้าเอกสาร Guide หรือ Endpoint Spec (`shelf_id` FK cascade, `title`, `section`, `page_type`: `guide`\|`endpoint`, `source`: `official_docs`\|`network_capture`\|`agent_discovered`\|`other`, `http_method`, `path`, `query_params_json`, `required_headers_json` [auto-masked secrets], `request_sample_json`, `response_sample_json`, `tags_json`, `content` Markdown, `verification_status`: `verified`\|`ai_draft`\|`updated_by_ai`, `last_verified_at`, `verified_by`, `created_by`, `updated_by`) |
| `wiki_page_revisions` | `id` | Snapshot ประวัติก่อนการแก้ไขหน้า Wiki (`page_id` FK cascade, `revision_number`, `snapshot_json`, `change_summary`, `author`, `author_type`: `human`\|`agent`, `created_at`) สำหรับตรวจสอบและ Revert เมื่อคนหรือ AI อัปเดต |
| `workflow_node_comments` | `id` | Threaded Comments ของแต่ละโหนดใน Workflow (`workflow_id` FK cascade, `node_id`, `author`, `author_type`: `human`\|`agent`, `body`, `pinned`, `resolved`, `resolved_by`, `resolved_at`) — แยกตารางจาก `workflows.graph_json` เพื่อให้คอมเมนต์ได้แม้ Flow ถูกล็อกหรือ Approved สำหรับ PROD แล้ว |
| `workflow_change_drafts` | `id` | ร่างการแก้ไขจาก AI แยกจาก Active Workflow (`workflow_id` FK cascade, `status`: `pending_review`\|`approved`\|`changes_requested`\|`needs_re_review`, `draft_revision`, `base_version_number`, `ai_summary`, `base_snapshot_json`, `draft_snapshot_json`, `approval_fingerprint`, `approved_fingerprint`, `approved_revision`, `approved_by`, `approved_at`, `approved_workflow_version_id`) |
| `workflow_review_decisions` | `id` | ประวัติการส่งร่างและตัดสินใจถาวร (`draft_id` FK cascade, `workflow_id` FK cascade, `draft_revision`, `decision`: `submitted`\|`approved`\|`changes_requested`\|`invalidated`, `actor`, `actor_type`, `note`, `approval_fingerprint`, `target_env`, `created_at`) |
| `mcp_audit_logs` | `id` | บันทึกทุกการเรียก `POST /mcp` (`initialize`, `tools/list`, `tools/call`, errors; ยกเว้น `ping`) เพื่อวิเคราะห์ context bloat (`rpc_method`, `tool_name`, `client_info`, `status`, `http_status`, `duration_ms`, `request_chars`, `raw_response_chars`, `response_chars`, `est_response_tokens`, `was_truncated`, `inner_truncated`, `cap_stage`, `workflow_id`, `execution_id`, `request_args_json` [redacted secrets/base64 ≤16 KB], `response_body` [capped ≤36.5 KB], `error_message`, `created_at`) — auto-prune เก็บล่าสุด 5,000 แถว |

### Related Pages
- [Security & Production Guardrails](../concepts/security-and-guardrails.md)
- [Execution Engine & Nested Loops](../concepts/execution-and-nested-loops.md)
- [ADR-001: Built-in `node:sqlite` + Drizzle Proxy](../decisions/adr-log.md#adr-001-built-in-nodesqlite--drizzle-sqlite-proxy)
