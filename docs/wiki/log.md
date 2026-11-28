---
title: LLM Wiki Activity Log
type: meta
updated: 2026-11-28
---

# Wiki Activity Log

Append-only chronological log of wiki creation, code-to-wiki ingests, architectural decisions, and lint passes.

---

## [2026-11-28] ux | ComfyUI Canvas Ergonomics (Quick-Add, Wire Drop Auto-Connect, Drag-Drop, Context Menu, Port-Colored Wires) & Delete Fix
- **Problem:** Canvas lacked fast ComfyUI/n8n authoring ergonomics (click-only sidebar, no Quick-Add search, no wire-drop auto-connect, no right-click context menu, mostly uniform gray wires), and deleting custom components/connections failed in Fastify 5 + embedded webviews due to bodyless `Content-Type: application/json` and blocked `window.confirm()`.
- **Change:**
  - **Delete & Fastify Fix:** Fixed `apiFetch()` in `apps/frontend/src/api/client.ts` to omit `Content-Type: application/json` on bodyless requests, added empty-JSON-body tolerance in `apps/backend/src/server.ts`, gated demo component seeding once via `app_settings` (`starter_db_components_seeded`) in `apps/backend/src/db/index.ts`, and replaced `window.confirm()` with inline 2-step confirmation buttons in `CustomNodesAndMcpPage.tsx`, `ConnectionsPage.tsx`, and `App.tsx`.
  - **ComfyUI Canvas Ergonomics (`Pack A`):** Created `CanvasQuickAddMenu.tsx` (triggered via Double-click pane, `Space`, `+ Add` button, wire-drop auto-connect, or edge `Insert Node Between...`) and `CanvasContextMenu.tsx` (Pane, Node, Multi-Selection, and Edge context menus); enabled Drag & Drop from Left Sidebar onto Canvas in `App.tsx`; upgraded edges to memoized `renderedEdges` with semantic port-colored strokes & matching arrowheads plus hover/handle polish in `index.css`.
  - **Layout & Workspace Declutter (`Pack B`):** Split cluttered Top Navbar into clean Global Navbar + Tier-2 Workflow Header Bar (inline-editable workflow title + `Versions`/`Triggers`/`Builder`/`Import`/`Export`), isolated Subgraph Edit Mode by hiding parent workflow Save/Run buttons in the navbar, rebuilt Left Sidebar as collapsible with inline `+ New` workflow input, Palette Search, Components pinned at top (with hover `Edit Subgraph` / `Settings` icons), and collapsible category groups; upgraded Toasts to semantic color/icon variants (`success`/`error`/`warning`/`info`) and replaced all remaining native `window.confirm()`/`window.prompt()` dialogs across `App.tsx`, `UsersAndRbacPage.tsx`, `WorkflowHistoryModal.tsx`, and `WorkflowAutomationModal.tsx`.
- **Wiki pages updated:** `architecture/frontend-canvas-and-ux.md`, `log.md`.

