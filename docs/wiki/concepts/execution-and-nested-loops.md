---
title: Execution Engine & Nested Loops
type: concept
updated: 2026-12-08
source_files:
  - apps/backend/src/engine/executor.ts
  - apps/backend/src/engine/runRegistry.ts
  - apps/backend/src/engine/graphPlanner.ts
  - apps/backend/src/engine/executionStore.ts
  - apps/backend/src/engine/prodGuardrails.ts
  - apps/backend/src/engine/engineUtils.ts
  - apps/backend/src/engine/nodes/httpNode.ts
  - apps/backend/src/engine/nodes/dbNode.ts
  - apps/backend/src/engine/compositeRunner.ts
  - apps/backend/src/engine/runtimeContext.ts
  - apps/backend/src/engine/nodes/transformNodes.ts
  - apps/backend/src/engine/nodes/exportExcelNode.ts
  - apps/backend/src/services/dbDriverService.ts
  - packages/shared/src/loopScope.ts
  - packages/shared/src/conditionEvaluator.ts
  - apps/backend/src/routes/executions.ts
---

# Execution Engine & Nested Loops

Execution Engine อยู่ที่ `apps/backend/src/engine/` ทำงานแบบ Asynchronous background run พร้อมส่งสถานะสดผ่าน Server-Sent Events (SSE) และบันทึกลง SQLite ถาวรทุกขั้น โดยแยกออกเป็นโมดูลย่อยแบบ acyclic (ทุก public API re-export ผ่าน `executor.ts` เพื่อความเข้ากันได้ 100%):

