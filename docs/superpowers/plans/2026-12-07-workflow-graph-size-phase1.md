# Workflow Graph Size, Phase 1 Implementation Plan (Issue #15)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop saves from slowing down and the versions list and workflow list from growing with sheet size. Excel rows stay inside the workflow graph for now; moving them out is phase 2.

**Architecture:** This is a backend-first change.
- `versionService.ts` finds the next version number with one `max()` query instead of loading every version.
- It stores node and edge counts with each version, skips versions for layout-only changes, and prunes old versions.
- `GET /api/workflows/:id/versions` returns metadata only.
- `GET /api/workflows` and `PUT /api/workflows/:id` accept `?graph=none` and then return list items without the graph. The default response stays the same, for MCP, tests and external callers.
- The frontend keeps list items (no graph) in state and fetches the full workflow only when it opens one.

**Tech Stack:** Node.js 24, Fastify 5, Drizzle + `node:sqlite` (JSON1 built in), React 19, Vitest. No new dependencies.

**Spec:** Issue #15, sections "ผลวัดปัจจุบัน", "ต้นเหตุ" items 2–4 and "แนวทาง" phase 1.

## Background (measured, 30k rows × 30 cols, 33.6 MB graph)

- Saves 1 → 15: 1.4 s → 2.8 s, because `createWorkflowVersion()` (`apps/backend/src/services/versionService.ts` ~33) `select().all()`s every version, `graph_json` included, only to compute the next number. `draftReviewService.ts` ~563 does the same through `listWorkflowVersions()`.
- `GET /api/workflows/:id/versions` returns every full graph: 80 MB at 3 versions, 456 MB at 15. The only UI reader is `WorkflowHistoryModal.tsx:180`, and it reads only node/edge counts.
- Every save whose graph string changes adds a version, even a node drag. Nothing is ever deleted.
- `GET /api/workflows` (`routes/workflows.ts` ~151) returns every workflow's full graph. The frontend calls it on load, on live-sync refresh and on task attach (`App.tsx` ~1154, ~1289, ~1953, ~2695). `PUT` echoes the full graph back too.

Not in this phase: the 35 MB body limit, and `graphOverride` on Run. Both need rows out of the graph (phase 2).

## Global Constraints

- New env var `WORKFLOW_VERSION_KEEP`:
  - default `50`
  - `0` means keep all
  - any other value is floored and clamped to `[5, 10000]`
  - a non-numeric value means `50`
  - read at call time, so tests can override it
- Query option name `graph=none` on `GET /api/workflows` and `PUT /api/workflows/:id`. Any other value, or none, keeps today's full response. An invalid value returns `400`, following the `GET /api/executions/:id?items=` precedent.
- New shared types (`packages/shared/src/types.ts`):
  - `WorkflowVersionSummary = Omit<WorkflowVersion, 'graph'> & { nodeCount: number; edgeCount: number }`
  - `WorkflowListItem = Omit<Workflow, 'graph'> & { nodeCount: number; edgeCount: number }`
- DB changes follow AGENTS.md: idempotent `ensureColumn` plus a boot backfill in `apps/backend/src/db/index.ts`, and columns declared in `apps/backend/src/db/schema.ts`.
- MCP tool contracts (`list_workflows`, `get_workflow`, draft tools) must not change.
- Work on branch `perf/workflow-graph-size-phase1`. Commit after each task. Finish with `npm run build && npm run typecheck && npm run test` all passing, and update the wiki per AGENTS.md rule 5.

## Review Focus

1. **Pre-upgrade databases:** version rows with `node_count` NULL must show correct counts after the boot backfill, and a second boot must not touch them. Test in Task 2.
2. **Rollback to a version that retention already deleted:** expected `404`, as today for an unknown id. The History modal only lists surviving versions. Test in Task 3.
3. **Layout-only save:** must still bump `revision`, so live sync and optimistic concurrency keep working, while creating no version. Test in Task 3.
4. **A stale fetch on fast workflow switching:** opening A then B quickly must never paint A's graph over B. Covered by a request-sequence guard in Task 4 and the manual check in Task 5.
5. **Callers that rely on `graph` in list and PUT responses** (MCP, `backend.test.ts`, `liveSync.test.ts`, external scripts): they must keep getting it when they don't pass `graph=none`. Test in Task 4.