## [2026-11-28] feature | ComfyUI-Style Composite Component Nodes & Multi-Dialect Database Operations (`PostgreSQL` / `MySQL` / `SQLite` / `MSSQL`)
- **Problem:** Previously `custom_node` only supported pure JS/Python sandbox transforms with a single input/output and could not compose multiple workflow nodes into a reusable ComfyUI-style Component with named ports, nor execute direct SQL Database operations (`INSERT`/`UPDATE`/`DELETE`/`SELECT`) with encrypted `DEV`/`UAT`/`PROD` DB connections.
- **Change:**
  - **Shared (`@api-ops/shared`):** Extended `Connection` with `kind: 'http' | 'database'` & `DbConnectionEnvConfigSchema` (`postgres`/`mysql`/`sqlite`/`mssql`); added 3 built-in node types (`db_operation`, `component_input`, `component_output` — 17 total); extended `CustomNodeDefinition` with `kind: 'code' | 'composite'`, `inputPorts`, `outputPorts`, `subGraph`; added `isMutatingDbSql`/`isMutatingDbOperation`, component `params.*`/`ports.*` upstream context & validation, and port-aware `deriveFlowOutput()`.
  - **Backend (`@api-ops/backend`):** Added pure-JS drivers (`pg`, `mysql2`, `mssql`) + built-in `node:sqlite` in `services/dbDriverService.ts` (parameterized CRUD & `:param` raw SQL, identifier quoting, WHERE safety guard, connection tester, 4-dialect schema introspection, starter `demo-ops.db`); added idempotent DB columns (`connections.kind`, `connection_envs.db_config_encrypted`, `custom_nodes.kind/input_ports_json/output_ports_json/sub_graph_json`); seeded `conn_demo_sqlite` + 2 starter DB Composite Components (`DB: Add Customer (Safe)`, `DB: Delete Customer by Email`); added `POST /api/connections/:id/test-db` & `/db-schema`; upgraded `executor.ts` with `executeDbOperationNode()`, recursive `executeCompositeComponentNode()` (multi-port input/output routing, depth ≤ 6 & cycle guard, inner step logs, `dry_run`), `testCompositeCustomNode()`, `inspectProdRiskDeep()`, and `assertCustomNodesApprovedRecursive()`; upgraded Export/Import to bundle composite components & DB connection refs secret-safely; added 17th MCP tool `inspect_db_schema` (DEV/UAT only) and composite support in MCP `create_custom_node_draft`/`update_custom_node_draft`/`test_custom_node`.
  - **Frontend (`@api-ops/frontend`):** Added `@codemirror/lang-sql` to `SyntaxEditor.tsx`; upgraded `ConnectionsPage.tsx` for HTTP & Database connections with Test DB & Table Inspector; built `DbOperationInspectorSection.tsx` with 1-click Table/Column discovery; upgraded `WorkflowNodeCard.tsx` with DB operation badges and ComfyUI multi-port named Input/Output handles; built `GroupToComponentModal.tsx` (multi-select "Group into Component") and Canvas Subgraph Drill-Down Breadcrumb Editor (`App.tsx`) with live component Dry-Run/DEV test; upgraded `CustomNodesAndMcpPage.tsx` for authoring, reviewing (with mutating-inner-node warnings), and testing Composite Components.
- **Wiki pages updated:** `llms.txt`, `AGENTS.md`, `index.md`, `architecture/node-catalog.md`, `architecture/database-and-storage.md`, `architecture/api-and-mcp-reference.md`, `concepts/execution-and-nested-loops.md`, `concepts/security-and-guardrails.md`, `architecture/frontend-canvas-and-ux.md`, `decisions/adr-log.md`, `log.md`.

## [2026-11-27] feature | HTTP `multipart/form-data` File Uploads, File Vault (`/api/files`), & MCP Agent Upload Tools
- **Problem:** Workflows could only send JSON HTTP bodies (`mapped`/`json`/`none`) and could not upload files via `multipart/form-data`, and MCP agents had no tool to upload `.xlsx`/`.csv` spreadsheets into `excel_input` nodes or store binary attachments on the server.
- **Change:**
  - **Shared (`@api-ops/shared`):** Added `MultipartFieldSchema`, `UploadedFileMeta`, extended `HttpRequestConfigSchema` (`bodyMode: 'multipart'`, `multipartFields`), and updated `validateWorkflowGraph()` to validate `{{}}` expressions inside multipart fields.
  - **Backend (`@api-ops/backend`):** Added `uploaded_files` table + `data/uploads/` file vault (`fileStorageService.ts`, `routes/files.ts`: `GET/POST /api/files`, `GET /api/files/:id/download`, `DELETE /api/files/:id`, 50 MB limit); upgraded `executeHttpRequestNode()` in `executor.ts` to send real `FormData` binary uploads from 3 sources (`uploaded` server fileId, `base64` / data URI, and remote `url` fetch-and-forward) with auto boundary header, retry-safe `FormData` rebuild, dry-run preview, and structured non-binary audit summaries; added 3 MCP tools (`upload_spreadsheet_to_node` with `contentBase64`/`csvText`/`sheet`/`append`, `upload_file`, `list_uploaded_files` — 16 MCP tools total).
  - **Frontend (`@api-ops/frontend`):** Added `Form / File` (`multipart`) body mode UI in `NodeInspector.tsx` with direct file uploader, dropdown picker of vault files (including MCP-uploaded files), dynamic `{{}}` expressions for `fileId`/`base64`/`url`/`fileName`, and `📎 N file(s)` node summary in `WorkflowNodeCard.tsx`.
