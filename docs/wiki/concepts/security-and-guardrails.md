---
title: Security & Production Guardrails
type: concept
updated: 2026-12-08
source_files:
  - apps/backend/src/security/crypto.ts
  - apps/backend/src/services/codeRunner.ts
  - apps/backend/src/services/dbDriverService.ts
  - apps/backend/src/engine/executor.ts
  - apps/backend/src/engine/prodGuardrails.ts
  - apps/backend/src/routes/mcp.ts
  - apps/backend/src/routes/workflows.ts
---

# Security & Production Guardrails

กฎความปลอดภัยต่อไปนี้เป็น **Invariants ที่ห้ามลดระดับเด็ดขาด** (สอดคล้องกับ [AGENTS.md](../../../AGENTS.md))

---

## 1. Secret Encryption & Zero-Leak Audit Masking

ไฟล์หลัก: `apps/backend/src/security/crypto.ts`

- **Encryption at Rest (`AES-256-GCM`):**
  - Header ของทุก HTTP Connection (`connection_envs.headers_encrypted`), Database credentials (`connection_envs.db_config_encrypted` รวม `password` และ `connectionString`), MCP Bearer Token (`app_settings['mcp_token_encrypted']`), และ Incoming Webhook Token (`workflows.webhook_token_encrypted`) ถูกเข้ารหัสด้วย `encryptText()` ในรูปแบบ `enc:v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`
  - Key derivation: ใช้ `SHA-256(process.env.APP_SECRET_KEY)` หากกำหนดใน env; มิฉะนั้นสร้างไฟล์สุ่ม 32-byte ที่ `<DATA_DIR>/.secret.key` (mode `0600`)
- **Database SQL Injection & Accidental Wipe Guards (`dbDriverService.ts`):**
  - ทุก Table/Column identifier ใน CRUD mode (`select`/`insert`/`update`/`delete`) ผ่าน strict allowlist regex (`^[a-zA-Z_][a-zA-Z0-9_$]*$`) และ dialect quoting (`"col"`, `` `col` ``, `[col]`); ทุกค่าข้อมูลและ `:paramName` ใน `raw_sql` ถูกส่งแบบ parameterized bind parameters เท่านั้น
  - `UPDATE` และ `DELETE` บังคับต้องมีเงื่อนไข `WHERE` อย่างน้อย 1 ข้อเสมอ เว้นแต่ผู้ใช้เปิด `allowBulkWithoutWhere: true` โดยเจตนา
- **Audit Masking (`maskHeadersForAudit`):**
  - Header ที่ถูกทำเครื่องหมาย `isSecret: true` **หรือ** ชื่อคีย์ตรงกับ regex `/(key|token|auth|secret|password|cookie|signature)/i` จะถูก mask เป็น `abc****wxyz` (หรือ `******` ถ้าสั้น ≤ 6 ตัวอักษร) ก่อนเขียนลง `execution_item_logs` (รวมถึงทุก step ใน `steps_json`) หรือส่งกลับจาก `/api/schema/fetch-sample`
- **Opt-In Multi-User Auth & RBAC (`apps/backend/src/services/authService.ts`):**
  - เก็บรหัสผ่านด้วย `crypto.scryptSync` + 16-byte random salt (`timingSafeEqual`) และเก็บ Session Token แบบ SHA-256 hash ในตาราง `sessions` (7-day TTL, `HttpOnly; SameSite=Lax` cookie หรือ `Authorization: Bearer`)
  - Default `auth_enabled = 'false'` สำหรับ Local Single-User Docker; เมื่อ Admin เปิดใช้งานจะบังคับ RBAC 3 ระดับ (`admin`, `builder`, `operator`) และบันทึก `triggered_by` บนทุก Execution
- **PROD-Safe Pinned Data & Dry-Run:**
  - `data.pinnedOutput` ถูกเพิกเฉยอัตโนมัติเมื่อ `env === 'PROD'` เพื่อป้องกันไม่ให้ข้อมูลทดสอบลัดวงจรในระบบจริง; `mode: 'dry_run'` ไม่ส่ง HTTP ออกภายนอกเลย
- **Secret-Safe Exports & MCP:**
  - `GET /api/workflows/:id/export` ส่งออกเฉพาะ `connectionRefs[].headerKeys` (ชื่อคีย์เท่านั้น ไม่มีค่า Secret) และรองรับ `?stripRows=true` เพื่อล้างข้อมูลแถว Excel (PII)
  - MCP `list_connections` ส่งคืนเฉพาะชื่อ `headerKeys` เช่นเดียวกัน

---

## 2. Isolated Code Sandbox (`apps/backend/src/services/codeRunner.ts`)

ทั้งโหนด `code` และ `custom_node` รันโค้ดผู้ใช้ใน child process แยก ไม่รัน `eval` ใน main Fastify process:

| Runtime | Command | Env Passed | Protections |
| :--- | :--- | :--- | :--- |
| **JavaScript** | `process.execPath` (`node -e ...`) | `{ NODE_NO_WARNINGS: '1', TZ }` *(stripped — ไม่มี `APP_SECRET_KEY`)* | `timeoutMs` (500–60,000ms), `AbortSignal` kill, `CODE_MAX_OUTPUT_MB` (default 128 MB, 1–1024, นับเป็น bytes) |
| **Python 3** | `python3 -I -c ...` *(isolated mode)* | `{ PYTHONIOENCODING: 'utf-8', PATH }` *(stripped)* | `timeoutMs` (500–60,000ms), `AbortSignal` kill, `CODE_MAX_OUTPUT_MB` (default 128 MB, 1–1024, นับเป็น bytes) |


