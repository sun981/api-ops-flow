# Realtime MCP Workflow Sync & Watch AI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open browser tabs see MCP/other-tab workflow, draft, and comment changes within ~1 s. Saves cannot silently overwrite remote changes. A Watch AI mode overlays the latest pending AI draft on the main canvas.

**Architecture:** An in-process event bus in the backend emits thin, secret-free events after each successful write. `GET /api/events/stream` forwards them over SSE. The frontend refetches through existing redacting REST endpoints. A new `workflows.revision` integer is the optimistic-concurrency token for `PUT /api/workflows/:id` (409 on mismatch). Pure decision and overlay logic lives in `packages/shared` and is unit-tested. React hooks wire it into `App.tsx`.

**Tech Stack:** Fastify 5, Drizzle + `node:sqlite`, Zod, Vitest, React 19, `@xyflow/react`, native `EventSource`.

**Spec:** `docs/superpowers/specs/2026-12-01-realtime-mcp-workflow-sync-design.md`

## Global Constraints

- Events carry IDs, revision numbers, statuses, and actor types only. They never carry graph, node config, header values, summaries, or comment bodies.
- Emit only after the DB write succeeds. An emit failure never fails the originating request.
- `PUT /api/workflows/:id` without `expectedRevision` keeps today's behavior (backward compatible).
- 409 body is exactly `{ error: 'workflow_conflict', current: { revision, updatedAt, reviewStatus } }`, with no graph.
- `revision` bumps only when `name`, `description`, `graphJson`, `defaultEnv`, or `isLocked` actually change (PUT), on draft approval, on version rollback, and on MCP `upload_spreadsheet_to_node`. New workflows start at 1.
- The SSE stream sends `hello` on connect, a heartbeat comment every 25 s, and has no replay buffer.
- No change to PROD guardrails, review statuses, approval fingerprints, or MCP auth (AGENTS.md "DO NOT RELAX").
- After editing `packages/shared/src/`, rebuild shared before running backend tests: `npm run build --workspace=@api-ops/shared`.
- **This machine:** System PATH contains a stray `"` that breaks `npm run` under cmd. Run npm from PowerShell after `$env:PATH = $env:PATH.Replace([string][char]34, '')`.
- Final verification (AGENTS.md): `npm run build && npm run typecheck && npm run test`. Then rebuild in Docker and smoke-test `/api/health`, `/mcp`, `/api/events/stream`, and `http://localhost:4000`.

## Review Focus

1. **Execution running when a remote update arrives.** `loadWorkflowIntoCanvas` detaches the live execution view, so auto-reload must not happen while `isRunning`. Show the banner instead. Pinned by `decideRemoteAction` test "busy canvas flags instead of reloading" (Task 1). Wired in Task 6.
2. **Own save's echo arrives before the PUT response.** This must not reload or show the banner. Pinned by the "queued while saving" rule. Test "own echo ignored" is in Task 1. Queueing is in Task 6.
3. **Two concurrent PUTs with the same `expectedRevision`.** Exactly one succeeds and the other gets 409. The guard is an atomic `WHERE revision = ?`. Test is in Task 2.
4. **Remote update while drilled into a Composite Component subgraph** (`componentStack.length > 0`). This must not reset the component stack. It is treated as busy, like a running execution (same Task 1 test, Task 6 wiring).
5. **User switches workflow while a refetch is in flight.** The stale response must not be applied to the new workflow. Guard: compare `activeWorkflowIdRef.current` after every await in the hooks (Tasks 6 and 8).

### Deviations from spec (decided while planning)

- `decideRemoteAction` state gains `busy: boolean` (running execution or component drill-down). Busy is treated like dirty for reload purposes.
- `buildDiffOverlayGraph` takes only `diff: WorkflowChangeDiff`, because `NodeDiffEntry` already carries redacted `baseNode`/`draftNode`. ReviewChangesModal keeps its own `DiffNodeCard` builder and is not refactored. It only gains `initialNodeId`.

---

### Task 1: Shared live-event types and `decideRemoteAction`

**Files:**
- Create: `packages/shared/src/liveSync.ts`
- Modify: `packages/shared/src/types.ts` (`Workflow` interface at ~808: add `revision: number`)
- Modify: `packages/shared/src/index.ts` (add `export * from './liveSync.js';`)
- Test: `packages/shared/src/shared.test.ts` (new `describe('liveSync')`)

