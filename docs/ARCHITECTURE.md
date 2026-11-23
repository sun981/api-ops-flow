# Architecture & Pipeline Reference — API Ops Flow

เอกสารอ้างอิงสถาปัตยกรรมระบบ Pipeline, โหนดทั้งหมด, โครงสร้างฐานข้อมูล, Execution Engine, และ MCP Server สำหรับทีมพัฒนาและ AI Agent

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
| Control | `loop` | Loop | วนรันโหนดลูกทีละรายการ (Concurrency, Delay ms, Auto-stop on consecutive errors, Test Row 1) มี 2 พอร์ต: `item` (วนแต่ละแถว) และ `done` (หลังจบลูป) |
| Control | `if_condition` | If Condition | แตกเส้นทาง `true` / `false` ตามเงื่อนไข (`eq`, `neq`, `in_range`, `contains`, `is_empty`, ฯลฯ) |
| Control | `merge` | Merge / Collect | รวบรวมผลจากแขนง `If` หรือสกัดฟิลด์เพิ่มจาก Context |
| Action | `http_request` | HTTP Request | ยิง API (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`) ผ่าน Connection Profile + ตัวแปร `{{node.field}}` + Timeout & Retries |
| Output | `export_excel` | Export Excel / CSV | รวมข้อมูลต้นฉบับ + Status/HTTP Code/Error + ฟิลด์ที่ดึงจาก Response ออกเป็น `.xlsx` / `.csv` |

---

## 3. Execution Engine & Safety Modes

ไฟล์หลัก: `apps/backend/src/engine/executor.ts`

1. **`full`**: รันทั้ง Workflow และส่งความคืบหน้าแบบ Live ผ่าน SSE (`GET /api/executions/:id/stream`)
2. **`run_to_node`**: รันเฉพาะโหนดต้นน้ำจนถึง `targetNodeId` เพื่อ Debug และ Pin Output โดยไม่ยิงโหนดปลายน้ำ
3. **`test_first_row`**: รัน `Loop` เฉพาะแถวแรก (`slice(0, 1)`) เพื่อยืนยัน `200/201 OK` ก่อนยิงทั้งหมด
4. **`retry_failed`**: ดึงเฉพาะแถวที่ `status = 'failed'` จาก `parentExecutionId` (รวมถึง Payload ที่แก้ผ่าน `PATCH /api/executions/:id/items/:itemId`) มายิงซ้ำ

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

---

## 6. Portable Workflow JSON Format (`schemaVersion: "1.0"`)

- **Export:** `GET /api/workflows/:id/export?stripRows=true`
  - แนบ `customNodes` ที่ Workflow เรียกใช้ไปด้วยในไฟล์เดียว
  - เก็บ `connectionRefs` เฉพาะชื่อและ `headerKeys` (**ไม่ส่งออก API Key**)
  - เมื่อ `stripRows=true` จะล้างข้อมูลแถวใน `excel_input` เพื่อป้องกันข้อมูลส่วนบุคคล (PII)
- **Import:** `POST /api/workflows/import`
  - Validate ด้วย `WorkflowExportBundleSchema` (Zod)
  - Auto-map Connection ตาม ID หรือชื่อ และนำเข้า Custom Node ที่ยังไม่มีในเครื่องปลายทาง