**Payload slimming (Issue #14):** `buildCodeStdinPayload()` ส่งเฉพาะข้อมูลที่โค้ดอ่านได้ลง stdin ของ child — (1) เข้ารหัสด้วย reference-sharing JSON (`services/codePayloadCodec.ts`: object/array ที่ถูกอ้างหลายครั้งถูกเขียนครั้งเดียวด้วย `{"$__def"}` และอ้างด้วย `{"$__ref"}`; ถ้าข้อมูลผู้ใช้มี key `$__def`/`$__ref`/`$__enc` จะ fallback เป็น JSON ธรรมดา) ทั้ง JS และ Python runner ถอดรหัสก่อนรันโค้ด, (2) ส่ง `nodes` / `context` เฉพาะเมื่อโค้ดมีคำว่า `nodes` / `context` (ตัดเฉพาะบรรทัดที่เป็น comment ทั้งบรรทัด `//` หรือ `#`; ตรงใน string ก็นับว่าใช้ จึงรองรับ `globalThis['nodes']`; `eval` ของชื่อที่คำนวณไม่รองรับ), (3) ส่ง `originalRows` เฉพาะโหมด legacy `per_item` หลายแถว. ผลข้างเคียงที่ยอมรับ: `item` กับ `originalRow` อาจเป็น object เดียวกันใน child (ตรงกับที่ executor ทำใน process เดียวกันอยู่แล้ว) จึงการแก้ `item` ใน legacy per-item มองเห็นผ่าน `originalRow`; มี test ล็อกพฤติกรรมนี้. stdout ถูกเก็บเป็น `Buffer[]` และ decode ครั้งเดียวตอนจบ เพื่อไม่ให้อักขระหลายไบต์ (เช่นไทย) ที่ตกคร่อม pipe chunk กลายเป็น U+FFFD.

---

## 3. Production (`PROD`) Execution Guardrails

บังคับใช้ใน Backend `startWorkflowExecution()` (`apps/backend/src/engine/executor.ts`) — ไม่ใช่แค่ฝั่ง UI:

1. **Human-in-the-Loop Approval Gate (Recursive):**
   - เมื่อ `env === 'PROD'`, หาก `workflow.reviewStatus !== 'approved'` หรือมี `custom_node` ใดในกราฟ (รวมถึง Composite Components ที่ซ้อนอยู่ข้างใน) ที่มี `reviewStatus !== 'approved'` → **Reject ทันที (`HTTP 400`)**
2. **Explicit Confirmation Gate (`HTTP 409`, Deep Scan):**
   - `inspectProdRiskDeep()` (`apps/backend/src/engine/prodGuardrails.ts`) ตรวจหาทั้งโหนด `http_request` ที่ใช้ method `POST`/`PUT`/`PATCH`/`DELETE`, โหนด `db_operation` ที่เป็น mutating (`insert`/`update`/`delete`/mutating `raw_sql`), และสแกนลึกเข้าไปใน `subGraph` ของทุก Composite Component
   - หากพบและไม่ได้ส่ง `confirmProd: true` → คืน **`HTTP 409`** พร้อม `requiresProdConfirmation: true` และรายการ `mutatingActions` ให้ UI แสดง `ProdConfirmModal`
3. **Run-Only Lock Mode (`workflows.isLocked`):**
   - เมื่อล็อก Canvas ผู้ปฏิบัติงานอัปโหลดไฟล์ Excel / กรอก Manual Form และสั่งรันได้ แต่ไม่สามารถแก้โครงสร้างกราฟ URL หรือโค้ดได้

---

## 4. MCP Server Guardrails (`apps/backend/src/routes/mcp.ts`)

- **Authentication:** ทุก `POST /mcp` ต้องตรวจ `mcp_enabled === true` และ `Authorization: Bearer <token>` เทียบกับ token ที่ถอดรหัสจาก `app_settings` (ไม่ผ่านคืน `401` / `403`)
- **Strict `PROD` Block:** Tool `inspect_db_schema`, `fetch_schema_sample`, `run_workflow_dev` (รวมถึง `parentExecutionId` ที่เป็น `PROD`), `get_execution_detail`, `get_failure_summary`, `wait_for_execution`, `patch_execution_item`, `patch_execution_items`, `resume_execution`, และ `list_active_executions` อนุญาตเฉพาะ `DEV` / `UAT` เท่านั้น — หากอ้างอิง `PROD` จะคืน `isError: true` (หรือกรองออก) ทันที
- **Permanent Payload Patch Audit Trail:** การแก้ payload ผ่าน MCP (`patch_execution_item` / `patch_execution_items`) บังคับระบุ `reason`, ห้ามแก้แถวที่ `status === 'success'` แล้ว, และบันทึกค่าเดิม (`previous_payload_json`), ค่าใหม่ (`next_payload_json`), `changed_paths_json`, `reason`, `patched_by = 'mcp'`, และเวลาลงตาราง `execution_item_patches` แบบถาวรไม่ให้ audit log เดิมหาย
- **Mandatory Pending Review:** ทุก Custom Node หรือ Workflow ที่สร้าง/แก้ไขผ่าน MCP (`create_custom_node_draft`, `update_custom_node_draft`, `create_or_update_workflow_draft`) ถูกบังคับตั้งค่า `reviewStatus = 'pending_review'` และ `createdBy = 'mcp-agent'` เสมอ

### Related Pages
- [REST API & MCP Reference](../architecture/api-and-mcp-reference.md)
- [Execution Engine & Nested Loops](./execution-and-nested-loops.md)
- [Database & Storage](../architecture/database-and-storage.md)