---

### Task 1: Next version number without loading versions

**Files:**
- Modify: `apps/backend/src/services/versionService.ts` (`createWorkflowVersion`)
- Modify: `apps/backend/src/services/draftReviewService.ts` (~563)
- Test: `apps/backend/src/workflowVersions.test.ts` (new; use the `buildApp({ dataDir: tempDir, serveStatic: false })` and `app.inject` setup from `issue6Regressions.test.ts`)

**Interfaces:**
- Produces:
  - `export async function getLatestWorkflowVersionNumber(ctx: DbContext, workflowId: string): Promise<number>` returns `0` when there are none. It is one `SELECT max(version_number)` using `idx_workflow_versions_wf`.
  - `createWorkflowVersion` keeps its signature. It builds its return value from `params`, `id` and `nextVersion` instead of re-selecting the row and `JSON.parse`-ing its graph.

- [ ] **Step 1: Write failing tests**
  - `version numbers keep increasing`: create a workflow (v1), `PUT` a name change three times, then `GET /versions`. Expect `versionNumber`s `[4, 3, 2, 1]` in the response order.
  - `getLatestWorkflowVersionNumber`: returns `4` for that workflow and `0` for an unknown id. Call it with `backend.dbCtx` (`buildApp()` returns `{ app, dbCtx, scheduler }`).
  - `draft base version`: create an MCP/AI draft on that workflow the way `liveSync.test.ts` does. Expect `baseVersionNumber === 4`.

- [ ] **Step 2: Run and see failures**

Run: `npm run test --workspace=@api-ops/backend -- workflowVersions`
Expected: FAIL, `getLatestWorkflowVersionNumber` is not exported.

- [ ] **Step 3: Implement `getLatestWorkflowVersionNumber`, use it in `createWorkflowVersion` and `draftReviewService.ts` ~563, and drop the post-insert re-select.**

- [ ] **Step 4: Run and see them pass**

