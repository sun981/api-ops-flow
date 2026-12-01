# Realtime MCP Workflow Sync & Watch AI — Design

- **Date:** 2026-12-01
- **Status:** Approved in brainstorming, pending written-spec review
- **Scope:** Phase 1 (live event channel + conflict guard) and Phase 2 (Watch AI canvas overlay). Phase 3 (agent tool-call activity feed) is out of scope.

## 1. Problem

When an AI agent edits a workflow through MCP, the open browser tab does not find out:

- `create_or_update_workflow_draft` (`apps/backend/src/routes/mcp.ts`) writes a Change Draft silently. The frontend reloads drafts only when the active workflow changes or after a local approve/reject (`refreshWorkflowDrafts` in `apps/frontend/src/App.tsx`).
- The only SSE streams are for executions (`apps/backend/src/routes/executions.ts`).
- `upload_spreadsheet_to_node` writes `workflows.graph_json` directly. `PUT /api/workflows/:id` is last-write-wins, so a human with an open canvas who clicks Save later silently overwrites the agent's change (and vice versa).

## 2. Goals & Success Criteria

1. Within ~1 s of any workflow/draft/comment write (by MCP, another tab, or another user), every open tab reflects it: sidebar list, draft badge/list, comments.
2. If the open canvas has no unsaved changes, a remote change to the active workflow reloads it automatically with a toast.
3. If the open canvas has unsaved changes, the user sees a banner, and Save cannot silently overwrite the remote change (HTTP 409 with explicit Reload / View diff / Overwrite choices). Save-before-Run aborts on conflict.
4. A user can turn on **Watch AI** for the open workflow and see the latest pending AI draft as a colored overlay on the main canvas that updates on every new draft revision.
5. No graph content, node config, or secret ever travels over the event stream.

Non-goals: node-level automatic merge, agent activity feed, persisting Watch AI across page reloads, multi-instance backend fan-out (single-process in-memory bus is sufficient for the current deployment).

## 3. Decisions (from brainstorming)

| Decision | Choice |
|---|---|
| Transport | Thin SSE events; clients refetch through existing redacting REST endpoints (Approach A) |
| Channel | One global stream `GET /api/events/stream`; clients filter by `workflowId` |
| Conflict policy | Banner + block Save with 409; user picks Reload / View diff / Overwrite (`force`) |
| Overlay UX | Opt-in **Watch AI** mode, read-only canvas while on |
| Concurrency token | New integer `workflows.revision` (see §4.4 — refined from `updatedAt` during spec writing) |

## 4. Backend

### 4.1 Event types (`packages/shared/src/types.ts`)

Zod-validated discriminated union `WorkflowLiveEvent`. Every event has `workflowId: string`, `at: string` (ISO), `actorType: 'human' | 'agent' | 'system'`.

| `type` | Extra fields | Emitted when |
|---|---|---|
| `workflow.created` | `revision`, `reviewStatus`, `projectId` | workflow inserted (POST, import, duplicate, MCP create) |
| `workflow.updated` | `revision`, `reviewStatus`, `projectId` | any write to a workflow row that should refresh clients |
| `workflow.deleted` | — | workflow deleted |
| `draft.updated` | `draftId`, `draftRevision`, `status` | draft submitted, revised, approved, changes requested, invalidated |
| `comments.changed` | `nodeId` | node comment created, updated, deleted |

Plus stream-control events `hello` (sent on connect) — not part of the union consumers act on.

Payloads MUST NOT contain graph, node config, header values, summaries, or comment bodies.

### 4.2 Event bus (`apps/backend/src/services/workflowEvents.ts`, new)

- In-process `EventEmitter` with `setMaxListeners(0)`.
- `emitWorkflowEvent(ev: WorkflowLiveEvent): void` — statically typed (no runtime Zod parse on the hot path); never throws into the caller (each listener call wrapped in try/catch).
- `subscribeWorkflowEvents(fn): () => void`.
- Emit only **after** the DB write succeeds.

### 4.3 Stream route (`apps/backend/src/routes/events.ts`, new; registered in `server.ts`)

`GET /api/events/stream`, modeled on `/api/executions/active/stream`:

- SSE headers (`text/event-stream`, `no-cache, no-transform`, `keep-alive`, `X-Accel-Buffering: no`).
- Immediately write `{ type: 'hello', at }`.
- Forward every bus event as `data: <json>\n\n`; skip writes when `writableEnded`.
- Heartbeat comment every 25 s (`unref`).
- Unsubscribe + clear heartbeat on `req.raw` `close`.
- No replay buffer; clients resync on reconnect (§5.2).
- Auth: covered by the existing `/api/*` `onRequest` hook in `server.ts`; no route-specific auth needed.

