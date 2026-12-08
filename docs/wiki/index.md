---
title: API Ops Flow — LLM Wiki Index
type: meta
updated: 2026-12-08
---

# API Ops Flow — LLM Wiki Index

ศูนย์รวมความรู้ของโปรเจกต์ **API Ops Flow** สำหรับทั้งคนและ AI Agent — เริ่มอ่านจากหน้านี้เพื่อเลือกเปิดเฉพาะหัวข้อที่ต้องใช้

> **Maintenance rules:** See [SCHEMA.md](./SCHEMA.md) · **Recent history:** See [log.md](./log.md) · **Agent guardrails:** See [AGENTS.md](../../AGENTS.md)

---

## Core Concepts (`concepts/`)

| Page | Summary | Primary Source Files |
| :--- | :--- | :--- |
| [Expressions, Chaining & Upstream Context](./concepts/expressions-and-chaining.md) | วิธีต่อสายโหนด `A → B → C`, ตัวแปร `{{input}}`, `{{nodeId.field}}`, `{{$("Node Label")}}`, `{{#N.field}}`, Pipe Filters (`\| trim \| lower \| date`), `{{now}}`, และ Live Preview | `packages/shared/src/expression.ts`, `packages/shared/src/upstreamContext.ts`, `apps/frontend/src/components/VariablePickerPopover.tsx`, `apps/frontend/src/components/ExpressionInput.tsx` |
| [Execution Engine & Nested Loops](./concepts/execution-and-nested-loops.md) | การรันกราฟ DAG, 6 โหมดรัน (`full`, `run_to_node`, `test_first_row`, `retry_failed`, `dry_run`, `resume_incomplete`), Smart Retry, Mute/Pin, Multi-step Audit Timeline, Recursive Nested Loops (depth 4) | `apps/backend/src/engine/executor.ts`, `apps/backend/src/engine/runRegistry.ts`, `apps/backend/src/engine/graphPlanner.ts`, `apps/backend/src/engine/executionStore.ts`, `apps/backend/src/engine/prodGuardrails.ts`, `apps/backend/src/engine/engineUtils.ts`, `apps/backend/src/engine/nodes/httpNode.ts`, `apps/backend/src/engine/nodes/dbNode.ts`, `apps/backend/src/engine/compositeRunner.ts`, `apps/backend/src/engine/runtimeContext.ts`, `apps/backend/src/engine/nodes/transformNodes.ts`, `apps/backend/src/engine/nodes/exportExcelNode.ts`, `packages/shared/src/loopScope.ts`, `packages/shared/src/conditionEvaluator.ts`, `packages/shared/src/graphValidator.ts` |
| [Security & Production Guardrails](./concepts/security-and-guardrails.md) | การเข้ารหัส AES-256-GCM, Header masking, Code Sandbox (JS/Python `-I`), Opt-in Multi-User Auth & RBAC (`admin`/`builder`/`operator`), Human-in-the-loop review, PROD 409 guard และข้อจำกัด MCP | `apps/backend/src/security/crypto.ts`, `apps/backend/src/services/authService.ts`, `apps/backend/src/services/codeRunner.ts`, `apps/backend/src/routes/mcp.ts` |
| [Code SDK (`sdk.*`) & Built-in Handbook](./concepts/code-sdk.md) | The frozen `sdk` global in JS Code nodes (36 functions: `str`/`num`/`to`/`date`/`arr`/`obj`), the `defineSdkFn` authoring rule (examples run as tests and generate docs/autocomplete/MCP), how the sandbox loads it by dynamic import, UTC/BE/Excel date defaults, and the read-only Handbook (`/api/handbook`, MCP `get_handbook_page`) | `packages/shared/src/codeSdk/`, `apps/backend/src/services/codeRunner.ts`, `apps/backend/src/services/handbookService.ts`, `apps/frontend/src/lib/sdkCompletions.ts` |

---

## Architecture & Technical References (`architecture/`)