Run: `npm run test --workspace=@api-ops/backend`
Expected: PASS, including the existing versioning flows in `backend.test.ts` (~1274) and `liveSync.test.ts` (~160).

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/versionService.ts apps/backend/src/services/draftReviewService.ts apps/backend/src/workflowVersions.test.ts
git commit -m "perf(versions): compute next version number with max() instead of loading all graphs"
```

---

### Task 2: Metadata-only versions list (stored counts + boot backfill)

**Files:**
- Modify: `packages/shared/src/types.ts` (add `WorkflowVersionSummary` next to `WorkflowVersion` ~865)
- Modify: `apps/backend/src/db/schema.ts` (`workflowVersions`: `nodeCount: integer('node_count')`, `edgeCount: integer('edge_count')`, both nullable)
- Modify: `apps/backend/src/db/index.ts` (add `ensureColumn(sqlite, 'workflow_versions', 'node_count', 'INTEGER')` and the same for `edge_count` next to the existing `ensureColumn` calls ~402–415, then the backfill)
- Modify: `apps/backend/src/services/versionService.ts` (`createWorkflowVersion` writes the counts; `listWorkflowVersions` returns summaries)
- Modify: `apps/backend/src/routes/workflows.ts` (`GET /versions` ~368, rollback response `version` ~404)
- Modify: `apps/frontend/src/api/client.ts` (`listWorkflowVersions` ~1052 returns `WorkflowVersionSummary[]`; the rollback response type)
- Modify: `apps/frontend/src/components/WorkflowHistoryModal.tsx:180` (use `nodeCount`/`edgeCount`)
- Test: `apps/backend/src/workflowVersions.test.ts`

**Interfaces:**
- Consumes: Task 1's `createWorkflowVersion`.
- Produces:
  - `listWorkflowVersions(ctx, workflowId): Promise<WorkflowVersionSummary[]>` selects explicit columns and never `graph_json`. Newest first, as today.
  - `rollbackWorkflowToVersion(...)` returns `{ version: WorkflowVersionSummary; restoredGraph: WorkflowGraph }`.
  - Backfill SQL, run on every boot and idempotent: `UPDATE workflow_versions SET node_count = json_array_length(graph_json, '$.nodes'), edge_count = json_array_length(graph_json, '$.edges') WHERE node_count IS NULL OR edge_count IS NULL`.

- [ ] **Step 1: Write failing tests**
  - `versions list has no graph`: a workflow whose `excel_input` has 2,000 rows × 30 cols, plus two name-change saves. Then `GET /versions`: every item has no `graph` key, `nodeCount`/`edgeCount` equal the graph's real counts, and the response body is `< 10_000` bytes.
  - `rollback returns a summary`: `POST /versions/:v1/rollback` has `json().version.graph === undefined` and `json().version.nodeCount` set. The workflow `item.graph` is still returned, unchanged.
  - `boot backfill fills counts once`:
    - Create a workflow and version, then `UPDATE workflow_versions SET node_count = NULL, edge_count = NULL` through `backend.dbCtx.sqlite`.
    - Close the app with `await backend.app.close()` (also `backend.dbCtx.sqlite.close()` if the close hook does not), then call `buildApp({ dataDir })` again on the same dir.
    - Expect correct counts from `GET /versions`.
    - A third boot leaves the counts the same.

- [ ] **Step 2: Run and see failures**

Run: `npm run test --workspace=@api-ops/backend -- workflowVersions`
Expected: FAIL, the items still contain `graph`.

- [ ] **Step 3: Implement the schema, migration, service, route and frontend changes listed in Files.**

- [ ] **Step 4: Run and see them pass**

Run: `npm run build --workspace=@api-ops/shared && npm run test --workspace=@api-ops/backend && npm run typecheck`
Expected: PASS, 0 type errors.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts apps/backend/src/db apps/backend/src/services/versionService.ts apps/backend/src/routes/workflows.ts apps/frontend/src/api/client.ts apps/frontend/src/components/WorkflowHistoryModal.tsx apps/backend/src/workflowVersions.test.ts
git commit -m "perf(versions): metadata-only versions list with stored node/edge counts"
```

---

### Task 3: Skip layout-only versions + retention

**Files:**
- Modify: `apps/backend/src/services/versionService.ts`
- Modify: `apps/backend/src/routes/workflows.ts` (`PUT /api/workflows/:id` ~236–300, where `graphOrNameChanged` decides `createWorkflowVersion`)
- Modify: `docker-compose.yml` (commented `WORKFLOW_VERSION_KEEP` example under the app `environment`)
- Test: `apps/backend/src/workflowVersions.test.ts`

**Interfaces:**
- Produces:
  - `export function isLayoutOnlyChange(prev: WorkflowGraph, next: WorkflowGraph): boolean` is true when the two graphs are equal after removing `position` from every node; anything else counts as a change, including node order, sticky notes, labels, config and edges. Compare with `JSON.stringify` of the position-stripped graphs.
  - `export function getWorkflowVersionKeep(): number` follows the Global Constraints.
  - `createWorkflowVersion` prunes after insert: `DELETE FROM workflow_versions WHERE workflow_id = ? AND version_number <= (newNumber - keep)` when `keep > 0`.
  - In `PUT`, a version is created when `nameChanged || (graphChanged && !isLayoutOnlyChange(JSON.parse(existing.graphJson), nextGraph))`. The `revision` bump logic does not change.