### 4.4 Concurrency token: `workflows.revision`

`updatedAt` is unsuitable because non-canvas writes bump it (e.g. `POST /api/workflows/:id/review`, `POST .../automation/rotate-webhook-token`), which would cause false 409s and false "remote change" banners.

- Schema: `revision: integer('revision').notNull().default(1)` in `apps/backend/src/db/schema.ts`.
- Migration: `ensureColumn(sqlite, 'workflows', 'revision', 'INTEGER NOT NULL DEFAULT 1')` in `apps/backend/src/db/index.ts`.
- `Workflow` type and `rowToWorkflow` expose `revision: number`.
- **Bump (`revision = revision + 1`) only on canvas-content writes:** changes to `name`, `description`, `graphJson`, `defaultEnv`, or `isLocked`. Concretely:
  - `PUT /api/workflows/:id` when any of those fields actually changed.
  - Draft approval promotion (`decideWorkflowChangeDraft`, approved branch).
  - Version rollback (`versionService`).
  - MCP `upload_spreadsheet_to_node`.
  - New workflows (POST, import, duplicate, MCP create without `id`) start at `revision = 1`. MCP `create_or_update_workflow_draft` with `id` only writes a Change Draft and never bumps.
- Writes that do NOT bump: review status endpoint, automation settings, webhook token rotation, project unassignment. They still emit `workflow.updated` (with unchanged `revision`) so list metadata refreshes.

### 4.5 Conflict guard on `PUT /api/workflows/:id`

- `UpdateWorkflowSchema` gains `expectedRevision?: number` and `force?: boolean`.
- If `expectedRevision` is provided, `force !== true`, and `expectedRevision !== existing.revision` → **409** `{ error: 'workflow_conflict', current: { revision, updatedAt, reviewStatus } }`. No graph in the body.
- If `expectedRevision` is omitted → current behavior (backward compatible for existing tests/clients).
- The check and the update must be atomic: perform the update with `WHERE id = ? AND revision = ?` (when guarded) and treat 0 changed rows as conflict, so two concurrent saves cannot both pass.
- Response returns the updated workflow including the new `revision`.

### 4.6 Emit sites

| Location | Event(s) | actorType |
|---|---|---|
| `routes/workflows.ts` POST, import, duplicate | `workflow.created` | human |
| `routes/workflows.ts` PUT, review, automation PUT, rotate token | `workflow.updated` | human |
| `routes/workflows.ts` DELETE | `workflow.deleted` | human |
| `routes/workflows.ts` rollback (via `versionService`) | `workflow.updated` | human |
| `services/draftReviewService.ts` submit/revise | `draft.updated` | from `params.actorType` |
| `services/draftReviewService.ts` decide | `draft.updated`; plus `workflow.updated` on approve | human |
| `services/draftReviewService.ts` invalidation | `draft.updated` | system |
| `services/nodeCommentService.ts` create/update/delete | `comments.changed` | human or agent per author |
| `routes/mcp.ts` new workflow insert | `workflow.created` | agent |
| `routes/mcp.ts` `upload_spreadsheet_to_node` | `workflow.updated` | agent |
| `routes/projects.ts` project delete (unassign) | `workflow.updated` per affected workflow | human |

Emitting from services (not routes) where a service owns the write, so MCP and REST callers share one emit.

## 5. Frontend — Phase 1

### 5.1 API client (`apps/frontend/src/api/client.ts`)

- `subscribeWorkflowEvents(onEvent, onStatus): () => void` — `EventSource('/api/events/stream')`, parse JSON, ignore `hello` except to signal `connected`; `onerror` → `onStatus('reconnecting')` (EventSource retries itself).
- `updateWorkflow` input gains `expectedRevision?: number`, `force?: boolean`. A 409 with `error === 'workflow_conflict'` throws `WorkflowConflictError` (exported class carrying `current`).

### 5.2 Hook `apps/frontend/src/hooks/useWorkflowLiveSync.ts` (new)

Inputs: `activeWorkflowId`, `dirty`, `saving`, and callbacks `reloadActiveWorkflow()`, `refreshWorkflowList()`, `refreshDrafts(id)`, `refreshComments(id)`, `showToast`.

