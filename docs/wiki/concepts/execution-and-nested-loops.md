---
title: Execution Engine & Nested Loops
type: concept
updated: 2026-11-28
source_files:
  - apps/backend/src/engine/executor.ts
  - apps/backend/src/services/dbDriverService.ts
  - packages/shared/src/loopScope.ts
  - packages/shared/src/conditionEvaluator.ts
  - apps/backend/src/routes/executions.ts
---

# Execution Engine & Nested Loops

Execution Engine อยู่ที่ `apps/backend/src/engine/executor.ts` ทำงานแบบ Asynchronous background run พร้อมส่งสถานะสดผ่าน Server-Sent Events (SSE) และบันทึกลง SQLite ถาวรทุกขั้น

---

## 1. Execution Modes

| Mode | Trigger | Behavior |
| :--- | :--- | :--- |
| `full` | ปุ่ม **Run (ENV)** | รันทั้งกราฟตาม Topological order พร้อมวน Loop ทุกแถวและสร้างไฟล์ Export ถ้ามีโหนด `export_excel` |
| `run_to_node` | ปุ่ม **Run here** บนการ์ดโหนดหรือ Inspector / MCP `run_workflow_dev` | คำนวณ `getUpstreamAncestors(graph, targetNodeId)` แล้วรันเฉพาะโหนดต้นน้ำจนถึง `targetNodeId` — **ถ้า `targetNodeId` อยู่ใน Loop จะรันเฉพาะ Row 1 และหยุดที่ `targetNodeId` โดยไม่ยิงโหนดถัดไป** |
| `test_first_row` | ปุ่ม **Test Row 1** | รันทั้งกราฟแต่ตัด Loop ชั้นนอกสุดเหลือ `entries.slice(0, 1)` เพื่อยืนยัน `200/201` ก่อนยิงชุดใหญ่ |
| `retry_failed` | ปุ่ม **Retry Failed** ใน Execution Drawer / Audit Logs / MCP | ดึงเฉพาะรายการที่ `status = 'failed'` จาก `parentExecutionId` (รวมถึง Payload ที่ถูกแก้ผ่าน `PATCH /api/executions/:id/items/:itemId`) มารันซ้ำ |
| `dry_run` | ปุ่ม **Dry-Run** บน Toolbar / MCP | รันทุกโหนดและ resolve URL/Headers/Body ทั้งหมด **โดยไม่ยิง HTTP จริง** (`httpStatus = 0`, ผ่านได้บน `PROD` โดยไม่ต้อง `confirmProd`) เพื่อตรวจความถูกต้องก่อนยิงจริง |
| `resume_incomplete` | ปุ่ม **Resume Remaining** ใน Execution Drawer / Audit Logs | ตรวจสอบ `itemIndex` ที่ `status = 'success'` แล้วใน `parentExecutionId` แล้วข้ามแถวที่สำเร็จไปแล้ว (`skippedCount += N`) รันเฉพาะแถวที่เหลือ |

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
- **Transitive Branch Pruning (`if_condition` / `switch`):** เมื่อ `If` หรือ `Switch` เลือกขาที่ตรงเงื่อนไข จะปิด edge ขาอื่นๆ ทั้งหมดและข้ามทุกโหนดปลายน้ำที่ทุก incoming edge ถูกปิด/ข้ามไปแล้ว พร้อม pass-through `{{input}}`
- **Mute (`data.disabled`) & Pin Sample Data (`data.pinnedOutput`):** โหนดที่ถูก Mute จะข้ามการทำงานและส่ง `input` ผ่านไปโหนดถัดไปโดยไม่ตัดเส้น; โหนดที่มี `pinnedOutput` จะใช้ข้อมูลที่ Pin ไว้แทนการยิงจริงบน `DEV`/`UAT` (และถูกเพิกเฉยอัตโนมัติบน `PROD` เพื่อความปลอดภัย)
- **Smart HTTP Retry (`executeHttpRequestNode`):** Retry เฉพาะความผิดพลาดชั่วคราว (`status === null`, `429`, หรือ `5xx`) พร้อม exponential backoff + jitter และเคารพ header `Retry-After` (ไม่ retry `400`/`401`/`403`/`404`/`422`)
- **Multi-Step Audit Timeline (`steps_json`):** ภายใน Loop หรือ Composite Component ที่ยิงหลาย HTTP/DB ต่อเนื่อง (`A → B → C`) เอนจินจะบันทึกทุก step ลงใน `itemLog.steps[]` (พร้อม `maskedHeaders`, `requestBody`, `responseBody`, `sql`, `dbDialect`, `dbOperation`, `dbTable`, `affectedRows`, `componentPath`, `durationMs` แยกแต่ละ step) เพื่อดูเป็น Step Timeline ใน `ExecutionDrawer` และ `AuditLogsPage`
- **Database Operation (`executeDbOperationNode`):** รัน Parameterized SQL ผ่าน `dbDriverService.ts` รองรับ 4 dialects (`postgres`/`mysql`/`sqlite`/`mssql`) ทั้ง top-level, ใน Loop และใน Composite Component; ในโหมด `dry_run` จะคืน SQL และ bound params ที่สร้างไว้จริงโดยไม่เชื่อมหรือแก้ไขฐานข้อมูล
- **ComfyUI-Style Composite Components (`executeCompositeComponentNode`):** รัน `subGraph` ของ `custom_node` (`kind === 'composite'`) แบบ recursive (จำกัดความลึกสูงสุด `MAX_COMPONENT_DEPTH = 6` + cycle guard), แยกข้อมูลขาเข้าตาม `targetHandle` (`ports.*`) และ `params.*`, เปิดเฉพาะ Output Port (`activePorts`) ที่รันไปถึง `component_output` พร้อมปิด edge ขาออกอื่นอัตโนมัติ (multi-port branch pruning) และส่งต่อ flow output เฉพาะของแต่ละขา (`nodeId::portId`)
- **Deep PROD Safety Guard (`inspectProdRiskDeep` & `assertCustomNodesApprovedRecursive`):** สแกนลึกเข้าไปใน `subGraph` ของ Composite Component ทุกชั้น เพื่อบังคับทั้ง Human Approval (`HTTP 400`) และ PROD Confirmation (`HTTP 409`) สำหรับทุก mutating HTTP (`POST`/`PUT`/`PATCH`/`DELETE`) และ mutating DB (`INSERT`/`UPDATE`/`DELETE`/mutating `RAW SQL`)
- **Per-Node Output Persistence inside Loops:** `nestedNodeStats` เก็บ `{ count, failed, lastOutput }` แยกอิสระต่อทุก `bNode.id` เมื่อจบลูประดับ `depth === 0` จะบันทึกและส่ง `node:completed` ด้วย `lastOutput` จริงของแต่ละโหนด
- **Cancellation (`AbortController`), Circuit Breaker & Notifications:** `POST /api/executions/:id/stop` สั่ง abort ทันที; `stopOnConsecutiveErrors` หยุดลูปเมื่อ fail ต่อเนื่องครบกำหนด; เมื่อจบการรัน `sendExecutionNotification()` ส่งแจ้งเตือนไปยัง Slack/MS Teams/LINE/Generic Webhook ตาม `notify_on` (`errors_only` / `always`)

