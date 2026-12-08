---
title: System Overview & Deployment
type: architecture
updated: 2026-12-08
source_files:
  - package.json
  - Dockerfile
  - docker-compose.yml
  - apps/backend/src/server.ts
  - apps/backend/src/mock-lowcode-server.ts
---

# System Overview & Deployment

**API Ops Flow** เป็น Monorepo แบบ npm workspaces ที่มี 3 แพ็กเกจหลัก และรันบน Production ได้จาก Docker container เดียว

```mermaid
flowchart LR
    UI["@api-ops/frontend\nReact 19 + Vite 6 + Tailwind v4\nReact Flow + CodeMirror 6"] -- "REST + SSE" --> BE["@api-ops/backend\nFastify 5 (Node 24)"]
    SHARED["@api-ops/shared\nZod, Expressions, LoopScope,\nFieldMapper, UpstreamContext"] -.-> UI
    SHARED -.-> BE
    AGENT["External AI Agent\n(Antigravity / Cursor / Claude)"] -- "POST /mcp\nJSON-RPC 2.0 + Bearer" --> BE
    BE --> DB[("SQLite WAL\nnode:sqlite + Drizzle")]
    BE --> SB["Sandboxed Child Process\nNode / Python 3 (-I)"]
    BE -- "AES-256-GCM Headers\nDEV / UAT / PROD" --> EXT["Target APIs / Mock (:4100)"]
```

---

## 1. Monorepo Packages

| Workspace | Package Name | Responsibilities |
| :--- | :--- | :--- |
| `packages/shared` | `@api-ops/shared` | Single source of truth: Zod node/graph schemas, expression parser (`expression.ts`), upstream analyzer (`upstreamContext.ts`), loop scope tree (`loopScope.ts`), schema extractor (`schemaExtractor.ts`), field mapper engine (`fieldMapperEngine.ts`), If condition evaluator (`conditionEvaluator.ts`) |
| `apps/backend` | `@api-ops/backend` | Fastify 5 server (`:4000`), `node:sqlite` + Drizzle ORM, recursive Execution Engine + SSE `RunRegistry`, isolated JS/Python `codeRunner`, AES-256-GCM crypto, ExcelJS parser/exporter, 12-tool MCP Server (`/mcp`), static SPA serving, and bundled stateful Mock Enterprise Server (`:4100`) |
| `apps/frontend` | `@api-ops/frontend` | React 19 SPA with `@xyflow/react` workflow canvas, `LoopBoundaryLayer`, Waterfall Auto-Layout, 3-tab `NodeInspector`, n8n-style `VariablePickerPopover` & `ExpressionInput`, Drag & Drop `FieldMapperModal`, `CodeEditorModal`, `ExecutionDrawer`, plus Connections / Custom Nodes & MCP / Audit Logs pages |

> **Build Order Rule:** เสมอต้อง build `@api-ops/shared` ก่อน `backend` และ `frontend` (`npm run build` จัดลำดับให้แล้ว)

---

## 2. Runtime Prerequisites & Commands

- **Node.js:** v24+ (จำเป็นสำหรับ `node:sqlite` `DatabaseSync`)
- **Python 3:** optional บน local host (bundled มาพร้อมใน Docker image)

| Command | Action |
| :--- | :--- |
| `npm install` | ติดตั้ง dependency ทั้ง 3 workspaces |
| `npm run dev:all` | รัน Mock API (`:4100`) + Backend (`:4000`) + Vite Frontend (`:5173`) พร้อมกัน |
| `npm run build` | Build `shared` → `backend` → `frontend` |
| `npm run typecheck` | รัน `tsc --noEmit` ทั้ง 3 workspaces |
| `npm run test` | รัน Vitest (`@api-ops/shared` + `@api-ops/backend` E2E integration tests) |
| `docker compose up -d --build` | Build multi-stage `node:24-slim` image และรัน `api-ops-flow` (`:4000`) + `mock-lowcode-api` (`:4100`) |
| `docker compose down` | หยุด container โดยยังเก็บข้อมูลใน Docker Volume `api_ops_data` |

---

## 3. Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` / `HOST` | `4000` / `0.0.0.0` | พอร์ตและ bind address ของ Fastify server |
| `DATA_DIR` | `./data` (Docker: `/app/data`) | ที่เก็บ `api-ops.db`, `.secret.key` และโฟลเดอร์ `exports/` |
| `FRONTEND_DIST_DIR` | `apps/frontend/dist` | พาธไฟล์ static build ที่ Fastify เสิร์ฟที่ `/` |
| `APP_SECRET_KEY` | fallback `.secret.key` | Master key สำหรับเข้ารหัส AES-256-GCM (ควรตั้งค่าคงที่ใน Production เพื่อให้ย้าย DB ข้ามเครื่องได้) |
| `DEMO_API_BASE_URL` | `http://localhost:4100` (Docker: `http://mock-lowcode-api:4100`) | Base URL ของ Demo Connection ที่ seed อัตโนมัติตอนเปิดครั้งแรก |
| `PYTHON_BIN` | auto-detect (`python3` / `python`) | Override พาธ Python 3 binary สำหรับ Python Code Nodes |
| `API_OPS_MAX_HEAP_MB` (compose) | `2048` | ใส่ใน `NODE_OPTIONS=--max-old-space-size` ของ `api-ops-flow` เป็นเพดาน V8 heap (Issue #8) — Code node child process ไม่ได้รับค่านี้เพราะได้ env แยก |
| `API_OPS_MEM_LIMIT` (compose) | `3g` | `mem_limit` ของ container `api-ops-flow` (heap + native memory + SQLite + Code node child processes) |

---

## 4. Bundled Stateful Dummy Enterprise Server (`:4100`)

ไฟล์: `apps/backend/src/mock-lowcode-server.ts` (API Key ค่าเริ่มต้น: `demo-secret-key-2026`)
- **Live Telemetry Dashboard (`GET /`):** รีเฟรชทุก 750ms แสดง Active/Peak Concurrent, Method Counters, Latency P50/P95/Max, Stateful Users และ Ledger Settlements
- **Speed Profiles (`POST /_dashboard/config`):** `instant`, `realistic`, `slow_erp`, `extreme_chaos` (+ header `X-Simulate-Delay-Ms`)
- **Endpoints:** `GET/POST /api/v1/users`, `GET/PUT/PATCH/DELETE /api/v1/users/:id`, `POST/DELETE /api/v1/users/:id/roles`, `POST/GET /api/v1/transactions/settle`, `GET /api/v1/departments`, `GET /api/v1/metrics`, `GET /sample.xlsx`, `POST /api/v1/reset`

### Related Pages
- [Node Catalog](./node-catalog.md)
- [Database & Storage](./database-and-storage.md)
- [REST API & MCP Reference](./api-and-mcp-reference.md)
