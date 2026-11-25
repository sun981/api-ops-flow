---
title: API Ops Flow — LLM Wiki Index
type: meta
updated: 2026-11-25
---

# API Ops Flow — LLM Wiki Index

ศูนย์รวมความรู้ของโปรเจกต์ **API Ops Flow** สำหรับทั้งคนและ AI Agent — เริ่มอ่านจากหน้านี้เพื่อเลือกเปิดเฉพาะหัวข้อที่ต้องใช้

> **Maintenance rules:** See [SCHEMA.md](./SCHEMA.md) · **Recent history:** See [log.md](./log.md) · **Agent guardrails:** See [AGENTS.md](../../AGENTS.md)

---

## Core Concepts (`concepts/`)

| Page | Summary | Primary Source Files |
| :--- | :--- | :--- |
| [Expressions, Chaining & Upstream Context](./concepts/expressions-and-chaining.md) | วิธีต่อสายโหนด `A → B → C`, ตัวแปร `{{input}}`, `{{nodeId.field}}`, `{{$("Node Label")}}`, `{{loop.item}}`, โครงสร้าง `analyzeUpstreamContext` และ Live Preview | `packages/shared/src/expression.ts`, `packages/shared/src/upstreamContext.ts`, `apps/frontend/src/components/VariablePickerPopover.tsx`, `apps/frontend/src/components/ExpressionInput.tsx` |
| [Execution Engine & Nested Loops](./concepts/execution-and-nested-loops.md) | การรันกราฟ DAG, 4 โหมดรัน (`full`, `run_to_node`, `test_first_row`, `retry_failed`), Recursive Nested Loops (depth 4), Per-node output capture, SSE events | `apps/backend/src/engine/executor.ts`, `packages/shared/src/loopScope.ts`, `packages/shared/src/conditionEvaluator.ts` |
| [Security & Production Guardrails](./concepts/security-and-guardrails.md) | การเข้ารหัส AES-256-GCM, Header masking, Code Sandbox (JS/Python `-I`), Human-in-the-loop review, PROD 409 confirmation และข้อจำกัด MCP | `apps/backend/src/security/crypto.ts`, `apps/backend/src/services/codeRunner.ts`, `apps/backend/src/routes/mcp.ts`, `apps/backend/src/engine/executor.ts` |

---

## Architecture & Technical References (`architecture/`)

| Page | Summary | Primary Source Files |
| :--- | :--- | :--- |
| [System Overview & Deployment](./architecture/system-overview.md) | โครงสร้าง npm workspaces (`shared`/`backend`/`frontend`), Shared-First pattern, Local dev, Docker multi-stage build และ Mock Enterprise API (`:4100`) | `package.json`, `Dockerfile`, `docker-compose.yml`, `apps/backend/src/server.ts`, `apps/backend/src/mock-lowcode-server.ts` |
| [Node Catalog (10 Built-in Types)](./architecture/node-catalog.md) | สเปก Config, Input/Output shape และ Flow behavior ของทั้ง 10 โหนด + เช็กลิสต์เวลาเพิ่มโหนดใหม่ | `packages/shared/src/types.ts`, `packages/shared/src/fieldMapperEngine.ts`, `packages/shared/src/schemaExtractor.ts` |
| [Database & Storage](./architecture/database-and-storage.md) | `node:sqlite` (WAL) + Drizzle `sqlite-proxy`, สคีมา 9 ตาราง, `sanitizeParams()` และ Idempotent boot migrations | `apps/backend/src/db/schema.ts`, `apps/backend/src/db/index.ts`, `apps/backend/src/db/seed.ts` |
| [REST API & MCP Reference](./architecture/api-and-mcp-reference.md) | รายการ Endpoint REST ทั้งหมด (`/api/*`), SSE Stream, 12 MCP Tools (`/mcp`) และ Portable Workflow Bundle (`schemaVersion: "1.0"`) | `apps/backend/src/routes/*.ts` |
| [Frontend Canvas & UX](./architecture/frontend-canvas-and-ux.md) | React Flow canvas, Multi-color `LoopBoundaryLayer`, Waterfall Auto-Layout (`Shift+L`), 3-Tab `NodeInspector`, CodeMirror 6 และ `ExecutionDrawer` | `apps/frontend/src/App.tsx`, `apps/frontend/src/components/*.tsx`, `apps/frontend/src/utils/graphLayout.ts` |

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
- **Touching auth, encryption, sandbox, or MCP?** → [Security & Production Guardrails](./concepts/security-and-guardrails.md)
- **Adding DB columns or tables?** → [Database & Storage](./architecture/database-and-storage.md)
- **Touching React Flow layout or NodeInspector UI?** → [Frontend Canvas & UX](./architecture/frontend-canvas-and-ux.md)
