---
title: LLM Wiki Activity Log
type: meta
updated: 2026-11-25
---

# Wiki Activity Log

Append-only chronological log of wiki creation, code-to-wiki ingests, architectural decisions, and lint passes.

---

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