- [ ] **Step 1: Write failing tests** (reset `process.env.WORKFLOW_VERSION_KEEP` in `afterEach`)
  - `isLayoutOnlyChange`:
    - moving a node → `true`
    - changing `data.config` → `false`
    - adding an edge → `false`
    - renaming a label → `false`
    - an identical graph → `true`
  - `layout-only save makes no version but bumps revision`: `PUT` with only positions changed, twice. The version count is unchanged and `revision` goes up by 2.
  - `config change makes a version`: `PUT` with a changed `delayMs` adds exactly one version.
  - `retention keeps the newest N`: `WORKFLOW_VERSION_KEEP='5'`, then 8 config-changing saves. `GET /versions` returns 5 items numbered 9..5 (v1 comes from create).
  - `keep=0 keeps all` and `keep='2' clamps to 5`.
  - `rollback to a pruned version is 404`: after the retention test, `POST /versions/<deleted v1 id>/rollback` gives `404`.

- [ ] **Step 2: Run and see failures**

Run: `npm run test --workspace=@api-ops/backend -- workflowVersions`
Expected: FAIL, `isLayoutOnlyChange` is not exported.

- [ ] **Step 3: Implement the functions, the `PUT` decision and the compose example.**

- [ ] **Step 4: Run and see them pass**

Run: `npm run test --workspace=@api-ops/backend`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/versionService.ts apps/backend/src/routes/workflows.ts docker-compose.yml apps/backend/src/workflowVersions.test.ts
git commit -m "perf(versions): skip layout-only versions, prune with WORKFLOW_VERSION_KEEP"
```

---

### Task 4: Workflow list and save responses without the graph

**Files:**
- Modify: `packages/shared/src/types.ts` (`WorkflowListItem`, plus `export function toWorkflowListItem(wf: Workflow): WorkflowListItem`)
- Modify: `apps/backend/src/routes/workflows.ts` (`GET /api/workflows` ~151, `PUT /api/workflows/:id` response ~305)
- Modify: `apps/frontend/src/api/client.ts` (`listWorkflows` ~318 → `?graph=none`, returns `WorkflowListItem[]`; new `saveWorkflow`)
- Modify: `apps/frontend/src/App.tsx` (the `workflows` state type, `openWorkflowById`, every caller the compiler flags)
- Modify: `apps/frontend/src/pages/CustomNodesAndMcpPage.tsx:673` (`wf.nodeCount`)
- Test: `apps/backend/src/workflowList.test.ts` (new)

**Interfaces:**
- Consumes: nothing from Tasks 1–3, apart from sharing `types.ts`.
- Produces:
  - Backend: when `graph=none`, `GET /api/workflows` selects explicit columns, never `graph_json`. It returns `nodeCount: json_array_length(graph_json,'$.nodes')` and `edgeCount: json_array_length(graph_json,'$.edges')`, computed in SQL. `PUT ...?graph=none` returns `{ item: toWorkflowListItem(updatedWorkflow) }`.
  - Client:
    - `listWorkflows(projectId?: string): Promise<WorkflowListItem[]>` always sends `graph=none`
    - `saveWorkflow(id: string, input: <same input type as updateWorkflow>): Promise<WorkflowListItem>` sends `PUT ...?graph=none`
    - `updateWorkflow` keeps returning the full `Workflow` for callers that need it
  - App:
    - The `workflows` state and `workflowsRef` become `WorkflowListItem[]`.
    - New `openWorkflowById(id: string, opts?: { skipHydration?: boolean }): Promise<void>` calls `api.getWorkflow(id)`. It applies the result through the existing `loadWorkflowIntoCanvas(wf, opts)` only if it is still the newest open request (a `useRef` counter), and shows the existing error toast on failure.
    - Callers that today pass a list item to `loadWorkflowIntoCanvas` call `openWorkflowById(item.id)`. Callers that already hold a full `Workflow` (create, duplicate, rollback, `getWorkflow` results) keep calling `loadWorkflowIntoCanvas`.
    - Every place that puts a full `Workflow` into `workflows` state wraps it with `toWorkflowListItem`.
    - `handleSaveWorkflow` uses `api.saveWorkflow`. Its return type becomes `WorkflowListItem | null`; fix callers if any read `.graph`.
  - Let `npm run typecheck` drive the list of call sites. Do not cast list items to `Workflow` to silence errors.

- [ ] **Step 1: Write failing backend tests** in `workflowList.test.ts`
  - `list without graph`: with a workflow whose `excel_input` has 2,000 rows × 30 cols, `GET /api/workflows?graph=none` returns items with no `graph` key, correct `nodeCount`/`edgeCount`, and a body `< 20_000` bytes.
  - `list default unchanged`: `GET /api/workflows` items still include `graph` (deep-equal to the saved graph).
  - `PUT graph=none`: the `item` has no `graph`, `revision` is incremented, and a following `GET /api/workflows/:id` returns the new graph.
  - `bad view value`: `GET /api/workflows?graph=bogus` returns `400`.
  - MCP `list_workflows` output is unchanged: compare its keys with the current shape using the MCP call style in `mcpContextOptimization.test.ts`.

- [ ] **Step 2: Run and see failures**

Run: `npm run test --workspace=@api-ops/backend -- workflowList`
Expected: FAIL, the items contain `graph`.

- [ ] **Step 3: Implement the backend and shared parts, and run the tests to PASS.**

- [ ] **Step 4: Implement the frontend parts, and run `npm run build && npm run typecheck`**
Expected: 0 errors.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts apps/backend/src/routes/workflows.ts apps/backend/src/workflowList.test.ts apps/frontend/src
git commit -m "perf(workflows): list/save responses without graph; open workflows by id"
```

