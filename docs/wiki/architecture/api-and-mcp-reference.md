---
title: REST API & MCP Reference
type: architecture
updated: 2026-12-07
source_files:
  - apps/backend/src/server.ts
  - apps/backend/src/routes/projects.ts
  - apps/backend/src/routes/connections.ts
  - apps/backend/src/routes/workflows.ts
  - apps/backend/src/routes/executions.ts
  - apps/backend/src/routes/events.ts
  - apps/backend/src/services/workflowEvents.ts
  - apps/backend/src/routes/customNodes.ts
  - apps/backend/src/routes/code.ts
  - apps/backend/src/routes/presets.ts
  - apps/backend/src/routes/excel.ts
  - apps/backend/src/routes/mcp.ts
  - apps/backend/src/services/mcpAuditService.ts
  - apps/backend/src/routes/handbook.ts
  - apps/backend/src/services/handbookService.ts
---

# REST API & MCP Reference

Fastify 5 เสิร์ฟทั้ง REST API (`/api/*`), Built-in MCP Server (`/mcp`), และ Frontend SPA (`/`) บนพอร์ต `4000` (body limit 25 MB, multipart upload 20 MB)

---

## 1. REST Endpoints

### Health & Utilities
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Liveness check (`{ ok: true, service, timestamp }`) |
| `POST` | `/api/excel/parse` | Upload `.xlsx`/`.xls`/`.csv`/`.tsv` (optional sheet) → คืน `columns`, `rows`, `sheets` |
| `GET / POST` | `/api/files` | รายการ / อัปโหลดไฟล์เข้า File Vault (`data/uploads/`, รองรับทั้ง `multipart/form-data` สูงสุด 50 MB และ JSON `contentBase64`) สำหรับแนบส่งผ่าน `http_request` โหมด `multipart` |
| `GET / DELETE` | `/api/files/:id/download` · `/api/files/:id` | ดาวน์โหลดหรือลบไฟล์จาก File Vault |
| `GET / PUT` | `/api/files/local-roots` | ดู/กำหนดรายการ Allowed Local Folders (`app_settings.local_file_allowed_roots` + env `LOCAL_FILES_ALLOWED_DIRS`/`MOUNTED_FILES_DIR`) สำหรับ `http_request` multipart โหมด `local_path` (ไม่อนุญาตให้แก้ไขผ่าน MCP, บล็อก bare root และไฟล์ลับของแอป) |
| `POST` | `/api/files/local-check` | ตรวจสอบว่า Local Path อยู่ใน Allowed Folder และมีไฟล์อยู่จริงบนดิสก์ (คืน `exists`, `sizeBytes`, `mimeType`, `resolvedPath`) |
| `POST` | `/api/schema/fetch-sample` | ยิง `GET` ผ่าน Connection เพื่อสกัด `targetFields`, `dataPath`, `candidatePaths` (mask secret headers เสมอ) |