---

## 4. Real-Time SSE Event Contract (`GET /api/executions/:id/stream`)

`RunRegistry` เก็บ event buffer ไว้ในหน่วยความจำ 5 นาทีหลังจบงาน เพื่อให้ client ที่เพิ่งต่อ SSE ย้อนดู event ได้ครบ:

| Event `type` | Emitted When | Key Payload |
| :--- | :--- | :--- |
| `execution:started` | เริ่มรัน | `execution` summary |
| `node:started` | โหนด top-level เริ่มรัน | `nodeId`, `nodeType`, `nodeLabel` |
| `node:completed` | โหนด top-level หรือ body node (หลังจบ loop) เสร็จ | `nodeId`, `status`, `itemCount`, `outputPreview`, `output`, `durationMs`, `error` |
| `loop:node_step` | ทุกโหนดย่อยใน Loop (ทั้ง `started` และ `completed`) | `loopNodeId`, `loopDepth`, `iterationPath` (`Row 1/4 › Sub 2/3`), `nodeId`, `phase`, `status`, `branch`, `durationMs`, `dataPreview` |
| `loop:progress` | จบแต่ละ iteration | `loopNodeId`, `completed`, `total`, `successCount`, `failedCount` |
| `item:logged` | บันทึก audit log 1 รายการ | `item` (`ExecutionItemLog` พร้อม `maskedHeaders`) |
| `execution:finished` | จบการรัน (`completed`/`failed`/`stopped`) | `execution` summary สุดท้าย |

### Related Pages
- [Expressions, Chaining & Upstream Context](./expressions-and-chaining.md)
- [Security & Production Guardrails](./security-and-guardrails.md)
- [Database & Storage](../architecture/database-and-storage.md)