---

### Task 5: Docs, full verification, browser check, benchmark

**Files:**
- Modify: `docs/wiki/architecture/database-and-storage.md` (`workflow_versions.node_count`/`edge_count`, retention, layout-only rule)
- Modify: `docs/wiki/architecture/api-and-mcp-reference.md` (`?graph=none` on `GET /api/workflows` and `PUT /api/workflows/:id`; versions list returns summaries)
- Modify: `docs/wiki/decisions/adr-log.md` (new ADR "Workflow version retention + layout-only skip")
- Modify: `docs/wiki/log.md` (new top entry `## [YYYY-MM-DD] perf | Workflow Graph Size Phase 1 (#15)`, in the existing Problem / Change / Verification style, with before/after numbers)
- Bench (already in repo): `docs/superpowers/plans/assets/2026-12-07-workflow-graph-size-bench/phase1bench.mjs`

- [ ] **Step 1: Full verification**

Run: `npm run build && npm run typecheck && npm run test`
Expected: 0 errors, all pass.

- [ ] **Step 2: Browser check** (`npm run dev:all`, app at the Vite URL)
  - Open several workflows and switch between them quickly; the canvas always shows the last one clicked.
  - Edit, Save, then Run the demo workflow; the run completes.
  - Open History: counts show, diff and rollback work.
  - Duplicate and delete a workflow; the next workflow opens.
  - In the Network panel, `/api/workflows` responses carry no `graph`.

- [ ] **Step 3: Docker smoke test**

Run: `docker compose up -d --build`, then `curl http://localhost:4000/api/health`
Expected: `{"ok":true,...}`. If Docker is not running, record that in the log entry.

- [ ] **Step 4: Benchmark** (from the repo root, bash; `T` is a temp dir outside the repo)

```bash
B="$PWD/docs/superpowers/plans/assets/2026-12-07-workflow-graph-size-bench"; T="$(mktemp -d)"
(cd apps/backend && DATA_DIR="$T" PORT=4300 HOST=127.0.0.1 node dist/server.js &) ; sleep 3
BASE=http://127.0.0.1:4300 ROWS=30000 SAVES=16 node "$B/phase1bench.mjs"
```

Expected:
- `lastSaveMs` within 1.3× `firstSaveMs` (before: 2× by save 15)
- `versionCount` = 9 (v1 + 8 config saves; 8 layout saves skipped)
- `versionsListKB` < 10 (before: 456 MB at 15 versions)
- `listNoGraphKB` < 20, while `listFullMB` ≈ 34 (default response unchanged)

Stop the server on port 4300 and delete `$T`.

- [ ] **Step 5: Commit**

```bash
git add docs/wiki docs/superpowers/plans
git commit -m "docs(wiki): workflow graph size phase 1 (#15)"
```
