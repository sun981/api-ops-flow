---
title: LLM Wiki Activity Log
type: meta
updated: 2026-11-25
---

# Wiki Activity Log

Append-only chronological log of wiki creation, code-to-wiki ingests, architectural decisions, and lint passes.

---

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
