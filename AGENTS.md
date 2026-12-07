# AGENTS.md — API Ops Flow

Instructions and architectural invariants for AI coding agents working in this repository.

## Project Overview
**API Ops Flow** is a Visual Production API Runner (n8n-inspired canvas + Postman-style API operations + Excel bulk runner) built for executing real operational API workflows against low-code platforms and enterprise APIs.

Core capabilities:
- **Visual Node Workflow (Full Control Graph):** 18 built-in node types (`excel_input`, `manual_form`, `field_mapper`, `sql_query`, `set_fields`, `code`, `custom_node`, `loop`, `if_condition`, `switch`, `wait`, `merge`, `http_request`, `db_operation`, `export_excel`, `sticky_note`, `component_input`, `component_output`), recursive nested loops (up to depth 4), multi-color Loop Boundaries (`LoopBoundaryLayer.tsx` + shared `analyzeLoopScopes`), and Waterfall/Nested Auto-Layout (`graphLayout.ts`, `Shift+L`).
- **ComfyUI-Style Composite Components & Multi-Dialect Database Operations:** Package any group of nodes (`DB` / `HTTP` / `If` / `Mapper` / `Code`) into reusable **Composite Component Nodes** (`custom_node` with `kind: 'composite'`, named Input/Output ports, dynamic `paramsSchema`, Canvas multi-select "Group into Component", and Subgraph Drill-Down editing); execute parameterized SQL (`SELECT`/`INSERT`/`UPDATE`/`DELETE`/`RAW SQL`) against **PostgreSQL, MySQL/MariaDB, SQLite, and MS SQL Server** with encrypted `DEV`/`UAT`/`PROD` DB Connections, table/column discovery, WHERE guards, and deep PROD confirmation scanning.
- **n8n-Style Chaining, Expressions & Upstream Picker:** Seamless `A -> B -> C` chaining with flowing `{{input}}` (passes through `If Condition`), immutable `{{loop.item}}`, cross-node `{{nodeId.field}}` & `{{$("Node Label").field}}` references, per-node loop output capture, safe Row-1 `run_to_node` inside loops, grouped `VariablePickerPopover`, live `ExpressionInput` source badges/previews, and an `Upstream` tab in `NodeInspector.tsx`.
- **Real-Time Visual Execution Feedback:** Live Execution HUD, Global Current Tasks Monitor, multi-node parallel `RUNNING` glow, animated active edges, per-node `loop:node_step` SSE events (`Row X/Y › Sub A/B`), and chronological **Live Node Trace** tab in `ExecutionDrawer.tsx`.
- **GET Schema Discovery + Drag & Drop Field Mapper:** Fetch sample JSON from a `GET` endpoint via backend proxy, pick nested data paths, exclude read-only fields, drag-and-drop map Excel columns to nested API fields with transforms & lookup tables, and save reusable Mapping Presets.
- **Sandboxed Code & Reusable Custom Nodes:** Isolated JavaScript (Node.js) and Python 3 (`-I`) execution with dynamic form parameters (`paramsSchema`) and human-in-the-loop review (`pending_review` / `approved` / `rejected`).
- **Built-in MCP Server (`/mcp` — 37 tools):** Streamable HTTP JSON-RPC 2.0 server allowing external AI agents to bootstrap workspace context in 1 call (`get_workspace_context`), batch-read Handbook (`sdk/cheatsheet`, `nodes/reference`) & API Wiki pages, discover `DEV`/`UAT` HTTP & Database schemas (`inspect_db_schema`), upload spreadsheets/files, author or surgically patch (`patch_workflow_draft`) Code/Composite Component & Workflow drafts with backend auto-layout, self-test & inspect outputs/logs in 1 turn (`run_workflow_dev` with `inspectNodeIds[]`), and debug (`list_active_executions`, `get_execution_detail`, `patch_execution_item`) while strictly blocking `PROD`.
- **Portable Workflow JSON Import/Export:** Secret-safe `.workflow.json` bundles (`schemaVersion: "1.0"`) with optional Excel PII row stripping and bundled Custom Nodes.
- **Permanent Full Audit Log, Safe Bulk Runner & Stateful Mock Server (`:4100`):** SSE live progress, `run_to_node`, `test_first_row`, inline edit + `retry_failed`, `.xlsx`/`.csv` report exports, and a bundled stateful Dummy Enterprise Server (`GET`/`POST`/`PUT` optimistic lock/`PATCH`/`DELETE`/ERP Ledger Settlement + Live Metrics Dashboard).

---

## Monorepo Layout (npm workspaces)
```text
api-management/
├── packages/
│   └── shared/                 # @api-ops/shared — Zod schemas, types, expression resolver, schema extractor, field mapper, If evaluator, Loop scope tree
├── apps/
│   ├── backend/                # @api-ops/backend — Fastify 5 API, Drizzle + node:sqlite (WAL), Recursive Execution Engine, SSE, Code Runner, MCP Server, Stateful Mock Server
│   └── frontend/               # @api-ops/frontend — React 19, Vite 6, Tailwind v4, @xyflow/react (React Flow), CodeMirror 6, LoopBoundaryLayer, Waterfall Auto-Layout
├── docs/
│   ├── ARCHITECTURE.md         # Detailed system design, DB schema, execution flow, and MCP tool reference
│   └── wiki/                   # Living LLM Wiki (SCHEMA.md, index.md, log.md, concepts/, architecture/, decisions/)
├── llms.txt                    # Root LLM/Agent entrypoint linking to AGENTS.md & docs/wiki/index.md
├── Dockerfile                  # Multi-stage node:24-slim build (includes python3 stdlib runtime)
└── docker-compose.yml          # Runs api-ops-flow (:4000) + optional mock-lowcode-api (:4100)
```