### Connections & Mapping Presets
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET / POST` | `/api/connections` | แสดงรายการ / สร้าง HTTP API หรือ Database Connection (`kind: 'http' \| 'database'`, encrypt headers & `dbConfig` ด้วย AES-256-GCM) |
| `GET / PUT / DELETE` | `/api/connections/:id` | อ่าน / แก้ไข / ลบ Connection |
| `POST` | `/api/connections/:id/test-db` | ทดสอบเชื่อมต่อ Database (`postgres`/`mysql`/`sqlite`/`mssql`) ตาม `env` พร้อมคืน version & latency |
| `POST` | `/api/connections/:id/db-schema` | Introspect รายชื่อ Tables และ Columns ของ Database Connection สำหรับตัวช่วยเลือกใน `db_operation` |
| `GET / POST` | `/api/presets` | แสดงรายการ / บันทึก Field Mapping Preset |
| `DELETE` | `/api/presets/:id` | ลบ Mapping Preset |

### Projects, Workflows & Portable JSON Bundle (`schemaVersion: "1.0"`)
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET / POST` | `/api/projects` | แสดงรายการ Project พร้อม `workflowCount` และ `unassignedCount` / สร้าง Project ใหม่ |
| `PUT / DELETE` | `/api/projects/:id` | แก้ไขชื่อ/สี/คำอธิบาย หรือลบ Project (ย้าย workflows ข้างในกลับไป `Unassigned` อย่างปลอดภัย ไม่ลบ workflow) |
| `GET / POST` | `/api/workflows` | แสดงรายการ (รองรับ `?projectId=<id>\|__unassigned__` และ `?graph=none` ที่คืน list item ไม่มี `graph` แต่มี `nodeCount`/`edgeCount`; ค่า `graph` อื่นตอบ 400) / สร้าง Workflow (รับ `projectId`) |
| `GET / PUT / DELETE` | `/api/workflows/:id` | อ่าน / บันทึกกราฟ / เปลี่ยน `projectId` / ลบ Workflow — `PUT` รับ `expectedRevision` (Optimistic Concurrency: ถ้า `workflows.revision` ไม่ตรงตอบ **`409 { error: 'workflow_conflict', current: { revision, updatedAt, reviewStatus } }`** โดยไม่ส่ง graph กลับ, เช็กแบบ atomic `WHERE revision = ?`) และ `force: true` สำหรับเซฟทับอย่างตั้งใจ; ไม่ส่ง `expectedRevision` = last-write-wins แบบเดิม; `PUT ?graph=none` คืน `item` แบบ list item (ไม่ echo graph) |
| `GET` | `/api/events/stream` | **Live Sync SSE** (global, ผ่าน session auth hook): ส่ง `hello` ตอนเชื่อมต่อ + heartbeat ทุก 25 วิ, ไม่มี replay — events แบบ "บาง" (ids/revision/status/actorType เท่านั้น ไม่มี graph/config/header/summary/comment body): `workflow.created` / `workflow.updated` (`revision`, `reviewStatus`, `projectId`), `workflow.deleted`, `draft.updated` (`draftId`, `draftRevision`, `status`), `comments.changed` (`nodeId`); `actorType`: `human` / `agent` (MCP) / `system` (invalidation) — **Multiplexed:** ส่ง `active:snapshot` ต่อจาก `hello` และ forward `active:upsert`/`active:removed` ด้วย เพื่อให้แต่ละแท็บเปิด SSE แค่ 1 เส้น (HTTP/1.1 จำกัด ~6 connections ต่อ host รวมทุกแท็บ); frontend ใช้ `liveStream` ตัวเดียวแบบ ref-counted + reconnect backoff (EventSource ไม่ retry เองเมื่อได้ 401 ก่อน login/หลัง session หมดอายุ) — `/api/executions/active/stream` เดิมยังอยู่เพื่อ backward compatibility |
| `POST` | `/api/workflows/:id/duplicate` | คัดลอก Workflow (สืบทอด `projectId` เดิม) |
| `POST` | `/api/workflows/:id/review` | อนุมัติหรือปฏิเสธ AI Draft (`approved` / `rejected` + `reviewNote`) |
| `GET` | `/api/workflows/:id/versions` | รายการ Version snapshots (metadata เท่านั้น: `nodeCount`/`edgeCount`, ไม่มี `graph`) ของ Workflow; rollback คืน `version` แบบ summary |
| `GET` | `/api/workflows/:id/versions/diff?from=&to=` | เปรียบเทียบโครงสร้างโหนด/เส้นระหว่าง 2 เวอร์ชัน |
| `POST` | `/api/workflows/:id/versions/:versionId/rollback` | ย้อนคืน Workflow กลับไปยังเวอร์ชันที่เลือก (พร้อมสร้าง snapshot ใหม่) |
| `GET / PUT` | `/api/workflows/:id/automation` | ตั้งค่า Cron Schedule, Incoming Webhook Trigger และ Notification Webhook |
| `POST` | `/api/workflows/:id/automation/rotate-webhook-token` | หมุนสร้าง `whk_...` Webhook token ใหม่ (เข้ารหัส AES-256-GCM) |
| `POST` | `/api/hooks/:workflowId` | Public Incoming Webhook Trigger (ตรวจ `X-Webhook-Token` / `Bearer` / `?token=`, ผสาน JSON body เข้า `manual_form`) |
| `GET` | `/api/workflows/:id/export?stripRows=true` | ส่งออก `.workflow.json` (แนบ `customNodes`, `projectName`, `nodeComments`, ส่งเฉพาะ `headerKeys` ไม่ส่ง Secret, ล้างแถว Excel PII เมื่อ `stripRows=true`) |
| `POST` | `/api/workflows/import` | Validate ด้วย `WorkflowExportBundleSchema`, กำหนด `projectId` ปลายทาง, นำเข้า Custom Nodes, `nodeComments` และ auto-remap Connections ตาม ID/ชื่อ |
| `GET / POST` | `/api/workflows/:id/comments` | อ่านรายการคอมเมนต์ของทุกโหนด (หรือ `?nodeId=`) พร้อม `summaryByNode` / โพสต์คอมเมนต์ใหม่ (ใช้งานได้แม้ Flow ถูกล็อก, อนุญาต `operator` ด้วย) |
| `PATCH / DELETE` | `/api/workflows/:id/comments/:commentId` | แก้ข้อความ / ปักหมุด (`pinned`) / ปิดหรือเปิดใหม่ (`resolved`) / ลบคอมเมนต์ |
| `GET / POST` | `/api/workflows/:id/drafts` | อ่านรายการ AI Change Drafts พร้อม System-Verified Secret-Safe Diff & Decision History / ส่งร่างแก้ไขแยกจาก Active Workflow |
| `GET` | `/api/workflows/:id/drafts/:draftId` | อ่านรายละเอียดร่าง, Diff, สถานะ Approval Fingerprint Invalidation และประวัติการตัดสินใจ |
| `POST` | `/api/workflows/:id/drafts/:draftId/preview` | รัน Zero-HTTP / Zero-DB-Write Reference ID Trace Preview (ไล่แถวต้นทาง → โหนด → JSON payload + แสดงสิ่งที่ยังไม่ได้ทดสอบ, อนุญาต `operator`) |
| `POST` | `/api/workflows/:id/drafts/:draftId/decision` | บันทึกการตัดสินใจ (`approved` / `changes_requested`) — `Request Changes` ไม่แตะ Active Workflow, `Approve` ไม่สั่งรันอัตโนมัติ (Admin-only เมื่อเปิด RBAC) |

