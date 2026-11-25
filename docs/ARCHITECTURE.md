# Architecture & Pipeline Reference — API Ops Flow

เอกสารอ้างอิงสถาปัตยกรรมระบบ Pipeline, โหนดทั้งหมด, โครงสร้างฐานข้อมูล, Execution Engine, และ MCP Server สำหรับทีมพัฒนาและ AI Agent

> **LLM Wiki (เจาะลึกรายระบบ):** ดูสารบัญคลังความรู้ฉบับเต็มได้ที่ [docs/wiki/index.md](./wiki/index.md) (รองรับทั้งคนและ AI Agent ผ่าน [llms.txt](../llms.txt))

---

## 1. ภาพรวมสถาปัตยกรรม (System Architecture)

```mermaid
flowchart LR
    UI["Frontend SPA\nReact 19 + React Flow + CodeMirror 6"] -- "REST + SSE" --> BE["Backend Server\nFastify 5 (Node 24)"]
    AGENT["External AI Agent\n(Antigravity / Cursor / Claude)"] -- "JSON-RPC 2.0 + Bearer Token\nPOST /mcp" --> BE
    BE --> DB[("SQLite (WAL)\nnode:sqlite + Drizzle ORM")]
    BE --> SB["Code Sandbox\nIsolated Node / Python 3 (-I)"]
    BE -- "Encrypted Header Keys\nDEV / UAT / PROD" --> EXT["Target Low-code / Enterprise APIs"]
```

- **Single-Container Deployment:** ใน Docker (`Dockerfile`), Fastify Backend (`:4000`) เสิร์ฟทั้ง REST API (`/api/*`), SSE Stream, MCP Endpoint (`/mcp`), และ Built React Frontend (`/`) จาก container เดียว
- **Zero Native C++ Build:** ใช้ built-in `node:sqlite` (`DatabaseSync`) ของ Node 24 คู่กับ `drizzle-orm/sqlite-proxy` ทำให้ build image `node:24-slim` ได้เร็วและย้ายข้ามเครื่องได้ง่าย

---

## 2. ชุดโหนดทั้งหมดในระบบ (10 Node Types)