Returns: `{ connection: 'connected' | 'reconnecting', remoteChange: RemoteChange | null, clearRemoteChange(), knownRevisionRef, addEventListener(fn): () => void }`. `addEventListener` forwards every raw `WorkflowLiveEvent` (after the hook's own handling) so `useWatchAiMode` can react to `draft.updated` without opening a second EventSource.

- `knownRevisionRef` = revision the canvas holds; set on workflow load and on successful Save response.
- Decision logic lives in a pure function `decideRemoteAction(event, state)` in `packages/shared/src/liveSync.ts` returning one of `ignore | refresh_list | reload_active | flag_conflict | active_deleted | refresh_drafts | refresh_comments` (possibly several). Rules:
  - Event for another workflow → `refresh_list`.
  - `workflow.updated` for active, `revision <= known` → `refresh_list` only (metadata change or our own echo).
  - `workflow.updated` for active, `revision > known`, not dirty → `reload_active` (+ toast "Updated by AI Agent" when `actorType === 'agent'`, else "Updated elsewhere").
  - `workflow.updated` for active, `revision > known`, dirty → `flag_conflict`.
  - `workflow.deleted` for active → `active_deleted` (banner; Save disabled).
  - `draft.updated` for active → `refresh_drafts` (+ toast "AI proposed changes (rev N)" with a Review action when `status === 'pending_review'`).
  - `comments.changed` for active → `refresh_comments`.
- While `saving` is true, queue events; flush after the save resolves and `knownRevisionRef` is updated.
- On reconnect (`hello` after a `reconnecting`): refresh list, drafts, comments; fetch the active workflow's `revision` and apply the same rule as `workflow.updated`.

### 5.3 Save & 409 (`App.tsx`)

- `handleSaveWorkflow` sends `expectedRevision: knownRevisionRef.current`; on success updates `knownRevisionRef`.
- On `WorkflowConflictError`: set `remoteChange`, keep `dirty`, return `null`, no success toast.
- Save-before-Run (`executeWorkflowNow`, currently `if (!opts?.overrideWorkflowId && dirty) await handleSaveWorkflow(true)`) and other silent saves: if the save returns `null` due to conflict, **abort the run** and surface the banner.

### 5.4 `apps/frontend/src/components/RemoteChangeBanner.tsx` (new)

Amber bar above the canvas when `remoteChange` is set: "This workflow was changed by {AI Agent | someone else} while you have unsaved edits." Actions:

- **Load latest** — discard local edits, reload.
- **View diff** — fetch the server workflow, compute `computeWorkflowChangeDiff(localSnapshot, serverSnapshot)`, show it read-only in the existing ReviewChangesModal diff view (diff-only mode, no approve controls).
- **Overwrite** — confirm dialog, then Save with `force: true`.

Deleted variant: "This workflow was deleted." with **Close** only.

Topbar shows a small live indicator dot (green connected / gray reconnecting).

## 6. Frontend — Phase 2: Watch AI

### 6.1 Entry & exit

- **Watch AI** toggle in the topbar next to Review AI Changes, with a count badge of `pending_review` drafts.
- Enabling requires `dirty === false`; otherwise prompt Save / Discard / Cancel.
- Follows the most recently updated `pending_review` draft of the active workflow; a dropdown selects another when several exist.
- Exits on: toggle off, switching workflow, or the followed draft leaving `pending_review` (toast explains; on approve the normal `workflow.updated` reload follows).
- State is in memory only.

### 6.2 Rendering

- `useWatchAiMode` hook (new, `apps/frontend/src/hooks/useWatchAiMode.ts`) fetches the hydrated draft via `GET /api/workflows/:id/drafts/:draftId` (already secret-redacted, includes `diff`, `baseSnapshot`, `draftSnapshot`).
- Pure function `buildDiffOverlayGraph(base, draft, diff)` in `packages/shared/src/diffOverlay.ts` (extracted from ReviewChangesModal's diff-flow builder, which is refactored to use it) returns nodes/edges with `diffStatus: 'added' | 'modified' | 'removed' | 'unchanged'`:
  - added/modified/unchanged nodes use draft positions; removed nodes use base positions.
  - edges carry the same statuses.
- While watching, the main canvas renders the overlay graph instead of the real graph. The real `nodes`/`edges` state is kept untouched and restored on exit.
- `WorkflowNodeCard` gains optional `diffStatus` → ring/badge: green added, amber modified, faded red + strike-through removed, none unchanged.
- Purple Watch bar: "Watching AI draft · rev N · +a ~b −c", the `aiSummary`, base-version staleness warning from `invalidationReasons`, and a **Review / Approve** button opening ReviewChangesModal for that draft.

### 6.3 Behavior while watching

- Read-only: no drag, connect, delete, paste, inspector edits; Save and Run disabled.
- Clicking a node opens ReviewChangesModal focused on it (new optional prop `initialNodeId`).
- `draft.updated` for the followed draft → refetch, rebuild overlay, pulse nodes whose status/fields changed versus the previous revision for ~2 s. Viewport is fitted only when the mode is first enabled.
- `workflow.updated` for the active workflow while watching → reload the real graph in the background (not dirty by construction); overlay stays.

## 7. Error Handling

- Stream drop: indicator turns gray; EventSource auto-retries; full resync on `hello`.
- Refetch failures after an event: keep current state, show a non-blocking toast once; next event or reconnect retries.
- Emit failures never fail the originating request.
- 409 without banner context (e.g. race) still sets `remoteChange` so the banner appears.
- Watch AI: if the followed draft 404s (deleted), exit mode with a toast.

## 8. Security

- Events carry IDs, revision numbers, statuses, and actor types only.
- Overlay and diff data come exclusively from existing endpoints that apply `redactSecretsDeep`/hydration redaction.
- Stream is behind the existing session auth hook; MCP Bearer auth is unaffected.
- No change to PROD guardrails, review statuses, or approval fingerprints.

## 9. Testing

**Vitest — shared (`packages/shared/src/shared.test.ts`):**
- `decideRemoteAction` table tests for every rule in §5.2 (own echo ignored, dirty → conflict, clean → reload, other workflow → list refresh, deleted, drafts, comments).
- `buildDiffOverlayGraph`: statuses correct; removed nodes positioned from base; no `REDACTED_SECRET_PLACEHOLDER`-bearing secret values introduced.

**Vitest — backend (`apps/backend/src/backend.test.ts`):**
- MCP `create_or_update_workflow_draft` emits `draft.updated` (`actorType: 'agent'`) whose serialized payload contains no graph/config keys.
- MCP `upload_spreadsheet_to_node` emits `workflow.updated` and bumps `revision`.
- `PUT` with stale `expectedRevision` → 409 `workflow_conflict`; with `force: true` → 200 and revision bumped; without `expectedRevision` → 200 (backward compatible).
- Review / rotate-token do not bump `revision` but do emit `workflow.updated`.
- Draft approval bumps `revision` and emits both events.
- Migration: existing DB without `revision` column boots and reads `revision = 1`.

**Manual e2e (browser):**
1. Open a workflow; via MCP submit a draft → toast + badge update within ~1 s.
2. Clean canvas; MCP upload spreadsheet → auto reload + toast.
3. Dirty canvas; MCP upload spreadsheet → banner; Save → 409 path; test Load latest / View diff / Overwrite.
4. Dirty canvas; Run → save conflict aborts the run.
5. Watch AI on; MCP submits rev 1 then rev 2 → overlay updates, changed nodes pulse; approve → mode exits, real graph reloads.
6. Kill and restart backend → indicator gray then green, state resyncs.

**Verification per AGENTS.md:** `npm run build && npm run typecheck && npm run test`; Docker rebuild and smoke `/api/health`, `/mcp`, `/api/events/stream`, `http://localhost:4000`.

## 10. Documentation

- `docs/wiki/architecture/api-and-mcp-reference.md`: `/api/events/stream`, event types, `PUT` `expectedRevision`/`force`/409.
- `docs/wiki/architecture/database-and-storage.md`: `workflows.revision` and bump rules.
- `docs/wiki/architecture/frontend-canvas-and-ux.md`: live sync, conflict banner, Watch AI.
- `docs/wiki/decisions/adr-log.md`: ADR for thin-event SSE + revision-based optimistic concurrency.
- `docs/wiki/log.md`: entry.

## 11. Files Touched (summary)

New: `apps/backend/src/services/workflowEvents.ts`, `apps/backend/src/routes/events.ts`, `packages/shared/src/liveSync.ts`, `packages/shared/src/diffOverlay.ts`, `apps/frontend/src/hooks/useWorkflowLiveSync.ts`, `apps/frontend/src/hooks/useWatchAiMode.ts`, `apps/frontend/src/components/RemoteChangeBanner.tsx`.

Modified: `packages/shared/src/types.ts`, `packages/shared/src/index.ts`, `apps/backend/src/db/schema.ts`, `apps/backend/src/db/index.ts`, `apps/backend/src/server.ts`, `apps/backend/src/routes/workflows.ts`, `apps/backend/src/routes/mcp.ts`, `apps/backend/src/routes/projects.ts`, `apps/backend/src/services/draftReviewService.ts`, `apps/backend/src/services/nodeCommentService.ts`, `apps/backend/src/services/versionService.ts`, `apps/frontend/src/api/client.ts`, `apps/frontend/src/App.tsx`, `apps/frontend/src/components/WorkflowNodeCard.tsx`, `apps/frontend/src/components/ReviewChangesModal.tsx`, wiki pages above.