### API Wiki (Knowledge Bookshelf)
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET / POST` | `/api/wiki/shelves` | แสดงรายการชั้นหนังสือพร้อม `pageCount`, `unverifiedCount`, `connectionName` / สร้างชั้นหนังสือใหม่ |
| `GET / PUT / DELETE` | `/api/wiki/shelves/:id` | อ่าน / แก้ไข / ลบชั้นหนังสือ (cascade ลบหน้าข้างใน) |
| `GET / POST` | `/api/wiki/pages` | ค้นหาหน้าเอกสาร (`?shelfId=&section=&pageType=&source=&verificationStatus=&method=&tag=&q=`) / สร้างหน้า Guide หรือ Endpoint (auto-mask secret headers) |
| `GET / PUT / DELETE` | `/api/wiki/pages/:id` | อ่านรายละเอียดเต็มพร้อม `usages` (Workflow ที่ผูกใช้งาน) / แก้ไข (auto-snapshot revision เดิม) / ลบหน้า |
| `POST` | `/api/wiki/pages/:id/verify` | กดรับรองหน้า `ai_draft` / `updated_by_ai` ให้เป็น `verified` พร้อมบันทึก `lastVerifiedAt` |
| `GET / POST` | `/api/wiki/pages/:id/revisions` · `.../revert/:revisionId` | ดูประวัติ revision ทั้งหมด / ย้อนคืนหน้า Wiki กลับไปยัง revision ที่เลือก |
| `POST` | `/api/wiki/parse-snippet` | Parse `Copy as cURL` (bash/cmd) หรือ `Copy as fetch` จาก Chrome DevTools พร้อม auto-mask secrets และตัด browser noise headers |
| `GET / POST` | `/api/wiki/export` · `/api/wiki/import` | ส่งออก/นำเข้า `.wiki.json` (`schemaVersion: "1.0"`, secret-safe, รองรับ `?shelfId=`) |
| `GET / PUT` | `/api/wiki/md-sync/settings` | ดู/ตั้งค่า Auto-Mirror โฟลเดอร์ Markdown (ค่าเริ่มต้น `<repo>/wiki-kb/`, ป้องกัน system/bare-root paths) |
| `POST` | `/api/wiki/md-sync/push` · `/api/wiki/md-sync/pull` | สั่ง Mirror DB → `.md` ทันที / Pull การแก้ไขและไฟล์ `.md` ใหม่จากดิสก์กลับเข้า SQLite (พร้อม auto-mask secrets และเก็บ revision) |
| `GET` | `/api/wiki/export-md` | ดาวน์โหลดไฟล์ `.md` ทั้งหมด (หรือ `?shelfId=`) เป็นไฟล์ `.zip` (PKZIP) |

### Built-in Handbook (read-only, Code SDK reference)
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/handbook` | Lists Handbook page summaries (`id`, `title`, `group`, `order`, `tags`). Includes the generated `Code SDK` group (`sdk/overview`, `sdk/cheatsheet`, `sdk/<ns>`) and the hand-written pages from `apps/backend/handbook/_index.json`. |
| `GET` | `/api/handbook/*` | Returns one page (`markdown` with `<!-- sdk:ns.fn -->` directives expanded), e.g. `/api/handbook/sdk/date`. An unknown id returns `404 { error: 'Handbook page not found' }`. There are no write routes. See [Code SDK](../concepts/code-sdk.md). |