- **Wiki pages updated:** `architecture/api-and-mcp-reference.md`, `architecture/database-and-storage.md`, `log.md`.

## [2026-11-27] feature | Global Current Tasks Monitor & Live Attach for MCP / Cron / Webhook Executions
- **Problem:** When an AI agent triggered `run_workflow_dev` via `/mcp` (or when Cron/Webhook/another browser tab triggered an execution), the web UI had no global awareness of in-flight runs because it only subscribed to `/api/executions/:id/stream` after a local Run button click.
- **Change:**
  - **Shared (`@api-ops/shared`):** Added `ActiveExecutionSnapshot` and `ActiveTasksStreamEvent` types in `packages/shared/src/types.ts`.
  - **Backend (`@api-ops/backend`):** Upgraded `RunRegistry` in `apps/backend/src/engine/executor.ts` to maintain live per-execution snapshots (`currentNodeId`, `currentNodeLabel`, `currentRowText`, `currentDataPreview`, `completedItems`/`totalItems`, `successCount`/`failedCount`) and broadcast throttled `active:upsert` / `active:removed` events over a global emitter; added `GET /api/executions/active` and `GET /api/executions/active/stream` (SSE with initial snapshot + heartbeat) in `apps/backend/src/routes/executions.ts`; added 13th MCP tool `list_active_executions` (non-PROD only) and `liveSnapshot` field on `run_workflow_dev` in `apps/backend/src/routes/mcp.ts`.
  - **Frontend (`@api-ops/frontend`):** Created portal-rendered `CurrentTasksMenu.tsx` in the Top Navbar, added global `subscribeActiveTasks` SSE watcher in `App.tsx`, refactored `attachToExecution()` for 1-click **Watch Live** (with full event replay, auto-fetching newly MCP-created workflows, and **Inspect** for recently finished runs), added optional **Auto-watch** for externally triggered runs on the active canvas, added a dismissible Live External Task Banner below the navbar, and surfaced `MCP Agent` / `Cron` / `Webhook` trigger badges on the Live HUD and `ExecutionDrawer`.
- **Wiki pages updated:** `architecture/api-and-mcp-reference.md`, `architecture/frontend-canvas-and-ux.md`, `log.md`.

## [2026-11-27] ux | Full-Width Multiline HTTP Endpoint Input & Drag-Resizable Node Inspector
- **Problem:** HTTP Request endpoint URL shared a cramped `grid-cols-3` row with the HTTP method dropdown (~162px usable width inside fixed `w-96` Inspector), with single-line raw `<input>` and truncated live preview — making long REST endpoints with multiple `{{}}` pills (e.g. Kissflow process URLs) hard to read and edit.
- **Change:**
  - Added `multiline`, `stripNewlines`, and `previewPrefix` support to `apps/frontend/src/components/ExpressionInput.tsx` (auto-growing `<textarea>` in Raw mode, wrapped Pill view, full wrapped Live URL preview combining active Connection Base URL).
  - Updated `apps/frontend/src/components/NodeInspector.tsx` (and `activeEnv` prop from `App.tsx`) to give HTTP Endpoint Path/URL 100% full width under a compact Method + Base URL header, and upgraded the right Inspector sidebar to drag-resizable (`360px–760px`, default `440px`, persisted in `localStorage`).
- **Wiki pages updated:** `architecture/frontend-canvas-and-ux.md`, `log.md`.