| Page | Summary | Primary Source Files |
| :--- | :--- | :--- |
| [System Overview & Deployment](./architecture/system-overview.md) | โครงสร้าง npm workspaces (`shared`/`backend`/`frontend`), Shared-First pattern, Local dev, Docker multi-stage build และ Mock Enterprise API (`:4100`) | `package.json`, `Dockerfile`, `docker-compose.yml`, `apps/backend/src/server.ts`, `apps/backend/src/mock-lowcode-server.ts` |
| [Node Catalog (18 Built-in Types)](./architecture/node-catalog.md) | สเปก Config, Input/Output shape และ Flow behavior ของทั้ง 18 โหนด (รวม `sql_query`, `db_operation`, `component_input`, `component_output` และ ComfyUI-style Composite `custom_node`) + เช็กลิสต์เวลาเพิ่มโหนดใหม่ | `packages/shared/src/types.ts`, `packages/shared/src/fieldMapperEngine.ts`, `packages/shared/src/schemaExtractor.ts`, `apps/backend/src/services/dbDriverService.ts` |
| [Database & Storage](./architecture/database-and-storage.md) | `node:sqlite` (WAL) + Drizzle `sqlite-proxy`, สคีมา 22 ตาราง (รวม `mcp_audit_logs`, `uploaded_files`, DB Connections `db_config_encrypted`, Composite `sub_graph_json`), `demo-ops.db` starter DB และ Idempotent boot migrations | `apps/backend/src/db/schema.ts`, `apps/backend/src/db/index.ts`, `apps/backend/src/db/seed.ts`, `apps/backend/src/services/dbDriverService.ts` |
| [REST API & MCP Reference](./architecture/api-and-mcp-reference.md) | รายการ Endpoint REST ทั้งหมด (`/api/*`), DB Test/Schema Introspection, File Vault, Versioning/Diff/Rollback, Cron/Webhook/Notifications, Auth/Users RBAC, SSE Stream, 37 MCP Tools (`/mcp`, including `get_workspace_context`, `patch_workflow_draft`, batch `get_handbook_page`/`get_wiki_page`) และ Portable Workflow Bundle | `apps/backend/src/routes/*.ts`, `apps/backend/src/services/versionService.ts`, `apps/backend/src/services/schedulerService.ts` |
| [Frontend Canvas & UX](./architecture/frontend-canvas-and-ux.md) | React Flow canvas, ComfyUI Component Grouping & Subgraph Drill-Down, DB Connections & Query Inspector, Undo/Redo & Copy/Paste, Pre-Flight Validation Badges, Sticky Notes, Mute/Pin, Dry-Run Preview, Virtualized Tables, และ CodeMirror 6 (JS/PY/JSON/SQL) | `apps/frontend/src/App.tsx`, `apps/frontend/src/components/*.tsx`, `apps/frontend/vite.config.ts` |

---

## Decisions (`decisions/`)

| Page | Summary |
| :--- | :--- |
| [Architecture Decision Records (ADR)](./decisions/adr-log.md) | บันทึกเหตุผลและข้อแลกเปลี่ยนของการตัดสินใจทางเทคนิคหลักในโปรเจกต์ |

---

## Quick Source-to-Wiki Lookup

- **Editing expression syntax or variable suggestions?** → [Expressions, Chaining & Upstream Context](./concepts/expressions-and-chaining.md)
- **Editing `executor.ts` or loop behavior?** → [Execution Engine & Nested Loops](./concepts/execution-and-nested-loops.md)
- **Adding a new built-in node?** → [Node Catalog](./architecture/node-catalog.md#checklist-adding-a-new-built-in-node-type)
- **Adding or changing an `sdk.*` function or Handbook page?** → [Code SDK & Built-in Handbook](./concepts/code-sdk.md)
- **Touching auth, encryption, sandbox, or MCP?** → [Security & Production Guardrails](./concepts/security-and-guardrails.md)
- **Adding DB columns or tables?** → [Database & Storage](./architecture/database-and-storage.md)
- **Touching React Flow layout or NodeInspector UI?** → [Frontend Canvas & UX](./architecture/frontend-canvas-and-ux.md)