### Multi-User Auth & RBAC (Opt-In)
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/auth/status` | ตรวจว่า `authEnabled` เปิดอยู่หรือไม่ พร้อมข้อมูล `user` ปัจจุบัน |
| `POST` | `/api/auth/login` | เข้าสู่ระบบด้วย username/password (ตั้ง `HttpOnly` cookie `api_ops_session` + คืน Bearer token) |
| `POST` | `/api/auth/logout` | เพิกถอน session และล้าง cookie |
| `PUT` | `/api/auth/settings` | Admin เปิด/ปิดการบังคับใช้ Auth & RBAC (`{ authEnabled }`) |
| `GET / POST` | `/api/users` | Admin แสดงรายการ / สร้างบัญชีผู้ใช้ (`admin`, `builder`, `operator`) |
| `PUT / DELETE` | `/api/users/:id` | Admin แก้ไข role/สถานะ/รหัสผ่าน หรือลบบัญชี (ป้องกันการลบ/ลดสิทธิ์ Admin คนสุดท้าย) |

### Executions & Live Audit
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/executions/inspect-risk` | ตรวจจับ Mutating HTTP requests และประมาณจำนวนแถวก่อนยิง `PROD` |
| `POST` | `/api/executions/run` | เริ่มรัน (`full` / `run_to_node` / `test_first_row` / `retry_failed` / `dry_run` / `resume_incomplete`, รองรับ `pauseOnError` + `pauseAfterFailures`) คืน `202` พร้อม `execution` (หรือ `409` หาก PROD ขาด `confirmProd`) |
| `POST` | `/api/executions/:id/stop` | ส่งสัญญาณ `AbortController.abort()` หยุดการรันทันที (ปลุก execution ที่ `paused` อยู่ด้วย) |
| `POST` | `/api/executions/:id/resume` | ปลุก execution ที่อยู่ในสถานะ `paused` ให้ทำงานต่อใน execution เดิม (`{ retryFailed?: boolean }`, ค่าเริ่มต้น `true`) |
| `GET` | `/api/executions/:id/failure-summary` | คืนสรุป error แบบจัดกลุ่ม (`groups[]` พร้อม `count`, `itemIds`, `sampleItems`) เพื่อลดภาระการไล่อ่านทีละแถว |
| `GET` | `/api/executions/active` | รายการงานที่กำลังรัน/paused อยู่ (`active`) และงานที่เพิ่งจบใน 5 นาที (`recent`) พร้อมโหนดปัจจุบัน, `currentRowText`, ตัวนับ items และ `triggerType` |
| `GET` | `/api/executions/active/stream` | Global SSE stream broadcast (`active:snapshot` / `active:upsert` / `active:removed`) ให้ UI เห็นงานจาก MCP, Cron, Webhook และแท็บอื่นแบบ real-time |
| `GET` | `/api/executions/:id/stream` | SSE stream ส่ง events แบบ real-time (รองรับ `?after=` / `Last-Event-ID`, `execution:paused`, `execution:resumed`) — replay ได้ระหว่างรันและ 30 วิหลังจบ; หลังจากนั้น (หรือเมื่อ handle ถูกลบแล้ว) ส่งเฉพาะ `execution:finished` พร้อม `ExecutionSummary` |
| `GET` | `/api/executions` | ประวัติ Execution ทั้งหมด (Audit Logs — รองรับ `?workflowId=&projectId=&env=&status=&limit=`) |
| `GET` | `/api/executions/:id` | รายละเอียดเต็ม (`nodeRuns` + `itemLogs` พร้อม `steps[]`, `extra`, `patches[]` และ `originalMappedPayload`) — **Slim views (opt-in, ค่าเริ่มต้นยังเต็มเหมือนเดิม):** `?items=none` ไม่โหลด `execution_item_logs`/patches (`itemLogs: []`, `itemLogsOmitted: true`); `?outputs=capped` จำกัดขนาด `nodeRuns[].output` (ไม่ดึง `output_json` > 64 KB ออกจาก SQLite ใช้ `output_preview_json` + cap ≤ ~24 KB/โหนด พร้อมติด `outputCapped: true`, `outputFullBytes`, และ `nodeOutputsCapped: true`) ใช้โดย Frontend ตอนเปิด Workflow และ Watch finished task; `?outputs=none` ตัด `nodeRuns[].output` (คง `outputPreview`, `nodeOutputsOmitted: true`); ค่าอื่นได้ `400` — งาน 20k แถว: `items=none&outputs=capped` เหลือ **~52 KB (18 ms)** จากเดิม ~76 MB |
| `GET` | `/api/executions/:id/node-runs/:nodeId/output` | **Lazy single-node full output:** คืน `{ nodeId, executionId, output, outputFullBytes }` ของโหนดเดียวแบบเต็ม (ถ้าเป็น `loop` ที่ `_itemsExternalized: true` จะ reconstruct `items` ครบทุกแถวพร้อม Merge `extra` จาก `execution_item_logs` + `extra_json` อัตโนมัติ; คืน `404` หากไม่พบ execution หรือ node run; เคารพ RBAC/auth hook เดิมของ `/api/*`) ใช้เมื่อผู้ใช้กด Full JSON / Load Full Output หรือเปิด Field Mapper / SQL Query / Code Modal ที่มีต้นน้ำถูก cap |
| `GET` | `/api/executions/:id/items` | **Paged item logs** (`?offset=` default 0, `?limit=` default 200 / max 1000, `?status=` เช่น `failed`) เรียงเหมือน `itemLogs` ใน detail (`item_index`, `created_at`) ใช้ index `idx_item_logs_execution`; คืน `{ items, total (ตาม filter), totalAll, offset, limit, statusCounts }` — `statusCounts` นับทุก item log ของ execution (ทุก loop depth) ไม่ขึ้นกับ filter; ใช้โดย Execution Drawer (ดูงานที่จบแล้ว) และ Audit Logs แทนการโหลด detail เต็ม (20k แถว: หน้า 500 แถว ≈ 1.6 MB vs detail ≈ 135 MB); ค่าผิด → `400`, ไม่พบ execution → `404` |
| `PATCH` | `/api/executions/:id/items/:itemId` | แก้ loop item input (`mappedPayload` หรือ `setFields` + `reason`) พร้อมบันทึกประวัติถาวรลง `execution_item_patches` |
| `PATCH` | `/api/executions/:id/items` | แก้หลายแถวในครั้งเดียวแบบ atomic transaction (1–500 แถว) พร้อมบันทึก `execution_item_patches` |
| `GET` | `/api/executions/:id/export` | ดาวน์โหลดรายงาน `.xlsx` / `.csv` |