**Interfaces:**
- Produces (in `liveSync.ts`):
  - `type LiveActorType = 'human' | 'agent' | 'system'`
  - `type WorkflowLiveEvent` is a discriminated union on `type`. Every variant has `workflowId: string; at: string; actorType: LiveActorType`. Variants:
    - `'workflow.created' | 'workflow.updated'` + `{ revision: number; reviewStatus: ReviewStatus; projectId: string | null }`
    - `'workflow.deleted'`
    - `'draft.updated'` + `{ draftId: string; draftRevision: number; status: WorkflowDraftStatus }`
    - `'comments.changed'` + `{ nodeId: string }`
  - `type WorkflowStreamMessage = WorkflowLiveEvent | { type: 'hello'; at: string }`
  - `interface LiveSyncState { activeWorkflowId: string | null; knownRevision: number | null; dirty: boolean; busy: boolean }`
  - `type RemoteAction = 'refresh_list' | 'reload_active' | 'flag_conflict' | 'active_deleted' | 'refresh_drafts' | 'refresh_comments'`
  - `function decideRemoteAction(ev: WorkflowLiveEvent, state: LiveSyncState): RemoteAction[]`
  - `const LIVE_EVENT_FORBIDDEN_KEYS = ['graph', 'graphJson', 'config', 'headers', 'body', 'aiSummary', 'snapshot'] as const` (used by backend tests)

- [ ] **Step 1: Write failing tests** in `describe('liveSync')`:
  - `it('event for another workflow only refreshes list')`: active `wf_a`, event `workflow.updated` for `wf_b` → `['refresh_list']`.
  - `it('own echo ignored')`: `revision: 3`, `knownRevision: 3` → `['refresh_list']`. With `revision: 2` the result is the same.
  - `it('clean canvas reloads on newer revision')`: `revision 4 > known 3`, `dirty:false, busy:false` → `['refresh_list','reload_active']`.
  - `it('dirty canvas flags conflict')`: `dirty:true` → `['refresh_list','flag_conflict']`.
  - `it('busy canvas flags instead of reloading')`: `dirty:false, busy:true` → `['refresh_list','flag_conflict']`.
  - `it('deleted active workflow')`: `workflow.deleted` for active → `['refresh_list','active_deleted']`. For another workflow → `['refresh_list']`.
  - `it('workflow.created refreshes list')` → `['refresh_list']`.
  - `it('draft and comment events for active workflow')`: `draft.updated` → `['refresh_drafts']` and `comments.changed` → `['refresh_comments']`. Both give `[]` for other workflows.
  - `it('null knownRevision treats any revision as newer')`.

- [ ] **Step 2: Run and confirm FAIL** with `npm run test --workspace=@api-ops/shared -- -t liveSync`. Expected: import error for `decideRemoteAction`.
- [ ] **Step 3: Implement** the types and `decideRemoteAction` in `liveSync.ts`. Add `revision: number` to `Workflow`. Export from `index.ts`.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then run `npm run build --workspace=@api-ops/shared`. Expected: exit 0. (Backend/frontend typecheck will now flag the missing `revision` in `rowToWorkflow`. Task 2 fixes that.)
- [ ] **Step 5: Commit** `feat(shared): add live workflow event types and decideRemoteAction`.

---

### Task 2: `workflows.revision` column, bump rules, and PUT conflict guard