| Module | Responsibility |
| :--- | :--- |
| `apps/backend/src/engine/executor.ts` | Orchestrator หลัก (`startWorkflowExecution`, `executeGraphAsync`, `executeLoopRecursive`, `resumePausedExecution`, `waitForExecutionProgress`) และ re-export public API ทั้งหมด |
| `apps/backend/src/engine/runRegistry.ts` | `RunRegistry` class + singleton `runRegistry`, `ActiveRunHandle`, global SSE upsert throttling, pause/resume/stop control, และ 30s replay buffer release / 5m finished task retention timers |
| `apps/backend/src/engine/graphPlanner.ts` | Pure DAG planning & traversal (`extractExecutableGraph`, `getUpstreamAncestors`, `topologicalOrder`, `buildDuplicateLabelHelper`, `getActiveRiskNodeIds`, `partitionIncomingEdges`, `planWorkflowExecutionGraph`, `planLoopBodyGraph`, `planCompositeSubGraph`, `loopNeedsInMemoryItems` [#8 Stage 2: ตัดสินว่า depth-0 loop ต้องเก็บ `items` เต็มในหน่วยความจำหรือไม่]) |
| `apps/backend/src/engine/prodGuardrails.ts` | PROD guardrails: `ProdRiskAction`, `inspectProdRisk`, `inspectProdRiskDeep` (สแกน mutating HTTP/DB ลึกเข้าไปใน Composite `subGraph`), `assertCustomNodesApprovedRecursive` |
| `apps/backend/src/engine/engineUtils.ts` | Pure helpers: `setNestedPathValue`, `applySetFields`, `summarizeDataPreview`, `makePreview`, `sleep` (abortable), `getLoopCompactionOptionsFromEnv`, `buildNodeCompletedSseOutput`, `extractArrayFromOutput` |
| `apps/backend/src/engine/nodes/httpNode.ts` | `executeHttpRequestNode` — headers/query, JSON/mapped/multipart body, dry-run preview, audit header masking, Smart Retry + backoff |
| `apps/backend/src/engine/nodes/dbNode.ts` | `DbOperationExecOutput`, `executeDbOperationNode` (PROD mutation defense-in-depth, dry-run), `dbOutToStepLog` |
| `apps/backend/src/engine/compositeRunner.ts` | `MAX_COMPONENT_DEPTH` (6), `CompositeComponentExecResult`, `executeCompositeComponentNode` (รัน `subGraph` ของ Composite ทีละ item พร้อม named ports, branch pruning, nested recursion + cycle detection), `testCompositeCustomNode` (บันทึก `lastTestOutputJson`) |
| `apps/backend/src/engine/runtimeContext.ts` | `EngineRunContext` (สถานะระดับ run ที่ handler อ่าน: `ctx`, `graph`, `summary`, `signal`, `webhookPayload`, `nodeOutputs`, `nodeOriginalRows`, `itemLogStats` (จำนวน item log ของ run นี้ — ตัว log อยู่ใน SQLite ตั้งแต่ #8 Stage 2), `nodeById`, `topLevelEdges`, `disabledTopEdgeIds` — เป็น object เดียวกับของ orchestrator), `CollectionCarry`, `TopLevelNodeInput`, `TopLevelNodeResult` |
| `apps/backend/src/engine/nodes/transformNodes.ts` | `runTopLevelTransformNode` + `TOP_LEVEL_TRANSFORM_NODE_TYPES`: handler ระดับบนสุดของ `excel_input`, `manual_form`, `field_mapper`, `sql_query`, `code`, `if_condition`, `switch`, `set_fields`, `wait`, `merge`, `component_input`, `component_output` |
| `apps/backend/src/engine/nodes/exportExcelNode.ts` | `runExportExcelNode`: `export_excel` ทั้งโหมด `upstream_items` (hydrate loop output ที่ externalized เฉพาะเมื่อใช้จริง) และ `execution_logs` (อ่าน item log ของ run นี้จาก SQLite ทีละหน้าผ่าน `iterateExecutionItemLogPages` แล้วเขียนแบบ streaming ด้วย `generateExportReport`, #8 Stage 2) |
| `apps/backend/src/engine/executionStore.ts` | SQLite persistence & history queries (`insertExecutionRecord`, `updateExecutionRecord`, `insertNodeRun`, `updateNodeRun`, `insertItemLog`, `listExecutions`, `getExecutionDetail` [รองรับ `outputs: 'full'\|'capped'\|'none'`], `getExecutionNodeOutput`, `reconstructLoopItemsFromItemLogs`, `hydrateLoopOutputIfExternalized`, `iterateExecutionItemLogPages` [#8 Stage 2: อ่านทุก attempt ของ execution ทีละ 1,000 แถว เรียง `item_index` แล้ว `rowid`], `iterateLoopItemPages` [#8 step 5: attempt ล่าสุดต่อ `item_index` ของ loop เดียว พร้อม `extra`, ทีละหน้า], `listExecutionItemLogs`, `getExecutionFailureSummary`, retry/resume ancestor loaders และ row serializers) |

---

## 1. Execution Modes

| Mode | Trigger | Behavior |
| :--- | :--- | :--- |
| `full` | ปุ่ม **Run (ENV)** | รันทั้งกราฟตาม Topological order พร้อมวน Loop ทุกแถวและสร้างไฟล์ Export ถ้ามีโหนด `export_excel` |
| `run_to_node` | ปุ่ม **Run here** บนการ์ดโหนดหรือ Inspector / MCP `run_workflow_dev` | คำนวณ `getUpstreamAncestors(graph, targetNodeId)` แล้วรันเฉพาะโหนดต้นน้ำจนถึง `targetNodeId` — **ถ้า `targetNodeId` อยู่ใน Loop จะรันเฉพาะ Row 1 และหยุดที่ `targetNodeId` โดยไม่ยิงโหนดถัดไป** |
| `test_first_row` | ปุ่ม **Test Row 1** | รันทั้งกราฟแต่ตัด Loop ชั้นนอกสุดเหลือ `entries.slice(0, 1)` เพื่อยืนยัน `200/201` ก่อนยิงชุดใหญ่ |
| `retry_failed` | ปุ่ม **Retry Failed** ใน Execution Drawer / Audit Logs / MCP | บังคับระบุ `parentExecutionId` ที่อยู่ workflow เดียวกัน; ดึงเฉพาะแถวที่ `status = 'failed'` (ยึด attempt ล่าสุดของแต่ละ `itemIndex`) ที่ `loopNodeId` ตรงกับลูปนั้นจริง, ข้าม top-level HTTP/DB/Composite ที่ไม่ได้ fail โดย replay output เดิม, และ **Step-Level Replay ภายในแถวของ Loop** — โหนด HTTP/DB ที่สำเร็จไปแล้วก่อน step แรกที่พัง (จาก `stepsJson`, ยกเว้น `dry_run`) จะถูก replay output เดิมแทนการยิงซ้ำ (กัน `POST` ซ้ำเมื่อ `PUT` ถัดไปพัง) ขณะที่โหนดแปลงข้อมูล (`set_fields`/`field_mapper`/`code`) รันใหม่ด้วย `loop.item` ที่แก้แล้ว |
| `dry_run` | ปุ่ม **Dry-Run** บน Toolbar / MCP | รันทุกโหนดและ resolve URL/Headers/Body ทั้งหมด **โดยไม่ยิง HTTP จริง** (`httpStatus = 0`, ผ่านได้บน `PROD` โดยไม่ต้อง `confirmProd`) เพื่อตรวจความถูกต้องก่อนยิงจริง |
| `resume_incomplete` | ปุ่ม **Resume Remaining** ใน Execution Drawer / Audit Logs / MCP `run_workflow_dev` | บังคับระบุ `parentExecutionId` ที่อยู่ workflow เดียวกัน; ไล่ ancestor chain ทั้งหมด (`parent → grandparent → ...`) ข้าม `itemIndex` ที่ `status = 'success'` สำหรับ `loopNodeId` นั้น (`skippedCount += N`), ใช้ payload ที่ถูก patch ไว้ใน `execution_item_patches` (ถ้ามี), ทำ Step-Level Replay ให้แถวที่เคยพังกลางทาง และ replay top-level HTTP/DB/Composite ที่สำเร็จแล้ว |

---

## 2. Shared Loop Scope Analyzer (`packages/shared/src/loopScope.ts`)

Backend (`executor.ts`), Frontend Canvas (`LoopBoundaryLayer.tsx`), Auto-Layout (`graphLayout.ts`) และ Upstream Variable Picker (`upstreamContext.ts`) ใช้ `analyzeLoopScopes()` ตัวเดียวกันเพื่อให้กรอบที่เห็นบนหน้าจอตรงกับการรันจริง 100%:

- **`findLoopDoneNodeIds(edges, loopId)`:** เดิน BFS จาก handle `done` เพื่อแยกโหนดปลายน้ำหลังจบลูป
- **`findLoopBodyNodeIds(edges, loopId)`:** เดิน BFS จาก handle ที่ไม่ใช่ `done` (`item`) โดยหยุดเมื่อชน `done` branch หรือย้อนกลับเข้า `loopId`
- **Nesting Hierarchy (สูงสุด `MAX_LOOP_DEPTH = 4`):**
  - หา `parentLoopId` จาก loop ที่ `bodySet` เล็กที่สุดที่ครอบ loop นี้อยู่
  - คำนวณ `directBodyNodeIds` (ตัดโหนดที่เป็น body ของ child loop ออก เพื่อไม่ให้ outer loop รันซ้ำ)
  - กัก `doneNodeIds` ของ inner loop ให้อยู่ภายใน `parentBody` เสมอ
  - กำหนด `colorIndex` (`0..3`: Amber → Fuchsia → Cyan → Violet) ให้สีไม่ซ้ำกับ parent loop

---

## 3. Graph Execution Lifecycle

```mermaid
flowchart TD
    S["startWorkflowExecution()"] --> G1{"env === 'PROD'?"}
    G1 -- Yes --> G2["Check reviewStatus === 'approved'\n(workflow + all custom_nodes)"]
    G2 --> G3["Check confirmProd === true\nfor POST/PUT/PATCH/DELETE (else 409)"]
    G1 -- No --> INS["Insert executions row (running)\nCreate RunRegistry handle"]
    G3 --> INS
    INS --> BG["executeGraphAsync() (background)"]
    BG --> TOP["Top-level topologicalOrder\n(excludes allLoopBodyNodeIds)"]
    TOP --> LOOP["Loop node → executeLoopRecursive()"]
    LOOP --> WORKERS["Concurrency 1..20 + delayMs\n+ stopOnConsecutiveErrors breaker"]
    WORKERS --> PERSIST["Persist per-node lastOutput to execution_node_runs\n& item log to execution_item_logs"]
    PERSIST --> FIN["Emit execution:finished\nUpdate executions summary"]
```

### Key Runtime Behaviors
- **Transitive Branch Pruning & Collection Flow Passthrough (`if_condition` / `switch` / `wait`):** เมื่อ `If` หรือ `Switch` เลือกขาที่ตรงเงื่อนไข จะปิด edge ขาอื่นๆ ทั้งหมดและข้ามทุกโหนดปลายน้ำที่ทุก incoming edge ถูกปิด/ข้ามไปแล้ว พร้อมส่งต่อทั้ง `{{input}}` (`topFlowOutputs`/`iterFlowOutputs`) และ collection array (`topCollectionOutputs`/`iterCollectionOutputs`) ให้โหนด `Loop` ที่ต่อจาก `If`/`Switch`/`Wait` (ทั้ง top-level และ nested) ได้จำนวนแถวครบถ้วน
- **Per-Item Error Isolation & Concurrency Worker Safety:** ทุกโหนดใน loop body ถูกหุ้ม `try/catch` ต่อแถว (ไม่หยุดทั้งลูปโดยไม่มี item log) และโหนดที่ไม่รองรับใน loop body (`export_excel`, `excel_input`, `component_input`, `component_output`) หรือใน composite (`loop`, `export_excel`, `excel_input`) จะ fail พร้อม error ชัดเจน; ในโหมด `concurrency > 1` ใช้ `Promise.allSettled` + `abortController.abort()` เมื่อเกิด fatal worker error เพื่อกัน zombie workers
- **Depth-0 Execution Counters & Clean Stop Semantics:** `summary.totalItems`/`successCount`/`failedCount` นับเฉพาะระดับ `depth === 0` (ไม่บวกซ้ำจาก nested loop); เมื่อกด Stop กลางแถว (เช่น ระหว่าง `Wait` หรือกลาง HTTP/DB/Composite) แถวนั้นถูกบันทึกด้วย `status = 'stopped'` (ไม่นับเป็น `success` หรือ `failed`) เพื่อให้ `resume_incomplete` รันแถวนั้นใหม่ได้โดยไม่หายหรือยิงซ้ำ
- **Mute (`data.disabled`) & Pin Sample Data (`data.pinnedOutput`):** โหนดที่ถูก Mute จะข้ามการทำงานและส่ง `input` ผ่านไปโหนดถัดไปโดยไม่ตัดเส้น; โหนดที่มี `pinnedOutput` จะใช้ข้อมูลที่ Pin ไว้แทนการยิงจริงบน `DEV`/`UAT` (และถูกเพิกเฉยอัตโนมัติบน `PROD` เพื่อความปลอดภัย)
- **Smart HTTP Retry (`executeHttpRequestNode`):** Retry เฉพาะความผิดพลาดชั่วคราว (`status === null`, `429`, หรือ `5xx`) พร้อม exponential backoff + jitter และเคารพ header `Retry-After` (ไม่ retry `400`/`401`/`403`/`404`/`422`)
- **Multi-Step Audit Timeline (`steps_json`):** ภายใน Loop หรือ Composite Component ที่ยิงหลาย HTTP/DB ต่อเนื่อง (`A → B → C`) เอนจินจะบันทึกทุก step ลงใน `itemLog.steps[]` (พร้อม `maskedHeaders`, `requestBody`, `responseBody`, `sql`, `dbDialect`, `dbOperation`, `dbTable`, `affectedRows`, `componentPath`, `durationMs` แยกแต่ละ step) เพื่อดูเป็น Step Timeline ใน `ExecutionDrawer` และ `AuditLogsPage`
- **Database Operation (`executeDbOperationNode` & Raw SQL Binding):** รัน Parameterized SQL ผ่าน `dbDriverService.ts` รองรับ 4 dialects (`postgres`/`mysql`/`sqlite`/`mssql`) โดยแปลงทั้ง `:paramName` และ `{{...}}` (ทั้งแบบมีและไม่มี `'...'` ครอบ) เป็น bound parameter เสมอ (`$1`/`?`/`@p0`) ป้องกัน syntax error จาก `'` และ SQL injection; ในโหมด `dry_run` จะคืน SQL และ bound params ที่สร้างไว้จริงโดยไม่เชื่อมหรือแก้ไขฐานข้อมูล
- **ComfyUI-Style Composite Components (`executeCompositeComponentNode`):** รัน `subGraph` ของ `custom_node` (`kind === 'composite'`) แบบ recursive (จำกัดความลึกสูงสุด `MAX_COMPONENT_DEPTH = 6` + cycle guard), แยกข้อมูลขาเข้าตาม `targetHandle` (`ports.*`) และ `params.*`, เปิดเฉพาะ Output Port (`activePorts`) ที่รันไปถึง `component_output` พร้อมปิด edge ขาออกอื่นอัตโนมัติ (multi-port branch pruning) และส่งต่อ flow output เฉพาะของแต่ละขา (`nodeId::portId`)
- **Deep PROD Safety Guard (`inspectProdRiskDeep` & `assertCustomNodesApprovedRecursive`):** สแกนลึกเข้าไปใน `subGraph` ของ Composite Component ทุกชั้น เพื่อบังคับทั้ง Human Approval (`HTTP 400`) และ PROD Confirmation (`HTTP 409`) สำหรับทุก mutating HTTP (`POST`/`PUT`/`PATCH`/`DELETE`) และ mutating DB (`INSERT`/`UPDATE`/`DELETE`/mutating `RAW SQL`)
- **Per-Node Output Persistence inside Loops:** `nestedNodeStats` เก็บ `{ count, failed, lastOutput }` แยกอิสระต่อทุก `bNode.id` เมื่อจบลูประดับ `depth === 0` จะบันทึกและส่ง `node:completed` ด้วย `lastOutput` จริงของแต่ละโหนด
- **Externalized Bulk Loop `output_json` & Merge `extra_json` (`nodeOutputCompaction.ts`, `executionStore.ts`):** ทุก item ที่รันใน Loop จะบันทึก Merge `extra` ลง `execution_item_logs.extra_json` เสมอ (ไม่ว่าลูปจะเล็กหรือใหญ่); สำหรับ depth-0 `loop` ที่ `items.length > 50` หรือขนาดเกิน `64 KB` (ปรับผ่าน `API_OPS_LOOP_INLINE_ITEMS_LIMIT` / `API_OPS_LOOP_INLINE_MAX_BYTES`) เอนจินบันทึกเฉพาะ summary + preview slice (≤20 แถว, ≤24 KB) พร้อม marker `_itemsExternalized: true` (`_executionId`, `_loopNodeId`, `_totalItems`) ลง `execution_node_runs.output_json` (ลดขนาด 20k แถวจาก ~45–60 MB เหลือ ~23 KB) — ตอน `retry_failed`/`resume_incomplete` (รวมกรณี replay loop ที่มี 0 แถวต้องรันใหม่), `export_excel` fallback, และ `GET /api/executions/:id/node-runs/:nodeId/output` จะ reconstruct `items` เต็มพร้อม `extra` กลับจาก `execution_item_logs` ตามลำดับ `(item_index, created_at)` โดยยังรองรับ execution เก่าที่เก็บ inline เต็มและ `extra_json IS NULL` แบบ 100% backward compatible
- **Item logs & loop items stay in SQLite (Issue #8 Stage 2, ADR-020):**
  - **ไม่มี `allItemLogs` อีกแล้ว:** engine นับเพียง `itemLogStats.count`; `export_excel` โหมด `execution_logs` อ่าน log ของ run นี้จาก SQLite ทีละหน้า (`iterateExecutionItemLogPages`, keyset บน `idx_item_logs_execution`, ทุก attempt รวม nested loop และ top-level HTTP/DB/custom, เรียง `item_index` แล้วลำดับที่ insert) แล้ว `generateExportReport` เขียน 2 รอบ (รอบแรกรวมคอลัมน์ `originalRow`, รอบสองเขียนแถวผ่าน file handle สำหรับ CSV หรือ ExcelJS `WorkbookWriter` สำหรับ XLSX) ไฟล์ที่ได้เหมือนเดิมทุกไบต์ (CSV) / ทุกเซลล์และสไตล์ (XLSX); ถ้า run ไม่มี item log เลยจะ fallback ไปใช้ upstream items ที่หน้าตาเป็น item log เหมือนเดิม
  - **Lean depth-0 loop:** ในโหมด `full` ถ้า `loopNeedsInMemoryItems()` ตอบ `false` (ไม่มีโหนดอื่นนอกจาก `export_excel` ที่ไปถึงได้จาก loop, ไม่มี `code`/`custom_node` ที่รันหลัง loop, และไม่มีโหนดที่รันหลัง loop — รวม body ของ loop ถัดไป — อ้างถึง id / label / `#N` ของ loop ใน config; แถวข้อมูลของ `excel_input` ไม่นับ) loop จะเก็บเพียง head ที่ itemIndex ต่ำสุด `max(API_OPS_LOOP_INLINE_ITEMS_LIMIT, 20)` แถว + ตัวนับ แล้วส่ง output แบบ externalized ที่สร้างด้วย `buildExternalizedLoopOutput()` (ตัวเดียวกับที่ `compactLoopOutputForStorage` ใช้ จึงได้ object เดียวกันทุกไบต์) ให้ downstream — `export_excel` hydrate จาก `execution_item_logs`; ลูปที่เล็กกว่า inline limit ยังได้ `items` เต็มเหมือนเดิม; preview / SSE `dataPreview` คำนวณจาก list แบบ sparse ที่ยาวเท่าจำนวนจริง จึงตรงกับลูปที่เก็บ items เต็ม; โหมดอื่น (`retry_failed`, `resume_incomplete`, `run_to_node`, `test_first_row`, `dry_run`) และ nested loop ยังเก็บ items เต็มในหน่วยความจำ
  - **ลำดับแถว:** `items` ของ depth-0 loop เรียงตาม `itemIndex` (stable) ทุกโหมด แม้ `concurrency > 1` ทำให้แถวจบไม่ตามลำดับ — ตรงกับลำดับที่ hydrate จาก DB และกับแผ่นต้นทาง (เดิมเป็นลำดับที่จบ)
  - **ค่าที่ถูก patch ระหว่างรัน:** export ที่อ่านจาก SQLite (`execution_logs` ทุกกรณี และ `upstream_items` จาก lean loop) แสดงค่าที่ patch แล้ว เพราะ `patch_execution_item` เขียนทับ `mapped_payload_json` / `original_row_json` ในแถวนั้น; แถวที่ retry in-place ได้ค่าที่ patch ทั้งสองทาง แต่ loop ที่ยังเก็บ items ในหน่วยความจำจะแสดงค่าก่อน patch สำหรับแถวที่ patch แล้ว *ไม่ได้* retry
  - **Streaming flat `upstream_items` export (ADR-021):** ถ้า source ของ `export_excel` (โหมด `upstream_items`, ไม่ใช่ `dry_run` / `test_first_row`) เป็น loop output แบบ externalized และ array mode ที่ใช้จริงเป็น `json` หรือ `delimiter` (รวม `csv` + `multi_sheet` ที่ fallback เป็น `json`) จะไม่ hydrate items แต่ `generateFlatDataExportFromPages()` อ่าน `iterateLoopItemPages()` (attempt ล่าสุดต่อ `item_index` พร้อม Merge `extra`, หน้าละ 1,000 แถว) 3 รอบ: scan ชนิด field, รวมคอลัมน์, เขียนแถว; ตรรกะตารางแบบ flat อยู่ใน `exportTables.ts` (`createFlatExportScanner`, `buildFlatExportRow`) ที่ `buildExportTablesFromItems` ใช้ร่วมกัน; `multi_sheet` (ค่าเริ่มต้นของ XLSX), `explode` และ `csv_zip` ยัง hydrate ในหน่วยความจำ; XLSX แบบ streaming เขียน string แบบ inline ทำให้เซลล์ string ว่างอ่านกลับได้ `null` (ใน Excel เป็นเซลล์ว่างเหมือนเดิม)
- **In-Place `pauseOnError` & Resume (`status: 'paused'`):** เมื่อเปิด `pauseOnError: true` (พร้อม `pauseAfterFailures`, ค่าเริ่มต้น `1`) และมีแถว fail ถึงเกณฑ์ใน depth-0 loop เอนจินจะรอให้ worker ที่กำลังทำงานอยู่จบแถวปัจจุบันก่อนแล้วเปลี่ยนสถานะงานเป็น `paused` พร้อมส่ง SSE `execution:paused` — ผู้ใช้หรือ AI Agent สามารถดูสรุป error, patch payload แถวที่ fail แล้วสั่ง Resume (`POST /api/executions/:id/resume` หรือ MCP `resume_execution`) เพื่อรันซ้ำเฉพาะแถวที่เพิ่งแก้ (พร้อม step-level replay กัน `POST` ซ้ำ และเก็บ attempt เดิมไว้ใน Permanent Audit Log) แล้วรันแถวที่เหลือต่อใน execution เดิมได้ทันที (กด Stop ระหว่าง paused จะปลุก waiter และจบเป็น `stopped` ทันที)
- **Cancellation (`AbortController`), Circuit Breaker & Notifications:** `POST /api/executions/:id/stop` สั่ง abort ทันที; `stopOnConsecutiveErrors` หยุดลูปเมื่อ fail ต่อเนื่องครบกำหนด; เมื่อจบการรัน `sendExecutionNotification()` ส่งแจ้งเตือนไปยัง Slack/MS Teams/LINE/Generic Webhook ตาม `notify_on` (`errors_only` / `always`)

---

## 4. Real-Time SSE Event Contract (`GET /api/executions/:id/stream`)

`RunRegistry` (`apps/backend/src/engine/runRegistry.ts`, singleton re-exported จาก `executor.ts`) เก็บ event buffer (replay) ไว้ในหน่วยความจำระหว่างรัน และ **30 วินาทีหลังจบงาน** (`EVENTS_RELEASE_AFTER_FINISH_MS` — ครอบ reconnect backoff สูงสุด 10 วิ) จากนั้นทิ้ง buffer (`eventsReleased = true`) เพราะ buffer ถือ `item:logged` พร้อม request/response body ทุกแถว + node output เต็ม (~5 KB/แถว, 20k แถว ≈ 85 MB heap) — subscriber ที่มาหลังจากนั้นได้แค่ `execution:finished` (เป็น `ExecutionSummary` เสมอ ไม่ใช่ detail พร้อม itemLogs) แล้วโหลดรายละเอียดจาก DB เหมือนงานในอดีต; snapshot ของงานยังอยู่ในรายการ `recent` ของ Current Tasks 5 นาที (`FINISHED_TASK_RETENTION_MS`) ส่ง `id: <index>` พร้อม keep-alive heartbeat ทุก 25 วินาที และรองรับ `?after=<index>` / `Last-Event-ID` เพื่อให้ Frontend (`subscribeExecutionStream`) reconnect โดยตรวจสอบสถานะงานจริงกับ server ก่อนเสมอ (ไม่ตั้งสถานะว่าจบเมื่อ SSE หลุดกลางคัน):

**Replay buffer compaction & stable SSE ids (Issue #8, Stage 1):** ทุก event ได้เลขลำดับถาวร (`eventSeqs`, `nextEventSeq`) ซึ่งเป็น SSE `id:` และไม่ใช่ตำแหน่งใน buffer อีกต่อไป ระหว่างรัน `compactReplayBuffer()` จะเก็บเฉพาะ `loop:node_step` ล่าสุด `REPLAY_NODE_STEP_LIMIT` (`500`, เท่ากับจำนวน trace ที่ Live Node Trace แสดง) และ `loop:progress` ล่าสุดต่อ `loopNodeId` (บีบทุก `REPLAY_COMPACT_BATCH` = `1000` event) ส่วน event อื่นทั้งหมด (รวม `item:logged` ทุกแถว) ยังอยู่ครบตามลำดับเดิม `?after=<id>` / `Last-Event-ID` ใช้เลขลำดับนี้ จึงยัง resume ถูกต้องแม้ event เก่าถูกทิ้งไป และ listener ของ `handle.emitter` ได้ `(event, seq)` (20,000 แถว: buffer จาก 120,009 เหลือ ~20,511 event, peak heap 94 → 77 MB)

**Slim `item:logged` ใน replay buffer (Issue #8, Stage 3, ADR-022):** `RunRegistry.emit()` ส่ง `item:logged` พร้อม `ExecutionItemLog` เต็มให้ listener ที่ต่ออยู่ (SSE ที่ต่ออยู่ได้ item เต็มเหมือนเดิม) แต่เก็บลง buffer เป็น `SlimExecutionItemLog` (`toSlimExecutionItemLog`: `id`, `executionId`, `loopNodeId`, `itemIndex`, `status`, `httpMethod`, `httpStatus`, `errorMessage`, `durationMs`, `createdAt`, `_slim: true` — ไม่มี payload / headers / body / steps / extra) ดังนั้น client ที่ต่อหรือ reconnect กลางรัน (รวม `?after=` / `Last-Event-ID`) จะได้ item แบบ slim สำหรับทุกแถวที่ replay และต้องโหลด item เต็มจาก `GET /api/executions/:id/items` — engine insert ลง SQLite ก่อน emit เสมอ (ทุกโหมดรวม `dry_run`) จึงมีแถวให้โหลดแน่นอน; Frontend ใช้ `createItemLogBackfiller()` (`packages/shared/src/itemLogBackfill.ts`): สะสม id ของ slim item แล้ว (debounce 250 ms) อ่านหน้าทีละ 1,000 แถวจนเจอทุก id ที่ต้องการ แล้ว `mergeItemLogsById` (เรียง `itemIndex`, `createdAt`) ทั้งใน Execution Drawer และ Dry-run panel (ซึ่งรอ backfill เสร็จก่อนเลิก loading)

| Event `type` | Emitted When | Key Payload |
| :--- | :--- | :--- |
| `execution:started` | เริ่มรัน | `execution` summary |
| `node:started` | โหนด top-level เริ่มรัน | `nodeId`, `nodeType`, `nodeLabel` |
| `node:completed` | โหนด top-level หรือ body node (หลังจบ loop) เสร็จ | `nodeId`, `status`, `itemCount`, `outputPreview`, `output` (capped ≤ ~24 KB สำหรับโหนดใหญ่/externalized loop), `outputCapped`, `outputFullBytes`, `durationMs`, `error` |
| `loop:node_step` | ทุกโหนดย่อยใน Loop (ทั้ง `started` และ `completed`) | `loopNodeId`, `loopDepth`, `iterationPath` (`Row 1/4 › Sub 2/3`), `nodeId`, `phase`, `status`, `branch`, `durationMs`, `dataPreview` |
| `loop:progress` | จบแต่ละ iteration | `loopNodeId`, `completed`, `total`, `successCount`, `failedCount` |
| `item:logged` | บันทึก audit log 1 รายการ | `item`: live = `ExecutionItemLog` เต็ม (พร้อม `maskedHeaders`); replay จาก buffer = `SlimExecutionItemLog` (`_slim: true`, ไม่มี payload/body — โหลดเต็มจาก `GET /api/executions/:id/items`, #8 Stage 3) |
| `execution:paused` | หยุดชั่วคราวเมื่อ `pauseOnError` ทำงาน | `execution` summary (`status: 'paused'`), `reason` |
| `execution:resumed` | กด Resume งานที่ paused อยู่ | `execution` summary (`status: 'running'`), `retryFailed` |
| `execution:finished` | จบการรัน (`completed`/`failed`/`stopped`) | `execution` summary สุดท้าย |

### Related Pages
- [Expressions, Chaining & Upstream Context](./expressions-and-chaining.md)
- [Security & Production Guardrails](./security-and-guardrails.md)
- [Database & Storage](../architecture/database-and-storage.md)