### Code Sandbox, SQL Query Preview & Custom Nodes
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/code/runtimes` | ตรวจความพร้อมของ Node.js & Python 3 runtime |
| `POST` | `/api/code/test` | รันทดสอบ JS / Python ใน sandbox ชั่วคราว |
| `POST` | `/api/sql/preview` | รัน Zero-HTTP Preview ของโหนด `sql_query` ใน isolated read-only `:memory:` SQLite sandbox พร้อมตัวกรอง `referenceId` และ `diagnostics` (คีย์ว่าง/ซ้ำ, duplicate output keys, orphan child rows, parents without children) |
| `GET / POST` | `/api/custom-nodes` | รายการ / สร้าง Custom Node |
| `GET / PUT / DELETE` | `/api/custom-nodes/:id` | อ่าน / แก้ไข / ลบ Custom Node |
| `POST` | `/api/custom-nodes/:id/test` | ทดสอบ Custom Node กับ `sampleInput` และ `params` |
| `POST` | `/api/custom-nodes/:id/review` | Human review (`approved` / `rejected`) |

### MCP Settings, Audit Telemetry & Server
| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET / PUT` | `/api/mcp/settings` | ดู/เปิด-ปิด MCP Server และอ่าน token |
| `POST` | `/api/mcp/settings/rotate-token` | หมุนสร้าง `mcp_...` Bearer token ใหม่ |
| `GET` | `/api/mcp/audit` | รายการ MCP Audit Logs พร้อมตัวกรอง (`toolName`, `rpcMethod`, `status`, `truncatedOnly`, `wasTruncated`, `innerTruncated`, `minChars`, `workflowId`, `executionId`, `search`, `from`, `to`, `limit`, `offset`) |
| `GET` | `/api/mcp/audit/stats` | สรุป Context Analytics: ปริมาณ chars/tokens, อัตรา truncation (`capMcpPayload` + inner compactor), Per-Tool P95/Avg/Max, และขนาด upfront schema ของ `tools/list` (`catalogStats`) |
| `GET` | `/api/mcp/audit/export` | ส่งออก MCP Audit Logs เป็น `.jsonl` (NDJSON พร้อม args/responseBody สำหรับวิเคราะห์ต่อ) หรือ `?format=csv` |
| `GET` | `/api/mcp/audit/:id` | รายละเอียดเต็มของ MCP call รวม `requestArgsJson` (redacted) และ `responseBody` ที่ส่งกลับเข้า context จริง |
| `DELETE` | `/api/mcp/audit` | ล้าง MCP Audit Logs ทั้งหมด หรือ `?olderThanDays=N` (Admin-only เมื่อเปิด Auth/RBAC) |
| `GET / POST` | `/mcp` | Streamable HTTP JSON-RPC 2.0 MCP endpoint (`initialize`, `tools/list`, `tools/call`) |

