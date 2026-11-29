---
title: LLM Wiki Activity Log
type: meta
updated: 2026-11-29
---

# Wiki Activity Log

Append-only chronological log of wiki creation, code-to-wiki ingests, architectural decisions, and lint passes.

---

## [2026-11-29] feature | Upgraded Sticky Note & ComfyUI-Style Section Group Frame (`StickyNoteNode.tsx`)
- **Problem:** `sticky_note` only supported a basic non-resizable plain `<textarea>` with 5 flat colors and manual pixel inputs in the Inspector.
- **Change:**
  - **Shared (`packages/shared/src/types.ts`):** Backward-compatibly extended `StickyNoteConfigSchema` with `variant` (`'note' | 'section'`), `badge` (`'note' | 'warning' | 'done' | 'wip' | 'spec' | 'ref' | 'none'`), `fontSize` (`'sm' | 'md' | 'lg'`), `collapsed`, `pinned`, expanded 7-color palette (`+cyan`, `+slate`), and larger bounds (`180–2400 × 90–1800`).
  - **Frontend (`StickyNoteNode.tsx`, `App.tsx`, `NodeInspector.tsx`, `CanvasContextMenu.tsx`, `WorkflowNodeCard.tsx`, `graphLayout.ts`):**
    - Added `<NodeResizer>` drag-to-resize directly on canvas with live dimension persistence.
    - Added **Section / Group Frame** mode (`zIndex: -10`, `pointer-events-none` translucent backdrop with `pointer-events-auto` header banner so enclosed nodes/wires remain clickable), **group drag** (dragging header moves all enclosed nodes together; hold `Alt` to move frame only), 1-click **Fit Frame to Enclosed Nodes**, right-click **Add Section Frame Here** & **Wrap in Section Frame**, and **Section-aware Auto-Layout** (`graphLayout.ts` automatically repositions & resizes Section Frames to hug their enclosed nodes after `Shift+L`).
    - Added zero-dependency XSS-safe **Markdown Preview/Edit** with formatting toolbar, **Interactive Checklists (`- [ ]`/`- [x]`)** with live progress badge (`checked/total`), clickable `https://` links, and clickable **`#N` Node Jump Chips** that pan/zoom and spotlight the referenced node.
    - Added Collapse/Expand pill mode, per-note **Pin / Lock** (blocks drag, edit & accidental deletion), Status Badges, Font Size (`S/M/L`), Copy Markdown, Duplicate, and 4 1-click Quick Templates (`Migration Checklist`, `PROD Warning`, `Section Group Frame`, `API Spec & Docs`).
- **Wiki pages updated:** `architecture/node-catalog.md`, `architecture/frontend-canvas-and-ux.md`, `log.md`.

## [2026-11-29] fix | Smart Auto-Layout (`graphLayout.ts`): Inline Loop `Done`, Center Alignment, Port Anti-Crossing & Sticky Note Preservation
- **Problem:** Pressing Auto-Layout (`Shift+L`) on workflows with tall multi-input fan-in + a terminal Loop `done` node (e.g., 7 CSVs → Multi-CSV Mapper → Loop → Export) flung the `done` node far backward to the bottom-left (`Math.min(srcX + 180, 420)` below the entire tier-0 height), aligned downstream nodes to the top edge of tall cards instead of their vertical center, enforced oversized vertical gaps on compact cards, and banished `sticky_note` nodes to the bottom-left corner as disconnected orphans.
- **Fix:** Updated `apps/frontend/src/utils/graphLayout.ts`:
  - Keep compact terminal Loop `done` branches (≤ 4 nodes, ≤ 2 hops deep, no chained Loop) inline to the right directly below the Loop Boundary box (`computeLoopBoundaryRect` matching `LoopBoundaryLayer.tsx`), while reserving new left-aligned Waterfall Tiers (`baseX = 60`) for true multi-stage `done` chains.
  - Switched vertical layout to center-to-center alignment (`parentCenterY - selfH / 2`) with adaptive column widths (`colMaxW`), compact `NODE_GAP_Y = 44`, Switch/Component fan-out handle biases, and multi-port fan-in root sorting (`getTargetPortIndex`) to prevent crossing wires.
  - Separated `sticky_note` from disconnected orphan nodes: preserve anchor-relative position when collision-free, or float neatly into a top documentation band above the anchor when overlapping a flow node or Loop box.
- **Wiki pages updated:** `architecture/frontend-canvas-and-ux.md`, `log.md`.

