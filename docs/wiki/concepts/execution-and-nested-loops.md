---
title: Execution Engine & Nested Loops
type: concept
updated: 2026-11-25
source_files:
  - apps/backend/src/engine/executor.ts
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
- **Transitive Branch Pruning (`if_condition`):** เมื่อ `If` ประเมินเป็น `true` หรือ `false` จะปิด edge ขาตรงข้าม (`disabledTopEdgeIds` / `iterDisabledEdges`) และข้ามทุกโหนดปลายน้ำที่ทุก incoming edge ถูกปิด/ข้ามไปแล้ว
- **Per-Node Output Persistence inside Loops:** `nestedNodeStats` เก็บ `{ count, failed, lastOutput }` แยกอิสระต่อทุก `bNode.id` เมื่อจบลูประดับ `depth === 0` จะบันทึกและส่ง `node:completed` ด้วย `lastOutput` จริงของแต่ละโหนด (ไม่ใช่ทับด้วย HTTP ตัวสุดท้าย)
- **Cancellation (`AbortController`):** `POST /api/executions/:id/stop` สั่ง abort ทั้ง HTTP `fetch`, `sleep(delayMs)`, และ child process ของ `Code`/`Custom Node` ทันที
- **Circuit Breaker:** หาก `stopOnConsecutiveErrors > 0` และ fail ติดต่อกันครบตามกำหนด ลูปจะหยุดและตั้ง `summary.status = 'stopped'`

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