---

## 2. Built-in MCP Tools (37 Tools at `POST /mcp`)

ต้องส่ง `Authorization: Bearer <token>` ทุกครั้ง (ดู Guardrails เพิ่มเติมที่ [Security & Production Guardrails](../concepts/security-and-guardrails.md)) ทุกผลลัพธ์ของ `tools/call` ถูก serialize แบบ compact JSON (`JSON.stringify` ไม่มี indent) และมี response size guard (`capMcpPayload`, default cap `36,000` chars พร้อม `_truncated` + `_truncationHint`); ขนาด upfront `tools/list` schema ถูกกระชับเหลือ `< 20,000` chars (`~17.1 KB` สำหรับทั้ง 37 tools):

| Tool | Purpose | Guardrail |
| :--- | :--- | :--- |
| `get_workspace_context` | Combined Bootstrap ใน 1 call: คืน Connections (non-secret), API Wiki Shelves พร้อมรายการหน้าแบบ compact (`id`, `title`, `httpMethod`, `path`), Handbook page index (แนะนำ `nodes/reference` + `sdk/cheatsheet`), Custom Nodes summary และ `workflowCount` (opt-in `includeWorkflows: true`) | Read-only (**ไม่คืนค่า Secret / DB Password / ConnectionString**) |
| `list_connections` | ดู HTTP & Database Connections (`kind`, Base URL, `headerKeys`, DB dialect/host/database) | **ไม่คืนค่า Secret / DB Password / ConnectionString** |
| `inspect_db_schema` | ดูรายชื่อ Tables และ Columns ของ Database Connection (ถ้าไม่ส่ง `table` และมี >20 ตารางจะคืนสรุปแบบ compact พร้อม `columnCount`/`sampleColumns`) | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**) |
| `fetch_schema_sample` | ยิง `GET` สกัด Target Fields (รวม `array[]` itemFields) และ Data Path โดยตัด array ใน `sampleResponse` เหลือ 2 รายการพร้อม `_originalLength` | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**) |
| `list_custom_nodes` | ดูรายการ Code Custom Nodes และ Composite Components แบบ slim metadata (`codeLength`, `subGraphNodeCount`, ตัด raw `code`/`subGraph`/`sampleInput` เว้นแต่ `includeDetails: true`) | Read-only |
| `get_custom_node` | อ่านรายละเอียดเต็มของ Custom Node / Composite Component เดียวตาม `id` (รวม `code`, `subGraph`, `sampleInput`) | Read-only |
| `create_custom_node_draft` | สร้าง Code Node (`JS`/`Python`) หรือ Composite Component (`kind: 'composite'`, `inputPorts`, `outputPorts`, `subGraph`, `paramsSchema`) | บังคับ `reviewStatus = 'pending_review'` |
| `update_custom_node_draft` | แก้ไขโค้ด/สคีมา/Subgraph/Ports ของ Custom Node หรือ Component | รีเซ็ตเป็น `pending_review` เสมอ |
| `test_custom_node` | รันทดสอบ Code Node (Sandbox) หรือ Composite Component (`DEV`/`UAT` หรือ `dryRun: true`) | Stripped env + **บล็อก `PROD`** |
| `list_projects` | ดูรายการ Workflow Projects พร้อม `color` และ `workflowCount` | Read-only |
| `create_project` | สร้าง Workflow Project ใหม่ (`name`, `description`, `color`) | ตรวจชื่อซ้ำ (409 error) |
| `list_workflows` | ดูรายการ Workflow (กรองตาม `projectId` ได้) | Read-only |
| `get_workflow` | อ่าน Workflow Graph JSON พร้อม `nodeComments` — ค่าเริ่มต้น (`includeDataRows: false`) ตัดแถว `excel_input` (`_rowsOmitted`/`_rowCount`/`_sampleRows`) และย่อ `pinnedOutput`/`sampleResponse` ขนาดใหญ่ รองรับ `summaryOnly: true` (เฉพาะโหนด/เส้นเชื่อม/จำนวนคอมเมนต์ ไม่มี config), `draftId` (ดู Change Draft แยก), `nodeId` (เจาะดูโหนดเดียว+เส้นเชื่อม) และ `sampleRowLimit` (0–20) | Read-only (ไม่แก้ DB) |
| `create_or_update_workflow_draft` | สร้างหรือแก้ Workflow Graph เป็น Change Draft แยกจาก active workflow — รองรับการละ `node.position` และ `edge.id` (backend จัดพิกัดไม่ซ้อนทับด้วย shared `computeWorkflowAutoLayout` และสร้าง deterministic edge ID อัตโนมัติ, หรือบังคับด้วย `autoLayout: true`), คืนค่า `rows` ของ `excel_input` เดิมอัตโนมัติเมื่อส่ง `_rowsOmitted: true` หรือ `rows: []` (เว้นแต่ตั้ง `clearRows: true`) และลบ internal markers ก่อนคำนวณ diff | บังคับ `reviewStatus = 'pending_review'` |
| `patch_workflow_draft` | แก้ไข Workflow หรือ Change Draft (`draftId`) แบบ surgical (`upsertNodes`, `removeNodeIds`, `upsertEdges`, `removeEdgeIds`, `autoLayout`) โดยไม่ต้องส่ง graph ทั้งก้อน — shallow-merge `data`/`config` ของโหนดเดิม, ลบ dangling edges ของโหนดที่ถูกลบ, คงแถว `excel_input` และจัดพิกัดโหนดใหม่ที่ไม่ส่ง `position` อัตโนมัติ | ผ่าน `submitWorkflowChangeDraft()`, บังคับ `pending_review`, ไม่แก้ active workflow |
| `preview_field_mapper` | Preview โหนด `field_mapper` (รวม Multi-CSV join ตาม `referenceId`, default `limit: 5`, max `50`) พร้อม `diagnostics` ที่จำกัด array ละไม่เกิน 20 รายการพร้อม `counts` เต็ม | Pure preview (**ไม่ยิง HTTP และไม่สร้าง Execution Log**) |
| `preview_sql_query` | Preview โหนด `sql_query` ใน isolated read-only `:memory:` SQLite sandbox (default `limit: 5`, max `50`, `referenceId` filter, `availableReferenceIds` และ `diagnostics` จำกัด array ละ 20 พร้อม total counts) | Pure preview (**ไม่ยิง HTTP, ไม่เขียนไฟล์/DB, ไม่สร้าง Execution Log**) |
| `upload_spreadsheet_to_node` | Parse & อัปโหลด `.xlsx`/`.xls`/`.csv`/`.tsv` (`contentBase64` หรือ `csvText`, รองรับ `sheet` และ `append`) เข้าโหนด `excel_input` โดยตรง | บังคับ `reviewStatus = 'pending_review'` |
| `upload_file` | อัปโหลดไฟล์ binary/text (`contentBase64`) เข้า File Vault (`data/uploads/`) คืน `fileId` สำหรับใช้ใน `http_request` โหมด `multipart` | Max 50 MB + Safe filename |
| `list_uploaded_files` | ดูรายการไฟล์ใน File Vault (`id`, `originalName`, `mimeType`, `sizeBytes`) | Read-only |
| `run_workflow_dev` | สั่งรัน (`run_to_node`, `test_first_row`, `full`, `retry_failed` พร้อม step-level replay, `resume_incomplete`, `dry_run`) รองรับ `pauseOnError` + `pauseAfterFailures` และ **`inspectNodeIds[]`** (คืน capped output + Code `logs[]` ของโหนดที่ระบุกลับมาทันทีในรอบเดียว ไม่ต้องตามด้วย `get_execution_detail`); คืนสรุปแบบ ultra-compact | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD` และ `parentExecutionId` ที่เป็น `PROD`**) |
| `get_execution_detail` | ดูผล execution แบบ compact (`nodeRuns` พร้อม `outputPreview` ที่ตัดซ้ำและอ้างอิง `_total` จริง; ถ้าส่ง `nodeId` จะคืนเฉพาะโหนดนั้นพร้อม capped `output` + Code `logs[]` โดย `loop` output ย่อ `items[].steps[]` เหลือ summary fields เพื่อไม่ให้โดน inner truncation; `itemLogs` แบ่งหน้าด้วย `itemFilter`/`itemLimit` 1–50/`itemOffset` และรองรับ **`itemView: "summary" \| "full"`** เพื่อคืนเฉพาะฟิลด์สรุปรายแถวโดยไม่มี request/response body) | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**), mask secret headers อัตโนมัติ |
| `get_failure_summary` | สรุป error แบบจัดกลุ่ม (ตามโหนดที่พัง, HTTP status, error code/field, normalized message) พร้อม `itemIds` ทั้งกลุ่มและ `sampleItems` | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**) |
| `wait_for_execution` | รอแบบ event-driven จนจบ, `paused`, fail ถึงเกณฑ์ `stopOnFailCount`, หรือ timeout แล้วคืนสถานะ + `failureSummary` ในคำสั่งเดียว | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**) |
| `list_active_executions` | ดูรายการงานที่กำลังรัน/paused และเพิ่งจบพร้อม progress ล่าสุด | กรองเฉพาะ non-PROD (**ซ่อน `PROD`**) |
| `patch_execution_item` | แก้ loop item input (`loop.item` ผ่าน `mappedPayload` หรือ `setFields`) ทีละแถว พร้อมบันทึกประวัติถาวรใน `execution_item_patches` | บังคับ `reason`, ห้ามแก้แถว `success`, **บล็อก `PROD`** |
| `patch_execution_items` | แก้ loop item input (`loop.item`) หลายแถวพร้อมกัน (1–500 แถว) แบบ atomic transaction พร้อมบันทึกประวัติถาวร (`previousPayload`, `nextPayload`, `changedPaths`, `reason`, `patchedBy='mcp'`) | บังคับ `reason`, ห้ามแก้แถว `success`, **บล็อก `PROD`** |
| `resume_execution` | สั่งรันต่อ execution ที่อยู่ในสถานะ `paused` ใน execution เดิม (`retryFailed: true` รันซ้ำแถวที่แก้แล้วพร้อม step-level replay ก่อนต่อแถวที่เหลือ) | `DEV`/`UAT` เท่านั้น (**บล็อก `PROD`**) |
| `list_wiki_shelves` | ดูรายชื่อชั้นหนังสือ API Wiki ทั้งหมดพร้อม `pageCount`, `unverifiedCount`, `connectionId` และ `overviewNotes` | Read-only (Progressive Disclosure) |
| `create_wiki_shelf` | สร้างชั้นหนังสือใหม่ (เช่น `Kissflow API`) และผูก `connectionId` ได้ | ห้ามลบชั้นหนังสือผ่าน MCP |
| `search_wiki_pages` | ค้นหาหน้า Wiki (กรองตาม `shelfId`, `query`, `section`, `pageType`, `source`, `method`, `tag`, `verificationStatus`) คืน index แบบประหยัด token | Read-only |
| `get_wiki_page` | อ่านรายละเอียดเต็มของหน้า Wiki เดียว (`id`) หรือ batch สูงสุด 10 หน้า (`ids[]`) พร้อม Markdown, Sample Request/Response JSON, headers/params (ละ `usages` โดยค่าเริ่มต้น เว้นแต่ `includeUsages: true`; คืน `missingIds` โดยไม่พังทั้ง batch) | Read-only |
| `create_or_update_wiki_page` | สร้างหรืออัปเดตหน้า Guide/Endpoint (รองรับ `rawDevToolsSnippet` cURL/fetch ด้วย) | **ห้ามลบผ่าน MCP**, auto-mask secrets, บังคับ `ai_draft` / `updated_by_ai` + เก็บ revision เดิมอัตโนมัติ |
| `list_node_comments` | อ่าน Comment Thread ของโหนดใน Workflow | Read-only |
| `add_node_comment` | โพสต์คอมเมนต์ของ AI Agent (`authorType: 'agent'`) ลงบนโหนดใน Workflow | เขียนเฉพาะ `workflow_node_comments` (**ไม่แก้ `graphJson` และไม่ทำให้สถานะ `approved` ของ PROD หลุด**) |
| `list_handbook_pages` | Lists Built-in Handbook pages (`id`, `title`, `group`, `tags`); optional `group` filter, e.g. `"Code SDK"` | Read-only |
| `get_handbook_page` | Reads one Handbook page by `id` or batches up to 10 pages via `ids[]` (e.g. `ids: ['nodes/reference', 'sdk/cheatsheet']`). Single unknown `id` throws listing valid ids; batch mode returns `missingIds` + `validIds` without failing the batch. | Read-only |