## [2026-11-29] feature | Default Starter Custom Node (`Local Folder File Matcher`) & `Open Folder` Reveal Button
- **Problem:** Users migrating bulk local files often need to scan a folder, match filenames against CSV rows, and route matched files to different target fields/endpoints — and wanted a reusable default custom node shipped in the repository so pulling on another machine makes it immediately available, plus a 1-click **Open Folder** button on Export Excel/CSV outputs.
- **Change:**
  - **Default Starter Custom Node (`apps/backend/src/db/seed.ts`, `apps/backend/src/db/index.ts`):** Added cross-platform Node.js `Local Folder File Matcher` (`cnode_local_file_matcher`, `reviewStatus: 'approved'`, seeded once via `app_settings.starter_local_file_nodes_seeded`) with 10 dynamic form params (`folderPath`, `operationMode`: `match_upstream` | `list_folder_only`, `matchColumn`, `subFolderColumn`, `matchMode`: `exact` | `starts_with` | `contains` | `regex`, `extensions`, `recursive`, `onlyMatched`, `defaultRoute`, `routingRulesJson`) that scans disk metadata without reading binary contents, skips protected app files, and emits `matchedRelativePath` / `matchedFullPath` / `targetRoute` ready to feed into `HTTP Request (Form / File → Local Path)`.
  - **Export Card Download & Open Folder (`apps/backend/src/routes/executions.ts`, `WorkflowNodeCard.tsx`, `NodeInspector.tsx`, `ExecutionDrawer.tsx`, `AuditLogsPage.tsx`):** Added loopback-only `POST /api/executions/:id/export/reveal` (execution allowlist + `shell: false`) plus 1-click **Download** and **Open Folder** (with automatic clipboard path copy + toast feedback) directly on `export_excel` node cards, Inspector, Execution Drawer, and Audit Logs.
- **Wiki pages updated:** `log.md`.

## [2026-11-29] feature | Sandboxed Local Path File Upload (`http_request` multipart `fileSource: 'local_path'`) & Dry-Run Disk Audit
- **Problem:** Bulk attachment migrations (e.g., 7,212 binary attachments in `LGC_ADVICE_FILE.csv` for Kissflow `POST .../attachment`) cannot practically re-upload gigabytes of files into the File Vault or Base64-encode them through Code nodes, and local Windows/NAS/mounted-volume workflows need direct read-only disk reading without relaxing filesystem security.
- **Change:**
  - **Shared (`@api-ops/shared`):** Added `'local_path'` to `MultipartFieldSchema.fileSource`, added `localPath` field, added `LocalFileRootsConfig` / `LocalAllowedRootEntry` types in `packages/shared/src/types.ts`, and extended `validateWorkflowGraph()` in `packages/shared/src/graphValidator.ts` to validate `{{...}}` inside `localPath`.
  - **Backend (`@api-ops/backend`):** Added sandboxed read-only local path allowlist & resolver (`getLocalFileRootsConfig`, `setConfiguredLocalRoots`, `inspectLocalFilePath`, `readSafeLocalFile`) in `apps/backend/src/services/fileStorageService.ts` supporting both `app_settings` (`local_file_allowed_roots`) and `LOCAL_FILES_ALLOWED_DIRS`/`MOUNTED_FILES_DIR` env vars, quoted Windows paths, relative + absolute resolution, `realpathSync` symlink escape checks, bare-drive rejection, sensitive app-file denylist (`.secret.key`, `.env`, `api-ops-flow.db*`), and Kissflow MIME types (`.bmp`, `.tif`, `.eml`); added `GET/PUT /api/files/local-roots` and `POST /api/files/local-check` in `apps/backend/src/routes/files.ts` (never exposed to MCP); wired `local_path` into `executeHttpRequestNode()` in `apps/backend/src/engine/executor.ts` with zero-RAM Dry-Run disk existence auditing; added commented volume/env example in `docker-compose.yml`.
  - **Frontend (`@api-ops/frontend`):** Added `Local Path` source tab, dynamic `ExpressionInput` path + inline `Test Path` checker, and inline **Allowed Local Folders (Read-Only Sandbox)** manager inside `apps/frontend/src/components/NodeInspector.tsx` + API methods in `apps/frontend/src/api/client.ts`.
- **Wiki pages updated:** `architecture/api-and-mcp-reference.md`, `log.md`.

## [2026-11-29] feature | Direct Mapping-to-File Export (`export_excel`: Multi-Sheet `.xlsx`, Multi-CSV `.zip`, Flat `.csv`) & Field Mapper SVG Scroll Fix
- **Problem:**
  1. `FieldMapperModal.tsx` computed SVG Bezier connector line positions from viewport-relative `getBoundingClientRect()` inside a scrolling container while `<svg>` sat in content-space at `z-0`, causing lines to drift upward on scroll and clip behind Port cards.
  2. `export_excel` only exported `ExecutionItemLog[]` from HTTP/DB loop runs, so pure mapping workflows (`field_mapper` / `code` → `export_excel` without calling any API) produced 0 rows and had no structured handling for 1:N nested arrays (`object[]` / `primitive[]`).