---

## Prerequisites & Commands
- **Runtime:** Node.js **v24+** (required for built-in `node:sqlite` `DatabaseSync` — avoids C++ native addons like `better-sqlite3`).
- **Install:** `npm install`
- **Build all workspaces:** `npm run build` *(always rebuild `@api-ops/shared` after editing `packages/shared/src/`)*
- **Typecheck all workspaces:** `npm run typecheck`
- **Run all tests (Vitest):** `npm run test`
- **Local dev (mock API + backend + frontend):** `npm run dev:all`
- **Docker build & run:** `docker compose up -d --build` (app served at `http://localhost:4000`, mock API at `http://localhost:4100`)
- **Docker stop (preserving SQLite volume `api_ops_data`):** `docker compose down`

---

## Engineering Conventions
1. **Shared Logic First:** Put node schemas, graph contracts, template expression logic (`{{node.field}}`), field mapping transforms, and condition evaluators in `packages/shared` so Frontend live dry-run preview and Backend execution stay 100% identical.
2. **Database (`node:sqlite` + Drizzle `sqlite-proxy`):**
   - Schema lives in `apps/backend/src/db/schema.ts`.
   - Table creation and idempotent `ALTER TABLE` upgrades live in `apps/backend/src/db/index.ts` so existing Docker SQLite volumes migrate safely on boot without manual migration steps.
   - Because `node:sqlite` expects SQLite primitives, booleans are converted to `0`/`1` in `sanitizeParams()` and `stmt.setReturnArrays(true)` is used for Drizzle proxy rows.
3. **Frontend Editors:** Always use `apps/frontend/src/components/SyntaxEditor.tsx` (CodeMirror 6 + One Dark, fully bundled offline) for JavaScript, Python, and JSON editing—never raw unstyled `<textarea>` for code/JSON.
4. **Adding a New Built-in Node Type:** Update all 4 places together:
   - `packages/shared/src/types.ts` (`NodeTypeSchema`, config Zod schema, `NodeConfigMap`, `createDefaultNodeConfig`) & `packages/shared/src/upstreamContext.ts` (`deriveFlowOutput` / `inferStaticNodeOutput`)
   - `apps/backend/src/engine/executor.ts` (top-level switch + loop body handler if applicable)
   - `apps/frontend/src/components/WorkflowNodeCard.tsx` (`NODE_META` + `getNodeSummary`)
   - `apps/frontend/src/components/NodeInspector.tsx` + `apps/frontend/src/App.tsx` (`NODE_TYPES_LIST`)
5. **Living LLM Wiki (`docs/wiki/` + `llms.txt`):**
   - Start architectural lookups from `docs/wiki/index.md` (follow `docs/wiki/SCHEMA.md`).
   - Whenever you add features, change execution/expression contracts, modify DB schema, add API/MCP routes, or make key technical decisions, update the affected page(s) in `docs/wiki/` (and `docs/wiki/decisions/adr-log.md` if applicable) and append an entry to `docs/wiki/log.md`.
6. **Code SDK:** add functions only via `defineSdkFn` in `packages/shared/src/codeSdk/`; examples are executed as tests and generate the Handbook/autocomplete/MCP reference. Never hand-edit generated Handbook pages (`sdk/*`), and keep `codeSdk/` importing only from `codeSdk/` (checked against `dist`). See `docs/wiki/concepts/code-sdk.md`.

---

## Security & Production Guardrail Invariants (DO NOT RELAX)
1. **Never Leak Secrets:**
   - Encrypt connection headers at rest with AES-256-GCM (`apps/backend/src/security/crypto.ts`).
   - Always mask sensitive header values via `maskHeadersForAudit()` before writing to `execution_item_logs` or returning from schema discovery.
   - Workflow JSON exports (`GET /api/workflows/:id/export`) and MCP `list_connections` MUST export only header key names—never secret values.
2. **Sandboxed Code Execution (`apps/backend/src/services/codeRunner.ts`):**
   - Run JS (`node`) and Python (`python3 -I`) in child processes with **stripped environment variables** (never pass `APP_SECRET_KEY` or host secrets).
   - Always enforce `timeoutMs` kill, `AbortSignal` cancellation, and max output buffer limit.
3. **MCP & Human-in-the-Loop Guardrails (`apps/backend/src/routes/mcp.ts` & `executor.ts`):**
   - `/mcp` MUST check `mcp_enabled` and validate the encrypted Bearer Token from `app_settings`.
   - MCP tools MUST block `env === 'PROD'` and MUST NOT expose full production execution.
   - Every Custom Node or Workflow created/updated via MCP MUST be forced to `reviewStatus = 'pending_review'`.
   - `startWorkflowExecution()` MUST reject `env === 'PROD'` if the workflow or any referenced `custom_node` has `reviewStatus !== 'approved'`, and MUST require `confirmProd: true` when mutating HTTP methods (`POST`/`PUT`/`PATCH`/`DELETE`) target `PROD`.

---

## Verification Checklist Before Finishing Changes
1. Run `npm run build && npm run typecheck && npm run test` and ensure 0 errors and all tests pass.
2. When modifying backend routes, engine logic, or `Dockerfile`, rebuild and smoke-test inside Docker (`docker compose up -d --build`) against `/api/health`, `/mcp`, and `http://localhost:4000`.
3. Never commit `data/`, `*.db*`, `.secret.key`, `.env`, `node_modules/`, or `dist/`.