## [2026-11-27] fix | RFC 4180 CSV/TSV Import & Paste Parser + Thai Excel Encoding Fallback
- **Problem:** CSV import previously split by `\r?\n` before parsing quotes (corrupting multi-line quoted cells), treated mid-field unquoted `"` (e.g. `TV 55" Smart,15000`) as opening quotes that swallowed commas, used naive `split()` for `.tsv` and `NodeInspector` Paste, only decoded UTF-8, and could shift `.xlsx` columns when blank header cells existed.
- **Fix:**
  - Added shared RFC 4180 parser `packages/shared/src/csvParser.ts` (`parseDelimitedText`, `parseDelimitedRecords`, `detectDelimitedSeparator`, `deduplicateColumnNames`) supporting multi-line quoted cells, escaped `""`, unquoted mid-field `"`, Excel `sep=` directives, `;` delimiter auto-detection, header deduplication, and extra-column auto-expansion.
  - Wired into `apps/backend/src/services/excelService.ts` with BOM + strict UTF-8 + Windows-874 (Thai Excel ANSI) / UTF-16LE/BE decoding, fixed `.xlsx` sparse-header column mapping, and included `\r` in CSV export escaping.
  - Wired into `apps/frontend/src/components/NodeInspector.tsx` (`handlePasteTable` with `preferTab: true`, plus full-text hover `title` on table cells).
- **Wiki pages updated:** `architecture/node-catalog.md`, `log.md`.

## [2026-11-25] feature | Platform Roadmap Batch (#2, #5–#14): 4 New Nodes, Pipe Filters, Validation, Dry-Run, Resume, Versions, Triggers, RBAC & Perf
- **Code changes:**
  - **Shared (`@api-ops/shared`):** Added 4 node types (`switch`, `set_fields`, `wait`, `sticky_note` — 14 total), 15 expression pipe filters + `{{now}}`/`{{$now}}`, `evaluateSwitchNode()`, and `validateWorkflowGraph()` pre-flight validator.
  - **Backend (`@api-ops/backend`):** Added 3 tables (`workflow_versions`, `users`, `sessions`) and idempotent boot migrations (`workflows` automation columns, `executions.triggered_by`/`trigger_type`, `execution_item_logs.steps_json`); upgraded `executor.ts` with `switch`/`set_fields`/`wait`, Mute (`disabled`), DEV/UAT-only Pin (`pinnedOutput`), Dry-Run Preview (`dry_run`), Checkpoint Resume (`resume_incomplete`), Smart Retry (network/429/5xx + `Retry-After`), Multi-Step Audit Timeline (`steps`), and post-run notifications; added `versionService.ts`, `schedulerService.ts` (5-field cron + notifications), `authService.ts` + `routes/auth.ts` (scrypt + sessions + RBAC), and `/api/hooks/:workflowId` incoming webhook trigger.
  - **Frontend (`@api-ops/frontend`):** Built `StickyNoteNode`, `VirtualTable`, `DryRunPreviewModal`, `WorkflowHistoryModal`, `WorkflowAutomationModal`, `LoginScreen`, `UsersAndRbacPage`; added Undo/Redo (`Ctrl+Z`/`Ctrl+Y`), Copy/Paste/Duplicate (`Ctrl+C`/`Ctrl+V`/`Ctrl+D`), Pre-Flight Validation badges, Mute/Pin UI, persistent last-output hydration, multi-step timeline viewer, `Resume Remaining`, and Vite `manualChunks` + `React.lazy` code-splitting (main chunk reduced to ~300 kB / 74 kB gzip).
- **Wiki pages updated:** `index.md`, `architecture/node-catalog.md`, `concepts/expressions-and-chaining.md`, `concepts/execution-and-nested-loops.md`, `architecture/database-and-storage.md`, `architecture/api-and-mcp-reference.md`, `architecture/frontend-canvas-and-ux.md`, `decisions/adr-log.md`, `log.md`.

## [2026-11-25] fix | Dynamic Execution-Flow Node Renumbering (`#1..#N`)
- **Problem:** Deleting a middle node left a gap in `#N` badges (e.g. `#1, #2, #4...`) because numbers were persisted statically on load.
- **Fix:** Updated shared `resolveNodeNumbers(nodes, edges)` in `packages/shared/src/upstreamContext.ts` to compute contiguous topological execution-flow order (`1..N`, walking Loop `item` bodies recursively before `done` branches, visual `(x, y)` tie-breaking) and wired live recomputation in `apps/frontend/src/App.tsx` + `apps/backend/src/engine/executor.ts`. Because Pill expressions store canonical `{{nodeId.path}}`, every Pill badge auto-updates seamlessly without breaking references.
- **Wiki pages updated:** `concepts/expressions-and-chaining.md`, `architecture/frontend-canvas-and-ux.md`, `decisions/adr-log.md`, `log.md`.

