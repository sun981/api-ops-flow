# Bulk-Run Peak RAM, Stages 2–3 Plan (Issue #8)

> **For agentic workers:** Read this whole page before writing code. Stage 1 is done and committed on branch `perf/bulk-ram-8`. Start from that branch: it is stacked on the unmerged `refactor/executor-pr3-22` → `pr4-23` → `pr5-24` branches, so `main` does not have this code yet. Each stage below asks the user for a decision first. Do not skip those questions.

**Goal:** Reduce what still grows with row count during a bulk run after Stage 1: the `allItemLogs` array, the loop's `collectedResults`, buffered `item:logged` events, and the export step's transient peak. Keep `retry_failed`, `resume_incomplete`, in-place pause/resume (#5) and every export column identical.

**Out of scope:** Issue #25 (#10 PR 6, `loopRunner.ts`). It moves the same loop code, so it must wait until this work is merged. Do not do both at once.

## Where things stand (measured 2026-12-08)

Benchmark: `apps/backend/scripts/bench-bulk-ram.mjs`. It runs against the built backend, so run `npm run build` first, and it requires `--expose-gc`. Run it from `apps/backend`:

```
node --expose-gc scripts/bench-bulk-ram.mjs . 20000 execution_logs label
node --expose-gc scripts/bench-bulk-ram.mjs . 20000 upstream_items label
BENCH_NO_EXPORT=1 node --expose-gc scripts/bench-bulk-ram.mjs . 20000 auto label
```

All figures are for 20,000 rows: Excel → Loop (concurrency 5) → HTTP → Merge → Export. The mock API answers in 0 ms, and heap is measured after `gc()`.

| | Baseline (after #9) | After Stage 1 |
|---|---|---|
| Idle heap | 37 MB | 37 MB |
| Peak heap during loop | 94 MB | 77 MB |
| Peak heap during export, `execution_logs` | 95 MB | not re-measured |
| Peak heap during export, `upstream_items` | **138 MB** | not re-measured |
| Heap right after finish | 87 MB | 70 MB |
| RSS | ~307 MB | ~301 MB |

Facts that shape the design:

- **The holders share objects.** Disabling `allItemLogs`, `collectedResults` or buffered `item:logged` one at a time saved only 0.4–3.8 MB each. Disabling all three plus the step/progress events gave a floor of about 49 MB peak heap with no export. You only see a drop when no holder is left referencing the item objects.
- **RSS barely moves.** It is about 215–230 MB of fixed cost for Node, V8 and SQLite. The floor is still about 288 MB RSS, so heap is the number to report and RSS is secondary.
- **The 250 ms sampler cannot see a synchronous export.** To measure export heap, temporarily add a probe in `dist/services/excelService.js` that runs `global.gc()` and then sets `globalThis.__expPeak = Math.max(...)`. Put it after the rows are built in `generateExportReport` and after `buildExportTablesFromItems` in `generateDataExport`. The benchmark reports it as `exportPeakHeapMB`. Rebuild afterwards to remove the probe.
- **`exportHash` is the parity check.** It is a hash of the export with volatile columns removed (ids, durations, timestamps, `requestUrl`, `steps`) and rows sorted. It is stable across runs. Pre-change 3,000-row hashes were `upstream_items=aa1622d6101cc1ce` and `execution_logs=e768ebbc218bc375`. Recompute baselines on your starting commit before changing anything.

## Code map (branch `perf/bulk-ram-8`)

- `apps/backend/src/engine/executor.ts`:
  - `allItemLogs` is declared at ~333. It is pushed right after every `insertItemLog`: in the loop at ~1727, and for top-level HTTP/DB/custom nodes at ~2411, ~2587 and ~2658.
  - `collectedResults` is declared at ~549. In-place retry replaces the entry by `itemIndex` at ~1729–1741, and the loop returns it as `items` at ~1997.
  - `runCtx.allItemLogs` is set at ~2019.
  - Code nodes receive `nodes: nodeOutputs`, i.e. every node output, at ~2453. The same happens in `nodes/transformNodes.ts` ~432.
- `apps/backend/src/engine/nodes/exportExcelNode.ts`:
  - `auto` mode picks `execution_logs` when `allItemLogs.length > 0` (~70) and exports `allItemLogs` (~127).
  - `upstream_items` mode hydrates an externalized loop output from the DB (`hydrateLoopOutputIfExternalized`).
- `apps/backend/src/engine/executionStore.ts`:
  - `listExecutionItemLogRowsByExecutionIds` (~593) has **no `ORDER BY`**. Its row order follows whichever index SQLite picks.
  - `buildReconstructedLoopItemsFromRows` (~415), `reconstructLoopItemsFromItemLogs` (~445) and `hydrateLoopOutputIfExternalized` (~487) come from #9.
- `apps/backend/src/services/excelService.ts`:
  - `generateExportReport` (~184) takes an array and needs every row's `originalRow` keys before it writes the header.
  - `generateDataExport` (~437) calls `buildExportTablesFromItems` (~454), which builds every sheet in memory.
- `packages/shared/src/nodeOutputCompaction.ts`: `compactLoopOutputForStorage` keeps a 20-item preview and `_totalItems`.
- `apps/backend/src/engine/runRegistry.ts` (Stage 1): `eventSeqs`, `compactReplayBuffer`, `REPLAY_NODE_STEP_LIMIT`.
- Frontend:
  - `apps/frontend/src/App.tsx`: `item:logged` builds `liveItems` at ~2677, dry-run items at ~3097, and `pushTrace` keeps 500 entries at ~2548.
  - `apps/frontend/src/api/client.ts` resumes with `?after=<last id>` at ~42.

## Stage 2: stop holding item logs and loop items in memory

### Decision to ask the user first

**Export row order changes.** With concurrency above 1:
- Today `upstream_items` exports rows in completion order, because `collectedResults` is filled as items finish.
- Rows rebuilt from `execution_item_logs` come back in `itemIndex` order.

Options:
- **(a)** Accept `itemIndex` order, which matches the source sheet.
- **(b)** Keep completion order by sorting rebuilt rows by insertion order (`rowid`).

Also ask whether a run that is patched mid-run (`patch_execution_item`) should export the patched values. Reading from the DB does that; today's in-memory array does not.

### Tasks

1. **Ordered, paged item-log reads.**
   - Add an executionStore query for one execution's item logs with an explicit `ORDER BY rowid`, read in pages (for example `LIMIT 1000` by rowid cursor).
   - Do not change `listExecutionItemLogRowsByExecutionIds` callers.
   - Test the order with nested loops and in-place retries: duplicate `itemIndex` rows must keep insertion order.
2. **Remove `allItemLogs`.**
   - Replace it in `EngineRunContext` with a live counter, e.g. `itemLogStats: { count: number }`, which `auto` mode needs.
   - `execution_logs` export reads pages from the DB.
   - Make `generateExportReport` take an async row source and work in two passes over pages: union the `originalRow` columns first, then write the rows. Use a streaming XLSX writer (ExcelJS `stream.xlsx.WorkbookWriter`) and stream the CSV.
   - Keep the same sort as today, `itemIndex` then stable insertion order.
   - The fallback that filters upstream items that look like `ExecutionItemLog` (~127) must still work when the run has no item logs.
3. **Do not accumulate `collectedResults` when nothing needs it.**
   - Scope: `full` mode and depth-0 loops only. Keep today's behavior for `retry_failed`, `resume_incomplete`, `run_to_node`, `test_first_row`, `dry_run` and nested loops.
   - A loop "needs" in-memory items if any of these is true:
     - a top-level node other than `export_excel` is reachable from the loop's `done` output;
     - any top-level node ordered after the loop has config JSON that mentions the loop's id, label or `#N`;
     - any top-level `code` or `custom_node` runs after the loop, because it gets all of `nodeOutputs`.
   - When the loop is not needed: keep only the first `LOOP_PREVIEW_ITEMS_LIMIT` items plus counters. At loop end, build the same `ExternalizedLoopOutput` that `compactLoopOutputForStorage` would build, and use it as the in-memory output. `export_excel` already hydrates it.
   - In-place retry replaces by `itemIndex` today, so the preview slice must apply the same replacement.
   - Test that this output equals `compactLoopOutputForStorage(fullOutput)` on the same run, and that hydrating it gives the same items as the accumulate path (after the order decision above).
4. **Measure.** Expect loop-phase peak heap to approach ~50–60 MB with no export or with `execution_logs` export. The `upstream_items` export peak (138 MB) stays until step 5.
5. **Optional, ask the user first:** make `buildExportTablesFromItems` / `generateDataExport` stream for the common case (no array explode / multi-sheet). The multi-sheet and array modes need all parent keys first, so they may have to stay in memory.

## Stage 3: slim `item:logged` in the replay buffer

This changes the SSE contract, so ask the user first.

1. Store a slim item in the replay buffer: id, itemIndex, loopNodeId, status, httpStatus, errorMessage and durationMs. Live listeners still get the full item. Mark slim items, e.g. `item._slim: true`.
2. Frontend: when a replayed item is slim, load full items from `GET /api/executions/:id/items` (already paged, #7) for the item table and detail view. Check:
   - the dry-run panel (~3097), which needs request/response bodies;
   - the item detail drawer.
3. Measure the heap right after the run (30 s window), and check that a reconnect mid-run shows every item with full detail.

## Acceptance for each stage

- `npm run build && npm run typecheck && npm run test` passes.
- The benchmark at 3,000 and 20,000 rows, in both export modes, gives identical `exportHash` to the baseline, apart from the row-order decision if the user chose to change it.
- New regression tests cover:
  - `retry_failed` / `resume_incomplete` export parity (#9 tests already cover part of this);
  - in-place pause/resume retry;
  - SSE reconnect mid-run receiving every item.
- Docker smoke test (`docker compose up -d --build`, then `/api/health`, `/mcp`, `http://localhost:4000`). This has not been run for #10 PR 3–5 or #8 Stage 1 because Docker Desktop was off. Run it once for all of them before merging.
- Update `docs/wiki/concepts/execution-and-nested-loops.md`, `decisions/adr-log.md` (next ADR after 019) and `log.md`.