- **Change:**
  - **Field Mapper SVG Fix (`FieldMapperModal.tsx`):** Separated outer `overflow-y-auto` scroll container from inner `relative` grid + `<svg>` (`z-20 pointer-events-none`), included `clientLeft/Top` + `scrollLeft/Top` offsets, added `ResizeObserver` recomputation, clamped Bezier handle spans, and raised selected lines on top with soft dimming on unselected lines.
  - **Direct 1:N Data Export (`packages/shared/src/exportTables.ts`, `types.ts`, `excelService.ts`, `executor.ts`, `routes/executions.ts`, `routes/mcp.ts`, `NodeInspector.tsx`, `WorkflowNodeCard.tsx`, `ExecutionDrawer.tsx`, `AuditLogsPage.tsx`):**
    - Added `dataSource` (`auto` | `upstream_items` | `execution_logs`), `format` (`xlsx` | `csv` | `csv_zip`), `arrayMode` (`multi_sheet` | `delimiter` | `json` | `explode`), `parentKeyField`, `arrayDelimiter`, `flattenNestedObjects`, `includeArrayCounts`, `explodeField`, and `preserveLeadingZeros`.
    - Built shared `buildExportTablesFromItems()` (master + linked child sheets, `_parent_*` collision protection, nested object flattening, LEFT-JOIN single-field explode with Cartesian guard) and zero-dependency PKZIP builder (`createZipBuffer()` using Node 24 `zlib.crc32` + `deflateRawSync` + UTF-8 filename bit) + `generateDataExport()` with Excel frozen headers, AutoFilter, `numFmt='@'` for leading-zero/long numeric IDs, and 32,767-char cell guard.
    - Extended `GET /api/executions/:id/export?file=` (strictly allowlisted to that execution's own exported files, serving `.xlsx`, `.csv`, and `.zip`) so one workflow can run multiple `export_excel` nodes in parallel and surface instant Download links in `NodeInspector`, `ExecutionDrawer`, and `AuditLogsPage`.
- **Wiki pages updated:** `architecture/node-catalog.md`, `log.md`.

## [2026-11-29] feature | Workflow Projects System & Multi-CSV Visual Mapping + Preview (Issue #2 Phase 1)
- **Problem:** All workflows lived in a flat unorganized list without Project grouping or Project-scoped Audit Log filtering, and `field_mapper` only supported a single flat input table without joining multiple CSVs by `Reference ID` into nested JSON arrays (`recipients[]`, `attachments[]`) with key/orphan diagnostics and Reference ID preview.
- **Change:**
  - **Projects System:** Added `projects` table + nullable `workflows.project_id` (`ON DELETE SET NULL` + idempotent boot migration), `apps/backend/src/routes/projects.ts` (`/api/projects` CRUD with safe unassign on delete), `?projectId=` filtering on `/api/workflows` and `/api/executions`, `projectName` on workflow export + `projectId` on import/duplicate, MCP tools `list_projects` & `create_project` + `projectId` support on `list_workflows`/`get_workflow`/`create_or_update_workflow_draft`, `ProjectManagerModal.tsx`, Sidebar Project Switcher, inline workflow Move-to-Project + canvas header Project pill, Import Project picker, and Audit Logs Project filter/badges.
  - **Multi-CSV Visual Mapping & Preview (Phase 1):** Extended `FieldMapperConfigSchema` & `TargetFieldSchema` (`inputPorts`, `primaryPortId`, `primaryKeyColumn`, `failOnOrphanChildRows`, `arrayMappings` with child row `filters[]`, `itemMode: 'object' | 'primitive'`, `emptyBehavior: 'empty_array' | 'omit'`, and `castType: 'json'`); upgraded `schemaExtractor.ts` (`extractFieldsFromSample` array item extraction + `extractFieldsFromJsonSample` for Paste Sample JSON); added `applyMultiTableFieldMappings()`, `normalizeJoinKey()` (strict text keys preserving leading zeros like `00127`), `autoMatchArrayItemColumns()`, and `MultiTableDiagnostics` in `fieldMapperEngine.ts`; updated `upstreamContext.ts` (`inferStaticNodeOutput` array item samples) and `graphValidator.ts`; wired multi-port `field_mapper` execution + strict empty/duplicate key failure + optional `failOnOrphanChildRows` in `executor.ts`, `array_mappings_json` in `presets.ts`, `/api/v1/migration/requests` on `mock-lowcode-server.ts`, and MCP `preview_field_mapper` + `dry_run` schema enum on `run_workflow_dev` + Multi-CSV contract hints on `create_or_update_workflow_draft` (20 MCP tools total); upgraded `WorkflowNodeCard.tsx` (named target ports + `+ CSV` drop-to-add handle with `useUpdateNodeInternals`), `App.tsx` (auto-port creation & migration on drop), `NodeInspector.tsx` (port & primary key manager), and `FieldMapperModal.tsx` (multi-table source panel, Paste Sample JSON via `SyntaxEditor`, expandable `array[]` item drag-and-drop & filters, and zero-HTTP Reference ID Live Preview + Key/Orphan Diagnostics).
  - **Verification:** Added shared unit tests (16/16 passing) and backend E2E tests (14/14 passing) covering Project CRUD/safe-delete/Audit-filter/MCP and 5-CSV workflow execution with real JSON arrays, `00127`, zero-HTTP preview, and strict key/orphan failures.
- **Wiki pages updated:** `architecture/database-and-storage.md`, `architecture/api-and-mcp-reference.md`, `architecture/node-catalog.md`, `architecture/frontend-canvas-and-ux.md`, `decisions/adr-log.md`, `log.md`.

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