## [2026-11-25] feature | Permanent `#N` Node Numbers, Inline Pill Inputs, 2-Pane Picker & 3-Pane Expand Modal
- **Code changes:**
  - Added permanent `nodeNumber` (`#1`, `#2`, `#3`) support (`WorkflowNodeSchema`, `resolveNodeNumbers`, `getNextNodeNumber`), `{{#N.field}}` expression shorthand, and `splitTemplateSegments` in `packages/shared`.
  - Registered `#N` aliases in `apps/backend/src/engine/executor.ts` for both top-level and loop execution.
  - Added `#N` badges and canvas hover-spotlight (`✦ Referenced` cyan ring) on `WorkflowNodeCard.tsx`.
  - Rebuilt `VariablePickerPopover.tsx` into a 2-Pane Smart Picker (Left: `#N` Data Sources, Right: ⭐ Quick Picks + categorized fields + Drag & Drop + live footer preview).
  - Upgraded `ExpressionInput.tsx` to colored inline Pill/Token rendering with `Raw` toggle, click-to-swap Pill, `{{` / `Ctrl+Space` trigger, Drag & Drop target, and canvas hover-highlight.
  - Added `⤢ Expand` full-screen 3-Pane n8n-style Editor Modal (`Input | Configuration | Output`) with Drag & Drop into both Pill inputs and CodeMirror JSON Template in `NodeInspector.tsx`.
- **Wiki pages updated:** `concepts/expressions-and-chaining.md`, `architecture/frontend-canvas-and-ux.md`, `decisions/adr-log.md`, `log.md`.

## [2026-11-25] bootstrap | Initial LLM Wiki Creation
- **Scope:** Full codebase audit across `packages/shared`, `apps/backend`, `apps/frontend`, `Dockerfile`, and `docker-compose.yml`.
- **Pages created:**
  - Root `llms.txt`
  - `docs/wiki/SCHEMA.md`, `docs/wiki/index.md`, `docs/wiki/log.md`
  - `docs/wiki/concepts/expressions-and-chaining.md`
  - `docs/wiki/concepts/execution-and-nested-loops.md`
  - `docs/wiki/concepts/security-and-guardrails.md`
  - `docs/wiki/architecture/system-overview.md`
  - `docs/wiki/architecture/node-catalog.md`
  - `docs/wiki/architecture/database-and-storage.md`
  - `docs/wiki/architecture/api-and-mcp-reference.md`
  - `docs/wiki/architecture/frontend-canvas-and-ux.md`
  - `docs/wiki/decisions/adr-log.md`
- **Synced docs:** Updated `AGENTS.md`, `README.md`, and `docs/ARCHITECTURE.md` to reference the LLM Wiki and include the n8n-style chaining/variable picker upgrade.

## [2026-11-25] feature | n8n-Style Node Chaining (`A → B → C`) & Grouped Variable Picker
- **Code changes:**
  - Added `{{input}}` / `{{$input}}`, `{{$("Node Label")}}` / `{{$node["Node Label"]}}`, and quoted bracket path parsing in `packages/shared/src/expression.ts`.
  - Added shared graph-aware upstream analyzer `packages/shared/src/upstreamContext.ts` (`analyzeUpstreamContext`, `deriveFlowOutput`, `describeExpressionReferences`).
  - Fixed per-node output persistence inside loops, pure non-mutated `loop.item`, If-condition flow pass-through, and safe Row-1 `run_to_node` inside loops in `apps/backend/src/engine/executor.ts`.
  - Built grouped portal `VariablePickerPopover`, `ExpressionInput` with live source badges & preview, cursor-aware `SyntaxEditor`, 3-tab `NodeInspector` (`Configuration` / `Upstream` / `Output`), and Code Editor upstream accessor insertion.
- **Verification:** `npm run build`, `npm run typecheck`, `npm run test` (9 shared + 6 backend E2E passed), Docker Compose build + live browser check at `http://localhost:4000`.