| หมวดหมู่ | Type ID | ชื่อแสดงผล | หน้าที่หลัก |
| :--- | :--- | :--- | :--- |
| Input | `excel_input` | Excel / CSV Input | อัปโหลด `.xlsx`/`.csv` เลือก Sheet หรือวางตาราง + แก้เซลล์ในหน้าเว็บ (Inline Edit) |
| Input | `manual_form` | Manual Form Input | กรอกฟอร์มหรือ Raw JSON เพื่อยิง API แบบเดี่ยว (แทน Postman) |
| Transform | `field_mapper` | Field Mapper | ดึง & ปักหมุด Schema จาก `GET`, เลือก Data Path, ลากจับคู่ (Drag & Drop), แปลงค่า (Default/Trim/Case/Type/Split/Concat/Lookup), และบันทึก Mapping Presets |
| Transform | `code` | Code (JS / Python) | เขียนโค้ด JavaScript / Python 3 (All Items หรือ Per Item) พร้อม CodeMirror 6, Autocomplete, Snippets และ Test Run |
| Transform | `custom_node` | Custom Node | เรียกใช้ Custom Node สำเร็จรูปที่สร้างโดยคนหรือ AI Agent ผ่าน Dynamic Form Parameters (`paramsSchema`) |
| Control | `loop` | Loop | วนรันโหนดลูกทีละรายการ (Concurrency 1–20, Delay ms, Auto-stop circuit breaker, Test Row 1) รองรับ **Nested Loop ซ้อนสูงสุด 4 ชั้น** (`{{loop.item}}`, `{{parentLoop.item}}`, `{{loop_id.item}}`) มี 2 พอร์ต: `item` (วนแต่ละแถวภายในกรอบ) และ `done` (รันหลังจบลูปทั้งหมด) |
| Control | `if_condition` | If Condition | แตกเส้นทาง `true` / `false` ตามเงื่อนไข (`eq`, `neq`, `in_range`, `contains`, `is_empty`, ฯลฯ) พร้อม Transitive Branch Pruning ทั้งระดับ Top-Level และใน Loop |
| Control | `merge` | Merge / Collect | รวบรวมผลจากแขนง `If` หรือสกัดฟิลด์เพิ่มจาก Context |
| Action | `http_request` | HTTP Request | ยิง API (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`) ผ่าน Connection Profile + ตัวแปร `{{node.field}}` + Timeout & Retries |
| Output | `export_excel` | Export Excel / CSV | รวมข้อมูลต้นฉบับ + Status/HTTP Code/Error + ฟิลด์ที่ดึงจาก Response ออกเป็น `.xlsx` / `.csv` |

---

## 3. Execution Engine & Safety Modes

ไฟล์หลัก: `apps/backend/src/engine/executor.ts`

1. **`full`**: รันทั้ง Workflow และส่งความคืบหน้าแบบ Live ผ่าน SSE (`GET /api/executions/:id/stream`) พร้อมเก็บ Output จริงแยกของทุกโหนดใน Loop
2. **`run_to_node`**: รันเฉพาะโหนดต้นน้ำจนถึง `targetNodeId` เพื่อ Debug และ Pin Output โดยไม่ยิงโหนดปลายน้ำ (หาก `targetNodeId` อยู่ใน Loop จะรันเฉพาะ Row 1 และหยุดที่โหนดนั้นอย่างปลอดภัย)
3. **`test_first_row`**: รัน `Loop` เฉพาะแถวแรก (`slice(0, 1)`) เพื่อยืนยัน `200/201 OK` ก่อนยิงทั้งหมด
4. **`retry_failed`**: ดึงเฉพาะแถวที่ `status = 'failed'` จาก `parentExecutionId` (รวมถึง Payload ที่แก้ผ่าน `PATCH /api/executions/:id/items/:itemId`) มายิงซ้ำ

### n8n-Style Chaining & Shared Upstream Context
- **Shared Expression & Upstream Engine (`packages/shared/src/expression.ts`, `upstreamContext.ts`):** รองรับ `{{input}}` (ข้อมูลไหลจากโหนดก่อนหน้าและทะลุผ่าน `If Condition`), `{{nodeId.field}}`, `{{$("Node Label").field}}` / `{{$node["Node Label"].field}}`, bracket keys (`["ชื่อ-นามสกุล"]`), และคงค่า `{{loop.item}}` ไม่ให้ถูกเขียนทับ
- **UI Variable Authoring:** `VariablePickerPopover.tsx` แยกกลุ่มตามโหนดต้นน้ำพร้อมระยะห่าง, `ExpressionInput.tsx` แสดงป้ายชื่อโหนด + ค่า Preview สด, และแท็บ **`Upstream`** ใน `NodeInspector.tsx` แสดง `DATA FLOW CHAIN` เต็มสาย (ดูรายละเอียดเพิ่มเติมที่ [docs/wiki/concepts/expressions-and-chaining.md](./wiki/concepts/expressions-and-chaining.md))

### Recursive Nested Loops, Live Visual Feedback & Canvas Layout
- **Shared Loop Scope Analyzer (`packages/shared/src/loopScope.ts`):** คำนวณ `depth`, `parentLoopId`, `childLoopIds`, `directBodyNodeIds`, `startNodeIds`, `endNodeIds`, `doneNodeIds` และ `colorIndex` ร่วมกันระหว่าง Backend `executor.ts`, Frontend `LoopBoundaryLayer.tsx` และ `graphLayout.ts` เพื่อให้กรอบที่เห็นบน Canvas ตรงกับการรันจริง 100%
- **Real-Time Visual Execution Feedback (SSE):**
  - Event `loop:node_step` ส่งสถานะ `started`/`completed`, `loopDepth`, `iterationPath` (`Row X/Y › Sub A/B`), `durationMs` และ `dataPreview` สำหรับทุกโหนดย่อยใน Loop
  - หน้า Canvas แสดง **Floating Live HUD Pill**, ขอบเรืองแสงสีฟ้า `RUNNING` พร้อมกันหลายโหนดในโหมด Parallel, เส้น Edge เคลื่อนไหวตามข้อมูลจริง และแท็บ **`Live Node Trace`** ใน `ExecutionDrawer.tsx`
- **Multi-Color Loop Boundaries & Waterfall Auto-Layout:**
  - `apps/frontend/src/components/LoopBoundaryLayer.tsx` วาดกรอบเส้นประแยกสี 4 ชุด (`amber` → `fuchsia` → `cyan` → `violet`) พร้อมขยาย Padding ชั้นนอกอัตโนมัติเมื่อมี Loop ซ้อน และแสดงป้าย `▶ Loop Start` / `↩ Loop End` บนการ์ดโหนด
  - `apps/frontend/src/utils/graphLayout.ts` จัดเรียงโหนดอัตโนมัติ (`Auto Layout` / `Shift+L`) แบบ Waterfall ตามระดับขา `Done` และจัด `Inner Done` ให้อยู่ใต้กรอบชั้นในแต่ยังอยู่ในกรอบชั้นนอก

### Production Guardrails
- สลับ Environment (`DEV` / `UAT` / `PROD`) ทั้ง Workflow จากแถบด้านบน
- เมื่อ `env === 'PROD'`:
  - บล็อกทันทีหาก Workflow หรือ Custom Node ใดๆ ในกราฟมี `reviewStatus !== 'approved'`
  - บล็อก (`HTTP 409`) หากมี Mutating Request (`POST`/`PUT`/`PATCH`/`DELETE`) โดยไม่มี `confirmProd: true`

---

## 4. Database Schema (SQLite WAL)

ไฟล์หลัก: `apps/backend/src/db/schema.ts`, `apps/backend/src/db/index.ts`

- `connections` & `connection_envs` — เก็บ Platform Connection, Base URL, และ Encrypted Headers (`AES-256-GCM`) แยกตาม `DEV`/`UAT`/`PROD`
- `workflows` — เก็บ Graph JSON, `is_locked` (Run-Only Mode), `default_env`, `review_status`, `review_note`
- `custom_nodes` — เก็บ Reusable Custom Nodes (`params_schema_json`, `code`, `sample_input_json`, `last_test_output_json`, `review_status`, `created_by`)
- `mapping_presets` — เก็บชุด Field Mapping & Transform ไว้เรียกใช้ซ้ำ
- `executions`, `execution_node_runs`, `execution_item_logs` — **Permanent Full Audit Log** ถาวร (Mask Header Secret อัตโนมัติ)
- `app_settings` — เก็บการตั้งค่า MCP (`mcp_enabled`, `mcp_token_encrypted`)

---

## 5. Built-in MCP Server (`/mcp`)

ไฟล์หลัก: `apps/backend/src/routes/mcp.ts`

รองรับ MCP Streamable HTTP (`JSON-RPC 2.0`) โดยต้องส่ง `Authorization: Bearer <token>` (ดู/หมุน Token ได้ที่หน้า UI **Custom Nodes & MCP → MCP Server**):

| Tool | หน้าที่ | Guardrail |
| :--- | :--- | :--- |
| `list_connections` | ดูรายการ Connection, Base URL และชื่อ Header | คืนเฉพาะ `headerKeys` ไม่คืนค่า Secret |
| `fetch_schema_sample` | ยิง `GET` สกัด Target Fields และ Data Path | อนุญาตเฉพาะ `DEV` / `UAT` (บล็อก `PROD`) |
| `list_custom_nodes` | ดูรายการ Custom Nodes | Read-only |
| `create_custom_node_draft` | สร้าง Custom Node ใหม่พร้อม `paramsSchema` | บังคับ `reviewStatus = 'pending_review'` |
| `update_custom_node_draft` | แก้ไข Custom Node | รีเซ็ตเป็น `pending_review` เสมอ |
| `test_custom_node` | รันทดสอบ Custom Node ใน Sandbox | Stripped env + Timeout |
| `list_workflows` / `get_workflow` | อ่านรายการและ Graph JSON ของ Workflow | Read-only |
| `create_or_update_workflow_draft` | สร้างหรือแก้ Workflow Graph | บังคับ `reviewStatus = 'pending_review'` |
| `run_workflow_dev` | สั่งรันโหนด (`run_to_node`) หรือ Workflow (`test_first_row`, `full`, `retry_failed`) | อนุญาตเฉพาะ `DEV` / `UAT` (**บล็อก `PROD`**) |
| `get_execution_detail` | ดูผลลัพธ์ของทุกโหนดและ Log รายแถว | Mask Secret Headers อัตโนมัติ |
| `patch_execution_item` | แก้ Payload แถวที่ Failed เพื่อเตรียม `retry_failed` | อนุญาตเฉพาะ `DEV` / `UAT` (**บล็อก `PROD`**) |

---

## 6. Portable Workflow JSON Format (`schemaVersion: "1.0"`)

- **Export:** `GET /api/workflows/:id/export?stripRows=true`
  - แนบ `customNodes` ที่ Workflow เรียกใช้ไปด้วยในไฟล์เดียว
  - เก็บ `connectionRefs` เฉพาะชื่อและ `headerKeys` (**ไม่ส่งออก API Key**)
  - เมื่อ `stripRows=true` จะล้างข้อมูลแถวใน `excel_input` เพื่อป้องกันข้อมูลส่วนบุคคล (PII)
- **Import:** `POST /api/workflows/import`
  - Validate ด้วย `WorkflowExportBundleSchema` (Zod)
  - Auto-map Connection ตาม ID หรือชื่อ และนำเข้า Custom Node ที่ยังไม่มีในเครื่องปลายทาง

---

## 7. Bundled Stateful Dummy Enterprise Server (`:4100`)

ไฟล์หลัก: `apps/backend/src/mock-lowcode-server.ts` (API Key ค่าเริ่มต้น: `demo-secret-key-2026`, Docker internal URL: `http://mock-lowcode-api:4100`)

- **Live Telemetry Dashboard (`GET /`):** รีเฟรชทุก `750ms` แสดง Active In-Flight Concurrent, Peak Concurrent, Method Counters (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`), Latency `Avg / P50 / P95 / Max`, ตาราง Stateful Users (แสดง `version`, `lastMethod`, `tier`, `status`, `balance`, `roles`), Live Incoming Calls และ ERP Ledger Settlements
- **Speed Profiles (`POST /_dashboard/config`):** `instant` (`0ms`), `realistic` (ค่าเริ่มต้น: `160–1,050ms` แยกตาม Method + jitter), `slow_erp` (`420–2,100ms`), `extreme_chaos` (`550–2,900ms` + สุ่ม `429`/`503`) และรองรับ Header `X-Simulate-Delay-Ms`
- **Endpoints หลัก:**
  - `GET /api/v1/users`, `GET /api/v1/users/:id`, `GET /api/v1/departments`, `GET /api/v1/metrics`, `GET /sample.xlsx`
  - `POST /api/v1/users`, `PUT /api/v1/users/:id` (Full Replace + Optimistic Locking `expectedVersion`), `PATCH /api/v1/users/:id` (Partial Update + `creditDelta` + `auditTrail`), `DELETE /api/v1/users/:id` (Hard Delete หรือ `?soft=true`)
  - `POST /api/v1/users/:id/roles`, `DELETE /api/v1/users/:id/roles/:role`
  - `POST /api/v1/transactions/settle` (Idempotent ERP Ledger ตรวจ `X-Idempotency-Key` และคืน `422 INSUFFICIENT_FUNDS` ถ้ายอดไม่พอ), `GET /api/v1/transactions`
  - `POST /_dashboard/reset` / `POST /api/v1/reset` สำหรับรีเซ็ตข้อมูลและ Metrics ทั้งหมด