**Files:**
- Modify: `apps/backend/src/db/schema.ts` (`workflows`: `revision: integer('revision').notNull().default(1)`)
- Modify: `apps/backend/src/db/index.ts` (next to other `ensureColumn(sqlite, 'workflows', …)` ~385: `ensureColumn(sqlite, 'workflows', 'revision', 'INTEGER NOT NULL DEFAULT 1')`; also add the column to the `CREATE TABLE workflows` statement)
- Modify: `apps/backend/src/routes/workflows.ts` (`rowToWorkflow` ~94 adds `revision`; `UpdateWorkflowSchema` ~66 adds `expectedRevision: z.number().int().positive().optional()` and `force: z.boolean().optional()`; PUT handler ~204)
- Modify: `apps/backend/src/services/draftReviewService.ts` (approved branch ~756: `revision: sql\`${workflows.revision} + 1\``)
- Modify: `apps/backend/src/services/versionService.ts` (`rollbackWorkflowToVersion` ~188: same bump)
- Modify: `apps/backend/src/routes/mcp.ts` (`upload_spreadsheet_to_node` ~1529: same bump)
- Modify: other `rowToWorkflow`-like mappers that build `Workflow` (`grep -n "reviewStatus: row.reviewStatus" apps/backend/src`) so they include `revision`
- Test: `apps/backend/src/backend.test.ts` (new `it` blocks after the Issue #3 test ~4278)

**Interfaces:**
- Consumes: `Workflow.revision` (Task 1).
- Produces:
  - `PUT /api/workflows/:id` body accepts `expectedRevision?: number` and `force?: boolean`. It returns 409 `workflow_conflict` as defined in Global Constraints. Success returns `{ item: Workflow }` with the new `revision`.
  - Every `Workflow` JSON returned by the API includes `revision`.

- [ ] **Step 1: Write failing tests:**
  - `it('PUT with stale expectedRevision returns 409 workflow_conflict')`:
    - Create a workflow via POST and expect `item.revision === 1`.
    - PUT a graph change with `expectedRevision: 1` and expect 200 with `revision === 2`.
    - PUT again with `expectedRevision: 1` and expect 409, `json().error === 'workflow_conflict'`, `json().current.revision === 2`, and `json().current.graph === undefined`.
  - `it('PUT with force overwrites despite stale revision')`: stale `expectedRevision` + `force: true` → 200 and `revision` incremented.
  - `it('PUT without expectedRevision stays last-write-wins')` → 200.
  - `it('PUT with no content change does not bump revision')`: same name and graph → `revision` unchanged.
  - `it('concurrent PUTs with same expectedRevision: exactly one wins')`: `Promise.all` of two PUTs with `expectedRevision: n` and different graphs → status codes sorted equal `[200, 409]`.
  - `it('review and rotate-token do not bump revision')`: POST `/api/workflows/:id/review` and POST `/automation/rotate-webhook-token` → GET shows the same `revision`.
  - `it('draft approval, rollback, and MCP upload_spreadsheet_to_node bump revision')`: for each, GET before and after and expect `after === before + 1`. Reuse the `callMcp` helper pattern from the MCP test (~359).
  - `it('existing DB without revision column migrates to revision 1')`:
    - Create a temp dir and a raw `DatabaseSync` with the old `workflows` DDL minus `revision`. Insert one row.
    - `buildApp({ dataDir, serveStatic: false })`, then GET `/api/workflows/:id`, and expect `revision === 1`.
    - Close the app.
- [ ] **Step 2: Run and confirm FAIL** with `npm run test --workspace=@api-ops/backend -- -t "revision|workflow_conflict"`.
- [ ] **Step 3: Implement.**
  - PUT computes `contentChanged`: any of name, description, graphJson, defaultEnv, or isLocked differs from `existing`.
  - When `expectedRevision` is set and `force !== true`, run the update with `where(and(eq(workflows.id, id), eq(workflows.revision, expectedRevision)))`. If `.run().changes === 0`, re-read the row and return 409.
  - When guarded with `contentChanged === false`, still compare `expectedRevision !== existing.revision`, which gives 409.
  - Set `revision: contentChanged ? sql\`${workflows.revision} + 1\` : existing.revision`.
  - Keep the existing version-creation logic unchanged.
- [ ] **Step 4: Run** the Step 2 command, then the full `npm run test --workspace=@api-ops/backend`. Expected: all PASS, including the existing Issue #3 and MCP tests.
- [ ] **Step 5: Commit** `feat(backend): add workflows.revision and optimistic-concurrency guard on PUT`.

---

### Task 3: Event bus and `GET /api/events/stream`

**Files:**
- Create: `apps/backend/src/services/workflowEvents.ts`
- Create: `apps/backend/src/routes/events.ts`
- Modify: `apps/backend/src/server.ts` (import and call `registerEventRoutes(app)` next to `registerExecutionRoutes` ~100)
- Test: `apps/backend/src/backend.test.ts`

**Interfaces:**
- Consumes: `WorkflowLiveEvent` and `WorkflowStreamMessage` (Task 1).
- Produces:
  - `emitWorkflowEvent(ev: WorkflowLiveEvent): void`
  - `subscribeWorkflowEvents(fn: (ev: WorkflowLiveEvent) => void): () => void`
  - `nowIso(): string` helper, exported for emit sites
  - `registerEventRoutes(app: FastifyInstance): void`

- [ ] **Step 1: Write failing tests:**
  - `it('workflow event bus isolates listener errors')`: subscribe a throwing listener and a collecting listener. `emitWorkflowEvent` does not throw, and the collector receives the event. Unsubscribe both.
  - `it('events stream sends hello then forwarded events')`:
    - Start a second app with `buildApp({ dataDir: <new temp>, serveStatic: false })` and `listen({ port: 0, host: '127.0.0.1' })`.
    - `fetch` `/api/events/stream` with an `AbortController`. Expect `content-type` to start with `text/event-stream`.
    - Read chunks until the text contains `"type":"hello"`.
    - Call `emitWorkflowEvent({ type: 'workflow.deleted', workflowId: 'wf_x', at: nowIso(), actorType: 'human' })`. Read until the text contains `"workflowId":"wf_x"`.
    - Abort, then `close()`.
- [ ] **Step 2: Run and confirm FAIL** with `npm run test --workspace=@api-ops/backend -- -t "event bus|events stream"`.
- [ ] **Step 3: Implement.**
  - Bus: module-level `EventEmitter`, `setMaxListeners(0)`. Each listener is wrapped in try/catch.
  - Route: mirror `/api/executions/active/stream` in `routes/executions.ts:176-210`. Use the same headers, `writableEnded` guard, a 25 s `unref`'d heartbeat, and cleanup on `req.raw` `close`. Write `hello` first.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(backend): add workflow live event bus and SSE stream`.

---

### Task 4: Emit events at every write site

**Files:**
- Modify: `apps/backend/src/routes/workflows.ts`. Emit after these handlers:
  - POST ~162, import ~662, and duplicate ~988: `workflow.created`
  - PUT ~204, review ~259, automation PUT ~405, rotate token ~468, and rollback ~352: `workflow.updated`
  - DELETE ~1025: `workflow.deleted`
- Modify: `apps/backend/src/services/draftReviewService.ts`:
  - `submitWorkflowChangeDraft` (insert ~631 and revise ~580): `draft.updated`, `actorType = params.actorType ?? 'human'`
  - Invalidation ~597: `draft.updated`, `actorType: 'system'`
  - `decideWorkflowChangeDraft` (~718/781): `draft.updated`, plus `workflow.updated` on approve, with `actorType: 'human'`
- Modify: `apps/backend/src/services/nodeCommentService.ts`:
  - create ~92 and update ~148: `comments.changed`, `actorType` from the comment's `authorType`
  - delete ~209: `comments.changed` with `actorType: 'human'`. Read `nodeId` before deleting.
- Modify: `apps/backend/src/routes/mcp.ts`:
  - New-workflow insert ~985: `workflow.created`, `actorType: 'agent'`
  - `upload_spreadsheet_to_node` ~1529: `workflow.updated`, `actorType: 'agent'`
- Modify: `apps/backend/src/routes/projects.ts`. Project delete ~150 emits `workflow.updated` for each id in `affected`. Emit after the update. `revision` comes from a re-read and is not bumped.
- Test: `apps/backend/src/backend.test.ts`

**Interfaces:**
- Consumes: `emitWorkflowEvent`, `nowIso`, `subscribeWorkflowEvents` (Task 3); `LIVE_EVENT_FORBIDDEN_KEYS` (Task 1).
- Produces: a private helper `emitWorkflowRowEvent(type: 'workflow.created' | 'workflow.updated', row: typeof workflows.$inferSelect, actorType: LiveActorType): void` in `workflowEvents.ts`, which builds the payload from a DB row.

- [ ] **Step 1: Write failing tests.** Collect events with `subscribeWorkflowEvents` into an array per test, and unsubscribe in `finally`.
  - `it('MCP draft submit emits secret-free draft.updated')`:
    - Call `create_or_update_workflow_draft` with `id` on a workflow whose HTTP node has an `Authorization` header value.
    - Expect a `draft.updated` event with `actorType 'agent'` and `draftRevision 1`.
    - `JSON.stringify(event)` contains none of `LIVE_EVENT_FORBIDDEN_KEYS` as keys and not the header value.
  - `it('MCP upload_spreadsheet_to_node emits workflow.updated as agent with bumped revision')`.
  - `it('draft approval emits draft.updated and workflow.updated')`.
  - `it('comment create/update/delete emit comments.changed with nodeId')`.
  - `it('workflow create, PUT, review, and DELETE emit created/updated/updated/deleted')`. For the review event, expect an unchanged `revision`.
  - `it('project delete emits workflow.updated for unassigned workflows')`.
- [ ] **Step 2: Run and confirm FAIL** with `npm run test --workspace=@api-ops/backend -- -t "emits"`.
- [ ] **Step 3: Implement the emits.** Each emit is placed after the successful `.run()` and before returning.
- [ ] **Step 4: Run** the full `npm run test --workspace=@api-ops/backend`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat(backend): emit live workflow events from REST, MCP, and services`.

---

### Task 5: Frontend API client

**Files:**
- Modify: `apps/frontend/src/api/client.ts`:
  - Add `subscribeWorkflowEvents` next to `subscribeActiveTasks` (~432)
  - `updateWorkflow` (~232) input adds `expectedRevision?: number; force?: boolean`
  - `apiFetch` (~60): attach the parsed payload to the thrown error so 409 can be detected
  - Add `getWorkflow(id: string): Promise<Workflow>` (`GET /api/workflows/:id`, returns `res.item`). It does not exist in the client yet.

**Interfaces:**
- Consumes: `WorkflowStreamMessage`, `WorkflowLiveEvent` (Task 1); PUT contract (Task 2).
- Produces:
  - `subscribeWorkflowEvents(onEvent: (ev: WorkflowLiveEvent) => void, onStatus: (s: 'connected' | 'reconnecting', isResync: boolean) => void): () => void`. `isResync` is true when `hello` arrives after a prior `reconnecting`.
  - `export class WorkflowConflictError extends Error { current: { revision: number; updatedAt: string; reviewStatus: ReviewStatus } }`. `updateWorkflow` throws it on 409 `workflow_conflict`.

- [ ] **Step 1: Implement** both. EventSource handling follows `subscribeActiveTasks`. `hello` is not forwarded to `onEvent`.
- [ ] **Step 2: Verify** with `npm run typecheck --workspace=@api-ops/frontend`. Expected: exit 0.
- [ ] **Step 3: Commit** `feat(frontend): add workflow events subscription and conflict error to API client`.

---

### Task 6: `useWorkflowLiveSync` hook — auto refresh, reload, toasts, live indicator

**Files:**
- Create: `apps/frontend/src/hooks/useWorkflowLiveSync.ts`
- Modify: `apps/frontend/src/App.tsx`:
  - Call the hook near the `refreshWorkflowDrafts` definition (~1027)
  - Set `knownRevisionRef` inside `loadWorkflowIntoCanvas` (~1045)
  - Add the live dot next to the dirty indicator (~3947)
  - Extend `showToast` (~850) to `showToast(msg: string, tone?: ToastTone, action?: { label: string; onClick: () => void })`. Store `action` in the toast state and render it as a small button in the toast. Existing callers are unchanged.

**Interfaces:**
- Consumes: `decideRemoteAction`, `LiveSyncState` (Task 1); `api.subscribeWorkflowEvents` (Task 5); existing `refreshWorkflowDrafts`, `refreshWorkflowComments`, `loadWorkflowIntoCanvas`, `api.getWorkflow`, `api.listWorkflows`, `showToast`.
- Produces:
  - `useWorkflowLiveSync(opts: { activeWorkflowId: string | null; dirty: boolean; busy: boolean; saving: boolean; reloadActiveWorkflow: () => Promise<void>; refreshWorkflowList: () => Promise<void>; refreshDrafts: (id: string) => Promise<void>; refreshComments: (id: string) => Promise<void>; notify: (msg: string, action?: { label: string; onClick: () => void }) => void; onReviewDraft: (draftId: string) => void })`
  - It returns `{ connection: 'connected' | 'reconnecting'; remoteChange: RemoteChange | null; setRemoteChange: (c: RemoteChange | null) => void; knownRevisionRef: React.MutableRefObject<number | null>; addEventListener: (fn: (ev: WorkflowLiveEvent) => void) => () => void }`
  - `type RemoteChange = { kind: 'updated'; revision: number; actorType: LiveActorType } | { kind: 'deleted' }`

- [ ] **Step 1: Implement the hook.**
  - **Subscription:** subscribe once on mount. Keep the latest opts in a ref so the subscription isn't recreated.
  - **While `saving`:** push events into a queue. When `saving` flips to false, drain the queue.
  - **Applying actions:**
    - `refresh_list` (debounce 300 ms)
    - `reload_active`, with the toast "Updated by AI Agent" when `actorType==='agent'`, else "Updated elsewhere"
    - `flag_conflict`: `setRemoteChange({kind:'updated',…})`
    - `active_deleted`
    - `refresh_drafts`: for `status==='pending_review'`, show the toast `AI proposed changes (rev ${draftRevision})` with a Review action calling `onReviewDraft`
    - `refresh_comments`
  - **On resync:**
    - Refresh the list, drafts, and comments.
    - Then `api.getWorkflow(active)` and synthesize a `workflow.updated` from its `revision` through `decideRemoteAction`.
    - After every await, drop the result if `activeWorkflowIdRef.current` changed (Review Focus 5).
  - **Refetch failure:** if any refetch triggered by an event fails, keep the current state and show the toast "Live sync refresh failed — will retry". Show it at most once until the next successful refetch.
- [ ] **Step 2: Wire into `App.tsx`.**
  - `busy = isRunning || componentStack.length > 0`.
  - `reloadActiveWorkflow` = `api.getWorkflow(id)` → `loadWorkflowIntoCanvas(wf)`.
  - `loadWorkflowIntoCanvas` sets `knownRevisionRef.current = wf.revision`. The ref comes from the hook, so call the hook before `loadWorkflowIntoCanvas` is defined, or pass the ref in.
  - The live dot is green when connected and gray when reconnecting, with `title` text "Live sync connected" / "Live sync reconnecting".
- [ ] **Step 3: Verify** with `npm run typecheck --workspace=@api-ops/frontend` and `npm run build --workspace=@api-ops/frontend`. Expected: exit 0.
- [ ] **Step 4: Manual check** with `npm run dev:all`. Open the demo workflow, and in a second terminal call MCP `create_or_update_workflow_draft` with its `id` (curl with the token from `/api/mcp/settings`).
  - Expected: a toast with a Review action within ~1 s, and the draft badge updates.
  - Then call `upload_spreadsheet_to_node` with a clean canvas. Expected: the canvas reloads and the "Updated by AI Agent" toast shows.
- [ ] **Step 5: Commit** `feat(frontend): live-sync workflows, drafts, and comments over SSE`.

---

### Task 7: Save conflict handling and `RemoteChangeBanner`

**Files:**
- Create: `apps/frontend/src/components/RemoteChangeBanner.tsx`
- Modify: `apps/frontend/src/App.tsx`:
  - `handleSaveWorkflow` ~2091
  - Save-before-run in `executeWorkflowNow` ~2515
  - Other silent saves at ~1933, ~1984, ~5177
  - Render the banner above the canvas, before `<ReactFlow` ~5274
- Modify: `apps/frontend/src/components/ReviewChangesModal.tsx`: add a diff-only mode prop `diffOnly?: { base: WorkflowDraftSnapshot; draft: WorkflowDraftSnapshot; title: string }`. When it is set, compute `computeWorkflowChangeDiff(base, draft)` locally, hide the evidence/approve tabs and the draft selector, and ignore `drafts`.

**Interfaces:**
- Consumes: `WorkflowConflictError` (Task 5); `remoteChange`, `setRemoteChange`, `knownRevisionRef` (Task 6).
- Produces:
  - `RemoteChangeBanner(props: { change: RemoteChange; onLoadLatest: () => void; onViewDiff: () => void; onOverwrite: () => void; onClose: () => void })`. The deleted variant renders the Close action only.
  - `handleSaveWorkflow(silent?: boolean, opts?: { force?: boolean }): Promise<Workflow | null>`. It returns `null` on conflict.

- [ ] **Step 1: Update `handleSaveWorkflow`.**
  - Send `expectedRevision: knownRevisionRef.current ?? undefined` and `force: opts?.force`.
  - On success, set `knownRevisionRef.current = updated.revision` and `setRemoteChange(null)`.
  - On `WorkflowConflictError`: `setRemoteChange({ kind: 'updated', revision: err.current.revision, actorType: 'human' })`, keep `dirty`, show the warning toast "Not saved — workflow changed elsewhere", and return `null`.
- [ ] **Step 2: Abort the run on conflict.**
  - In `executeWorkflowNow`, when `dirty` and `await handleSaveWorkflow(true) === null`, return before any run or PROD risk check.
  - Apply the same rule at the other silent-save call sites that proceed to an action.
  - While `remoteChange?.kind === 'deleted'`, disable Save and Run.
- [ ] **Step 3: Implement the banner actions.** The banner is amber and matches the existing toast palette. Copy: "This workflow was changed by {AI Agent|someone else} while you have unsaved edits."
  - **Load latest** → `reloadActiveWorkflow`.
  - **View diff** → open ReviewChangesModal with `diffOnly`. `base` is the local snapshot (from `reactFlowToGraph(nodes, edges)` plus name, env, and description). `draft` is the server snapshot from `api.getWorkflow`.
  - **Overwrite** → `window.confirm('Overwrite the newer version on the server with your edits?')`, then `handleSaveWorkflow(false, { force: true })`.
- [ ] **Step 4: Verify** with `npm run typecheck --workspace=@api-ops/frontend`. Expected: exit 0.
- [ ] **Step 5: Manual check** with a dirty canvas:
  - MCP `upload_spreadsheet_to_node` → the banner shows.
  - Save → the warning toast shows and `dirty` stays.
  - Run → the run is aborted.
  - View diff → the modal shows the diff only.
  - Overwrite → the save succeeds and the banner clears.
  - Load latest → the canvas reloads.
- [ ] **Step 6: Commit** `feat(frontend): block conflicting saves with remote-change banner and diff view`.

---

### Task 8: Watch AI mode

**Files:**
- Create: `packages/shared/src/diffOverlay.ts`; export it from `packages/shared/src/index.ts`
- Create: `apps/frontend/src/hooks/useWatchAiMode.ts`
- Modify: `apps/frontend/src/components/WorkflowNodeCard.tsx` (`CanvasNodeData` ~63: add `diffStatus?: DiffOverlayStatus`, `diffPulse?: boolean`; render ring/badge)
- Modify: `apps/frontend/src/components/ReviewChangesModal.tsx` (prop `initialNodeId?: string`, which seeds `selectedNodeId` and `activeTab: 'diff'`)
- Modify: `apps/frontend/src/App.tsx`:
  - Topbar toggle next to Review AI Changes
  - `renderedNodes`/`renderedEdges` ~1430/1549 use the overlay while watching
  - `effectiveLocked` ~743 ORs `watching`
  - Watch bar
- Test: `packages/shared/src/shared.test.ts`

**Interfaces:**
- Consumes: `WorkflowChangeDiff`, `NodeDiffEntry`, `EdgeDiffEntry` (existing types); `addEventListener` (Task 6); `api.getWorkflowDraft`, `api.listWorkflowDrafts` (existing).
- Produces:
  - `type DiffOverlayStatus = 'added' | 'modified' | 'removed' | 'unchanged'`
  - `interface DiffOverlayGraph { graph: WorkflowGraph; nodeStatus: Record<string, DiffOverlayStatus>; edgeStatus: Record<string, 'added' | 'removed' | 'unchanged'> }`
  - `function buildDiffOverlayGraph(diff: WorkflowChangeDiff): DiffOverlayGraph`
  - `function changedNodeIdsBetween(prev: DiffOverlayGraph | null, next: DiffOverlayGraph): string[]`. These are nodes whose status changed or whose `data` JSON differs. All non-unchanged nodes count when `prev` is null.
  - `useWatchAiMode(opts: { activeWorkflowId: string | null; dirty: boolean; drafts: WorkflowChangeDraft[]; addEventListener: …; onExit: (reason: string) => void })`. It returns `{ watching: boolean; start: () => void; stop: () => void; followedDraft: WorkflowChangeDraft | null; selectDraft: (id: string) => void; overlay: DiffOverlayGraph | null; pulseIds: Set<string> }`.

- [ ] **Step 1: Write failing tests** in `describe('diffOverlay')`. Build a diff with `computeWorkflowChangeDiff(base, draft)`, using a base with nodes A, B, C and a draft with A (unchanged), B (label changed), D (added), and C removed.
  - `it('statuses map from node diffs')`: `nodeStatus` is `{A:'unchanged',B:'modified',C:'removed',D:'added'}`.
  - `it('removed nodes use base position, others draft position')`: move A in the draft. The overlay A has the draft position and C has the base position.
  - `it('edges carry statuses')`.
  - `it('overlay never contains raw secret header values')`: put an `Authorization` header value on a base HTTP node, then `JSON.stringify(overlay)` does not contain it.
  - `it('changedNodeIdsBetween returns only nodes changed since previous revision')`.
- [ ] **Step 2: Run and confirm FAIL** with `npm run test --workspace=@api-ops/shared -- -t diffOverlay`.
- [ ] **Step 3: Implement `diffOverlay.ts`.**
  - The overlay graph nodes are `draftNode ?? baseNode`. Edges are rebuilt from `EdgeDiffEntry`: `id`, `source`, `target`, and the handles.
  - Sticky notes are included, unlike the modal.
  - Then run the tests (expected PASS) and `npm run build --workspace=@api-ops/shared`.
- [ ] **Step 4: Implement `useWatchAiMode`.**
  - `start()` is refused with a toast when `dirty`. App shows a Save/Discard/Cancel prompt first.
  - Pick the `pending_review` draft with the newest `updatedAt`. Fetch it with `api.getWorkflowDraft`, which includes `diff`.
  - On `draft.updated` for the followed draft:
    - Refetch and rebuild.
    - Set `pulseIds = changedNodeIdsBetween(prev, next)`, and clear them after 2000 ms.
    - If the status is no longer `pending_review`, call `stop()` and `onExit('Draft was approved' | 'Draft changes were requested' | 'Draft was invalidated')`.
  - On a 404 → `onExit('Draft no longer exists')`.
  - Stop when `activeWorkflowId` changes.
  - Apply the stale-response guard after every await.
- [ ] **Step 5: Wire into `App.tsx`.**
  - **Overlay rendering:** while `watching && overlay`, `renderedNodes`/`renderedEdges` come from `graphToReactFlow(overlay.graph, {}, true, …)`, then set `data.diffStatus = overlay.nodeStatus[id]` and `data.diffPulse = pulseIds.has(id)`. Edge colors use the modal's palette (`#34d399` added, `#fb7185` removed, `#475569` unchanged).
  - **Real graph untouched:** `nodes`/`edges` state is never modified.
  - **Read-only:** `effectiveLocked` ORs `watching`. Disable Save/Run buttons and the inspector edits while watching. Disable `nodesDraggable`, `nodesConnectable`, and delete keys.
  - **Viewport:** call `fitView` once on start.
  - **Node click:** opens ReviewChangesModal with `initialDraftId = followedDraft.id` and `initialNodeId = clicked id`.
  - **Toggle:** a "Watch AI" button with a count of `pending_review` drafts. When there are several, a select chooses the draft.
  - **Watch bar:** a purple bar reading `Watching AI draft · rev ${draftRevision} · +${addedNodes} ~${modifiedNodes} −${removedNodes}`, plus `aiSummary`, plus `invalidationReasons` when non-empty, plus a **Review / Approve** button.
- [ ] **Step 6: Card styling in `WorkflowNodeCard`.**
  - `diffStatus` rings: added `ring-2 ring-emerald-400`, modified `ring-2 ring-amber-400`, removed `opacity-50 ring-2 ring-rose-400` with `line-through` on the label. Unchanged has no ring.
  - `diffPulse` adds `animate-pulse`.
- [ ] **Step 7: Verify** with `npm run typecheck --workspace=@api-ops/frontend` and `npm run build --workspace=@api-ops/frontend`. Expected: exit 0.
- [ ] **Step 8: Manual check:**
  - Watch AI on, then MCP submits rev 1 → the overlay shows colored nodes.
  - Rev 2 changes one node → only that node pulses.
  - Clicking a node opens the modal focused on it.
  - Approve → the mode exits with a toast and the real graph reloads.
  - Switching workflow while watching exits the mode.
- [ ] **Step 9: Commit** `feat: add Watch AI live draft overlay on main canvas`.

---

### Task 9: Docs, full verification, Docker smoke test

**Files:**
- Modify: `docs/wiki/architecture/api-and-mcp-reference.md` (`/api/events/stream`, event table, PUT `expectedRevision`/`force`/409)
- Modify: `docs/wiki/architecture/database-and-storage.md` (`workflows.revision` + bump rules)
- Modify: `docs/wiki/architecture/frontend-canvas-and-ux.md` (live sync, conflict banner, Watch AI)
- Modify: `docs/wiki/decisions/adr-log.md` (ADR: thin-event SSE + revision-based optimistic concurrency; why `updatedAt` was rejected)
- Modify: `docs/wiki/log.md` (dated entry)

- [ ] **Step 1: Write the docs** following `docs/wiki/SCHEMA.md` front-matter conventions and update each page's `updated:` date.
- [ ] **Step 2: Run** `npm run build && npm run typecheck && npm run test`. Expected: 0 errors and all tests pass.
- [ ] **Step 3: Docker smoke test.**
  - Run `docker compose up -d --build`.
  - `curl -s localhost:4000/api/health` should return `"ok":true`.
  - `curl -s -N --max-time 3 localhost:4000/api/events/stream` should print a line containing `"type":"hello"`.
  - POST `/mcp` `tools/list` with the token should return 200.
  - `http://localhost:4000` should load the app.
- [ ] **Step 4: Run the spec §9 manual e2e list** items 1–6 against Docker, including restarting the container for item 6.
- [ ] **Step 5: Commit** `docs: document live workflow sync, revision concurrency, and Watch AI`.
