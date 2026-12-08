---
title: Architecture Decision Records (ADR)
type: decision
updated: 2026-12-08
---

# Architecture Decision Records (ADR)

บันทึกเหตุผลของการตัดสินใจทางสถาปัตยกรรมสำคัญ เพื่อให้คนและ AI Agent เข้าใจ "ทำไมถึงออกแบบแบบนี้" ก่อนแก้ไขโค้ด

---

## ADR-001: Built-in `node:sqlite` + Drizzle `sqlite-proxy`
- **Status:** Accepted
- **Context:** แอปต้อง build Docker (`node:24-slim`) ได้เร็วและย้ายข้าม Windows/Linux ได้โดยไม่ติดปัญหา compile native C++ addon (`better-sqlite3` / `node-gyp`).
- **Decision:** ใช้ `DatabaseSync` จาก built-in `node:sqlite` ของ Node.js 24 คู่กับ `drizzle-orm/sqlite-proxy` + WAL mode และทำ idempotent `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE` migration ตอน boot ใน `apps/backend/src/db/index.ts`.
- **Consequences:** Zero native build, Docker image เล็กและเสถียร; ต้องคง `sanitizeParams()` (แปลง boolean → `0`/`1`) และ `stmt.setReturnArrays(true)` ไว้เสมอ.

---

## ADR-002: Shared-First Logic in `@api-ops/shared`
- **Status:** Accepted
- **Context:** Frontend ต้องแสดง Dry-run preview (Field Mapper, Loop Boundaries, Upstream Variables, Live Expression Preview) ให้ตรงกับผลรันจริงของ Backend 100%.
- **Decision:** วาง pure logic ทั้งหมดไว้ใน `packages/shared/src/` (`types`, `expression`, `upstreamContext`, `loopScope`, `schemaExtractor`, `fieldMapperEngine`, `conditionEvaluator`) แล้ว import ใช้ร่วมกันทั้ง Backend และ Frontend.
- **Consequences:** ไม่เกิด drift ระหว่าง UI กับ Engine; ทุกครั้งที่แก้ `packages/shared/src/` ต้อง rebuild `@api-ops/shared` (`npm run build`).

---

## ADR-003: Immutable `loop.item` + Flowing `{{input}}` + n8n-Style Upstream Context
- **Status:** Accepted (2026-11-25)
- **Context:** เดิม `HTTP Request` default `bodyExpression` เป็น `{{loop.item}}` ทำให้พังเมื่อต่อสายนอก Loop (`A → B → C`) และใน Loop โหนด `Code` เคยแอบเขียนทับ `loop.item` แบบมีเงื่อนไข (`!lastHttp`) อีกทั้งจบ Loop ไม่ได้เก็บ `lastOutput` แยกต่อโหนดและ Variable Picker โชว์แค่รหัส ID แบบแบน.
- **Decision:**
  1. เพิ่ม `{{input}}` / `{{$input}}` แทนข้อมูลที่ไหลมาจากโหนดก่อนหน้าโดยตรง (คำนวณร่วมกันผ่าน `deriveFlowOutput()` และ pass-through ผ่าน `if_condition`) และตั้งเป็น default `bodyExpression` ของ `http_request` ใหม่
  2. คง `{{loop.item}}` ให้เป็น item แท้ของ Loop เสมอ (ไม่ถูกโหนดอื่นทับ)
  3. ใช้ `{{nodeId.path}}` เป็น canonical expression ใน Picker เพื่อไม่ให้พังเมื่อเปลี่ยน Label พร้อมรองรับ `{{$("Node Label").path}}` / `{{$node["Node Label"].path}}` ด้วย
  4. เก็บ `lastOutput` แยกต่อทุก body node ใน Loop และจำกัด `run_to_node` ภายใน Loop ให้รันเฉพาะ Row 1 ถึง `targetNodeId`
- **Consequences:** ต่อสาย `A → B → C` ได้เหมือน n8n ทั้งใน/นอก Loop, ย้อนดู/เลือกค่าจากโหนด A ได้ง่ายจากชื่อ Label, และยังคง backward compatibility 100% กับ workflow เดิมที่ใช้ `{{loop.item}}`.

---

## ADR-004: Strict Human-in-the-Loop & `PROD` Isolation for AI/MCP
- **Status:** Accepted
- **Context:** ระบบมี Built-in MCP Server ให้ AI Agent ภายนอกช่วยร่าง Custom Node, ร่าง Workflow และทดสอบ API อัตโนมัติได้ จึงต้องกันไม่ให้ AI ยิงหรือแก้ระบบ `PROD` โดยพลการ.
- **Decision:** บล็อก `env === 'PROD'` ที่ชั้น MCP tools เสมอ, บังคับ `reviewStatus = 'pending_review'` ทุกครั้งที่ AI สร้าง/แก้, และบังคับเช็ก `reviewStatus === 'approved'` + `confirmProd: true` (`HTTP 409`) ใน `startWorkflowExecution()` บน Backend.
- **Consequences:** AI Agent ทำงาน end-to-end บน `DEV`/`UAT` ได้อิสระ แต่ Production มี human gate ครบทุกชั้น.

---

## ADR-005: Child-Process Sandbox with Stripped Env for Code Execution
- **Status:** Accepted
- **Context:** ผู้ใช้และ AI สามารถเขียนโค้ด JS/Python รันในโหนด `code` และ `custom_node` ได้ ซึ่งต้องป้องกันไม่ให้โค้ดอ่าน `APP_SECRET_KEY` หรือค้าง infinite loop จน server ล่ม.
- **Decision:** รันโค้ดผ่าน `child_process.spawn` (`node -e` / `python3 -I -c`) ด้วย stripped environment variables, บังคับ `timeoutMs`, `AbortSignal`, และจำกัด stdout สูงสุด 15 MB (ต่อมาปรับเป็นค่าที่ตั้งได้ `CODE_MAX_OUTPUT_MB`, default 128 MB — ดู ADR-015).
- **Consequences:** ปลอดภัยจาก secret env leak และ hang; Python 3 ถูกติดตั้งแบบ lightweight ใน `Dockerfile` runtime stage.

---

## ADR-006: Live Flow-Ordered `#1..#N` Step Numbers + Visual Pill Tokens over Canonical `{{nodeId.path}}`
- **Status:** Accepted (2026-11-25 — updated to dynamic flow-ordered renumbering)
- **Context:** ผู้ใช้งานสาย Ops/Low-code รู้สึกว่าการพิมพ์หรืออ่าน `{{http_9a2f.body.data.id}}` ยากและมองไม่ชัดว่ามาจากกล่องไหนบน Canvas และคาดหวังให้เลข `#1..#N` เรียงตามลำดับการไหลจริงไม่ข้ามเลขเมื่อลบหรือแทรกโหนด.
- **Decision:** คำนวณเลขลำดับ `#1..#N` สดผ่าน shared `resolveNodeNumbers(nodes, edges)` (topological flow + ไล่ใน Loop `item` body แบบ recursive ก่อนขา `done`, ข้าม `sticky_note`, เรียง tie ซ้าย→ขวา บน→ล่าง), แสดงตัวแปรในช่องกรอกเป็น **Inline Colored Pill** (`[ #3 POST User › id × ]`) พร้อมชี้เมาส์ไฮไลต์โหนดบน Canvas และลากวางจาก 2-Pane Picker / 3-Pane Expand Modal โดยข้างใต้ยังคงเก็บ canonical `{{nodeId.path}}`.
- **Consequences:** เลขเรียง `1..N` ตามลำดับจริงเสมอไม่มีเลขแหว่ง, Pill ทุกอันอัปเดตเลขให้ตรงทันที, ไม่พังเมื่อเปลี่ยนชื่อ Label หรือจัดเรียงกราฟใหม่, และเข้ากันได้ 100% กับ workflow เดิมและ MCP tools.

---

## ADR-007: Opt-In Multi-User RBAC & PROD-Safe Pinned Data / Dry-Run
- **Status:** Accepted (2026-11-25)
- **Context:** ทีมองค์กรต้องการแยกสิทธิ์ `admin` / `builder` / `operator` และบันทึกผู้สั่งรัน (`triggeredBy`), แต่การบังคับ login ทันทีจะทำให้ผู้ใช้ Docker แบบ single-user หรือ test suite เดิมใช้งานลำบาก อีกทั้งฟีเจอร์ Pin Sample Data ต้องไม่มีทางเผลอลัดวงจรบน Production.
- **Decision:**
  1. เก็บ `auth_enabled` ใน `app_settings` โดย default เป็น `'false'` (seed บัญชี `admin` อัตโนมัติด้วย scrypt+salt hash) เมื่อ Admin กดเปิดจึงบังคับ cookie/Bearer session + RBAC middleware บน `/api/*` (ยกเว้น `/api/health`, `/api/auth/*`, `/api/hooks/*`, `/mcp`)
  2. บังคับใน `executor.ts` ให้ `data.pinnedOutput` ทำงานเฉพาะ `env !== 'PROD'` เท่านั้น และให้ `mode: 'dry_run'` ไม่ยิง HTTP ออกภายนอกเลย (คืน `httpStatus: 0` + masked headers + resolved payload)
- **Consequences:** ใช้งาน local Docker ได้ทันทีโดยไม่ติดหน้า login, เปิด RBAC ได้ในคลิกเดียวสำหรับทีม, และ Production ปลอดภัยจากทั้ง accidental pinned data และการยิงจริงก่อนตรวจ Dry-Run.

---

## ADR-008: ComfyUI-Style Composite Component Nodes & Pure-JS Multi-Dialect Database Operations
- **Status:** Accepted (2026-11-28)
- **Context:** ผู้ใช้ต้องการสร้าง Custom Node ที่ทำหน้าที่เฉพาะทางระดับ Business/Database (เช่น เพิ่มข้อมูลเข้า DB อย่างปลอดภัย, ลบข้อมูลตามเงื่อนไข, หรือรวมชุดโหนดหลายตัวเป็น Component เดียวแบบ ComfyUI Subgraph) แล้วนำมาต่อสาย reuse ข้ามหลาย Workflow โดยยังต้องรักษา PROD guardrails, zero native C++ addon builds ใน Docker (`node:24-slim`), และการแยก credential ตาม `DEV`/`UAT`/`PROD`.
- **Decision:**
  1. ขยาย `connections` (`kind: 'http' | 'database'`) + `connection_envs.db_config_encrypted` (AES-256-GCM) เพื่อให้ Database Connection ใช้ระบบสลับ `DEV`/`UAT`/`PROD`, RBAC, Export/Import remapping และ Zero-Secret MCP เดียวกับ HTTP Connection; เลือกใช้ pure-JS drivers (`pg`, `mysql2`, `mssql`) + built-in `node:sqlite` (`DatabaseSync`) เพื่อไม่พึ่ง C++ native compilation
  2. เพิ่มโหนด `db_operation` (Parameterized CRUD + `:param` Raw SQL + identifier allowlist + WHERE guard) และขยาย `custom_nodes` ด้วย `kind: 'code' | 'composite'` + `inputPorts` + `outputPorts` + `subGraph` พร้อมโหนดขอบเขต `component_input` / `component_output` ที่รัน recursive ได้ (depth ≤ 6, cycle guard) และรองรับ multi-port branch pruning
  3. อัปเกรด `inspectProdRiskDeep()` และ `assertCustomNodesApprovedRecursive()` ให้สแกนลึกเข้าไปใน `subGraph` ของทุก Composite Component เพื่อไม่ให้ mutating DB/HTTP actions หรือ AI drafts หลุดรอดจาก PROD gate
- **Consequences:** ผู้ใช้สามารถสร้าง/จัดกลุ่ม Component เฉพาะทาง (เช่น `DB: Add Customer (Safe)`, `DB: Delete Customer by Email`) ดับเบิลคลิกเจาะแก้ไส้ในบน Canvas และต่อสายแบบ ComfyUI multi-port ได้ทันที พร้อม Demo SQLite (`demo-ops.db`) ที่ทดสอบได้ทันทีตั้งแต่เปิดแอป.

---

## ADR-009: Workflow Projects (Global Shared Resources) & Multi-CSV Extension on `field_mapper`
- **Status:** Accepted (2026-11-29)
- **Context:** ผู้ใช้ต้องการจัดหมวดหมู่ Workflow ตามโปรเจกต์เพื่อจัดการและกรอง Audit Logs ได้ง่ายโดยไม่ต้องสร้าง Connections/Components ซ้ำทุกโปรเจกต์ และต้องการประกอบ 1 JSON payload ต่อแถวตารางหลักจากหลาย CSV (เช่น 5 ไฟล์) พร้อมฟิลด์ array ลูก (เช่น `recipients[]`, `attachments[]`) โดยไม่ทำให้ workflow เดิมพังและพร้อมรับผลจากโหนด SQL Query ในเฟส 2.
- **Decision:**
  1. เพิ่มตาราง `projects` + `workflows.project_id` (nullable, `ON DELETE SET NULL`) โดยคง Connections, Custom Components และ Mapping Presets เป็น Global Shared และลบ Project จะย้าย workflows กลับเป็น `Unassigned` อย่างปลอดภัยเสมอ
  2. ขยาย `field_mapper` เดิมด้วย optional `inputPorts`, `primaryPortId`, `primaryKeyColumn`, `failOnOrphanChildRows`, `arrayMappings` (และ `itemType`/`itemFields` บน `TargetField`) + shared `applyMultiTableFieldMappings()` ที่ pre-group แต่ละตารางลูกด้วย text key (`normalizeJoinKey` รักษาเลขศูนย์นำหน้า `00127`) ก่อนประกอบ payload เพื่อป้องกัน Cartesian product, รองรับ child reuse + row filter, `[]`/`omit`, และ strict runtime error เมื่อคีย์หลักว่างหรือซ้ำ
- **Consequences:** Workflow เดิมทำงานเหมือนเดิม 100%, ต่อหลาย CSV เข้า `field_mapper` ผ่านขาพอร์ตที่มีชื่อหรือขา `+ CSV` ได้ทันที, Preview ฝั่ง Frontend กับ Runtime ฝั่ง Backend ใช้ shared engine เดียวกันตรง 100%, และพร้อมต่อ `sql_query` เข้าหลัง/หน้าได้ในเฟส 2.

---

## ADR-010: API Wiki Bookshelf Governance & Hybrid Node Note vs Comment Table Separation
- **Status:** Accepted (2026-11-29)
- **Context:** ทีมงานต้องทำงานกับ Undocumented/Shadow API ที่แงะจาก Browser DevTools Network Tab (เช่น Kissflow internal endpoints) และต้องการให้ AI Agent อ่าน-เขียนเอกสาร API และอ่าน-คอมเมนต์บนแต่ละโหนดได้โดยไม่ทำลาย PROD security guardrails หรือทำให้ Workflow ที่ `approved` / `isLocked` หลุดสถานะ
- **Decision:**
  1. **API Wiki (`wiki_shelves`, `wiki_pages`, `wiki_page_revisions`):** แยกเอกสารตาม Bookshelf (ผูก `connectionId` ได้), รองรับ Hybrid `guide` + `endpoint` spec + DevTools `Copy as cURL/fetch` parser พร้อม auto-mask secrets (`curlParser.ts`), ให้ Agent สร้าง/อัปเดตได้ทันทีผ่าน MCP (ห้ามลบผ่าน MCP) โดยติดป้าย `ai_draft` / `updated_by_ai` และเก็บ revision snapshot อัตโนมัติก่อนทับทุกครั้งเพื่อให้คนกด Verify หรือ Revert ได้
  2. **Hybrid Node Documentation (`node.data.note` vs `workflow_node_comments`):** เก็บ `note` + `showNoteOnCanvas` ไว้ใน `WorkflowNode.data` (`graphJson`) เพื่อให้ติดไปกับ Version Diff/Copy/Paste และอ่านพร้อมกราฟ ส่วน Comment Thread แยกเก็บในตาราง `workflow_node_comments` เพื่อให้คน (`operator`/`builder`/`admin`) และ AI Agent (`add_node_comment`) คอมเมนต์บน Workflow ที่ Lock หรือ PROD Approved แล้วได้โดยไม่แก้ `graphJson` และไม่ invalidate `reviewStatus` (และแนบกลับเข้าไปใน MCP `get_workflow` และ `.workflow.json` Export/Import อัตโนมัติ)
- **Consequences:** Agent ค้นสเปก API ลับได้แม่นยำขึ้นแบบประหยัด token (Progressive Disclosure), เอกสารไม่รั่วไหล secret, และทีม/AI คุยกันบนโหนด PROD ได้อย่างปลอดภัยโดยไม่ทำลายสถานะการอนุมัติ.

---

## ADR-011: Sandboxed In-Memory `node:sqlite` Engine for Multi-CSV `sql_query` Node (Issue #2 Phase 2)
- **Status:** Accepted (2026-11-30)
- **Context:** Issue #2 ต้องการโหนด **SQL Query** สำหรับรวมข้อมูลหลาย CSV ด้วย `SELECT`, CTE, `JOIN`, และการรวมเป็น JSON array (`recipients[]`, `attachments[]`) โดยต้องส่งต่อเป็น JSON array/object แท้ไปยัง `field_mapper` / `loop` / `http_request` และต้องแยก isolation ชัดเจน (อ่านได้เฉพาะตารางที่ต่อเข้า, จำกัดเวลา/ทรัพยากร, ปิด write/ไฟล์ภายนอก/เครือข่าย/DB ของแอป) และเข้ากันได้กับ repo + Docker (`node:24-slim`) โดยไม่พึ่ง native C++ addon.
- **Decision:**
  1. เลือกใช้ **SQLite 3.53 (`node:sqlite` `DatabaseSync`)** ที่มากับ Node.js 24 แบบ built-in (รองรับ `json_group_array`, `json_object`, `json()`, `json_extract`, `json_each`, CTE, Window Functions และ `setAuthorizer` โดยไม่ต้องติดตั้ง native addon เพิ่มใน Docker)
  2. รันใน **child process แยก** (`--max-old-space-size=256`, stripped env, `timeoutMs`, `AbortSignal`, 15 MB output cap) ด้วยฐานข้อมูล `:memory:` (`allowExtension: false`, `defensive: true`, `PRAGMA trusted_schema = OFF`, `PRAGMA temp_store = MEMORY`, `PRAGMA max_page_count = 16384`) และล็อก 3 ชั้นก่อนรัน SQL ผู้ใช้: shared read-only single-statement validator (`validateReadOnlySqlQuery`) + `PRAGMA query_only = ON` + `db.setAuthorizer(...)` (อนุญาตเฉพาะ `SELECT`/`RECURSIVE`/`READ` ตาราง main ที่ไม่ใช่ `sqlite_master`/`sqlite_schema` และบล็อก `load_extension`/`readfile`/`writefile`) พร้อม streaming `stmt.iterate()` จำกัด `maxRows`
  3. สร้างคอลัมน์แบบ untyped (`NONE` affinity) เพื่อให้ค่าข้อความอย่าง `"00127"` คงเป็น TEXT ไม่ถูกตัดเลขศูนย์นำหน้า, แปลงสตริง JSON array/object (`[...]`/`{...}`) กลับเป็น JS Array/Object แท้ (`parseSqlOutputJsonValues`) เพื่อส่งต่อเข้า `field_mapper` / `loop` / `http_request` เป็น JSON จริงตลอดทาง, และใช้ shared `computeSqlQueryDiagnostics()` รายงาน empty/duplicate primary key, duplicate output key (จับ Cartesian join), orphan child rows และ parents without children
- **Consequences:** Zero extra dependencies, Docker build เร็วและเสถียร 100%, ได้ผล JSON payload ตรงกับ Visual Mapping ทุกประการ, และปลอดภัยระดับ OS/engine sandbox ทั้งในการ preview (0 HTTP calls) และตอนรันจริง.

---

## ADR-012: Separate AI Change Drafts, Secret-Safe Visual Diff, Zero-HTTP Trace Preview & Approval Fingerprint Invalidation (Issue #3)
- **Status:** Accepted (2026-12-01)
- **Context:** ก่อนหน้านี้เมื่อ AI Agent เรียก MCP `create_or_update_workflow_draft` พร้อม `id` ของ workflow เดิม ระบบเขียนทับ `workflows.graph_json` โดยตรง ทำให้คนตรวจเทียบค่าก่อน/หลังบน canvas ไม่ได้, ไม่เห็นผลกระทบถ้าเปลี่ยนปลายทาง `UAT → PROD`, ไม่มีหลักฐาน Reference ID preview ที่รับประกัน 0 outbound requests, และไม่มีกลไก invalidate approval เก่าเมื่อร่างหรือโค้ด/ปลายทาง/ข้อมูลที่อ้างอิงเปลี่ยนภายหลัง
- **Decision:**
  1. **Separate Drafts & Decision Audit (`workflow_change_drafts` + `workflow_review_decisions`):** เมื่ออัปเดต workflow เดิมผ่าน MCP หรือ `/api/workflows/:id/drafts` จะเก็บร่าง (`draft_snapshot_json` + `ai_summary`) แยกจาก `base_snapshot_json` โดย **ไม่แตะ `workflows` ที่ใช้งานอยู่เลย** จนกว่าคนกด `Approve` (ซึ่งไม่สั่งรันเองและไม่ข้าม RBAC หรือ PROD 409 confirm) ส่วน `Request Changes` จะไม่กระทบ active workflow และทุกเหตุการณ์ (`submitted`/`approved`/`changes_requested`/`invalidated`) ถูกบันทึกถาวรใน SQLite
  2. **Secret-Safe Deterministic Diff (`packages/shared/src/workflowDiff.ts`):** คำนวณ diff จาก Base vs Draft แยกขาดจากคำอธิบาย AI (`aiSummary`), รองรับ join key, mapping, arrayMappings, condition, SQL/Code line-by-line diff, HTTP/DB destination + PROD escalation detection, และรัน `redactSecretsDeep()` ด้วยทั้ง pattern และค่า secret ที่ถอดรหัสจาก `connections` เพื่อรับประกัน 0 secret leak
  3. **Zero-Side-Effect Reference ID Trace (`runDraftTracePreview`):** แยก engine จำลองที่ไม่มี `fetch`/DB driver/file write เลย — รับประกัน 0 HTTP requests และ 0 DB writes, ไล่แถวต้นทางของ Reference ID ผ่านโหนดจนถึง JSON payload พร้อมรายงาน `testedSummary` & `untestedNodes` ชัดเจน
  4. **Approval Fingerprint Invalidation (`computeApprovalFingerprint`):** แฮช SHA-256 ครอบคลุม graph + defaultEnv + referenced custom nodes/composites (recursive) + referenced connection destinations + input data scope และตรวจสอบซ้ำทั้งตอนโหลดหน้าตรวจและใน `startWorkflowExecution()` เพื่อบล็อกการใช้ approval เก่ากับร่างหรือ dependency ที่เปลี่ยนไป
- **Consequences:** ผู้ตรวจสายธุรกิจ/Ops ตรวจการเปลี่ยนแปลงของ AI บน Canvas ได้ทันทีโดยไม่ต้องอ่านโค้ด CLI, มั่นใจว่า preview ไม่ยิง API จริง, รีเฟรชแล้วประวัติอยู่ครบ, และ approval เก่าไม่มีทางถูกนำมารันซ้ำหลังการแก้ไข.

## ADR-013: Realtime Live Sync via Thin SSE Events + Revision-Based Optimistic Concurrency & Watch AI Overlay
- **Status:** Accepted (2026-12-01)
- **Context:** เมื่อ AI Agent แก้ workflow ผ่าน MCP หน้าเว็บที่เปิดอยู่ไม่รู้เลยจนกว่าจะสลับ workflow หรือ refresh เอง และ `PUT /api/workflows/:id` เป็น last-write-wins — ถ้าเปิด Canvas ค้างแล้วกด Save ทีหลัง (หรือ agent `upload_spreadsheet_to_node` เขียนทับตรง) งานอีกฝั่งหายเงียบ ๆ
- **Decision:**
  1. **Thin SSE events (`GET /api/events/stream` + in-process `workflowEvents` bus):** emit หลังเขียน DB สำเร็จเท่านั้น และส่งเฉพาะ ids/revision/status/actorType — ไม่มี graph/config/header/summary/comment body; client refetch ผ่าน REST ที่ redact secret อยู่แล้ว จึงไม่ต้องสร้างเส้นทาง redact ใหม่ (ปฏิเสธทางเลือก "fat events" ที่ส่ง graph/diff มาใน event และทางเลือก polling)
  2. **`workflows.revision` แทน `updated_at` เป็น concurrency token:** เพราะ `updated_at` ถูกเปลี่ยนจากการเขียนที่ไม่เกี่ยวกับ Canvas (review, rotate webhook token) ซึ่งจะทำให้เกิด 409/banner ปลอม — `revision` เพิ่มเฉพาะ canvas-content writes และ PUT เช็กแบบ atomic `UPDATE ... WHERE revision = ? RETURNING` (proxy `run()` ไม่คืน change count)
  3. **Client decision logic เป็น pure function ใน shared (`decideRemoteAction`)** — reload อัตโนมัติเมื่อไม่มีของค้าง, ขึ้น banner เมื่อ dirty หรือ busy (execution กำลังรัน / อยู่ใน component subgraph) เพื่อไม่ตัดการแสดงผลรันสดหรือทิ้ง component stack
  4. **Watch AI เป็นชั้น read-only แยก (`WatchAiCanvas`)** ทับ Canvas จริงที่ยัง mount อยู่ แทนการสลับข้อมูลใน React Flow หลัก — ไม่ต้องไล่ปิด handler แก้ไขหลายสิบจุด และกราฟจริงไม่ถูกแตะโดยโครงสร้าง; overlay สร้างจาก `WorkflowChangeDiff` ที่ redact แล้ว (`buildDiffOverlayGraph`)
- **Consequences:** แท็บที่เปิดอยู่เห็นการแก้ของ agent ภายใน ~1 วินาที, การเซฟชนกันถูกบล็อกด้วย 409 พร้อมทางเลือกชัดเจน, event bus เป็น in-memory จึงรองรับ backend process เดียว (หลาย instance ต้องมี fan-out ภายนอกในอนาคต)

---

## ADR-014: Code SDK Loaded by Dynamic Import of Shared `dist` (Issue #12)
- **Status:** Accepted (2026-12-06)
- **Context:** JS Code nodes kept re-implementing the same cleaning logic: Buddhist-era dates, Excel serials, Thai digits, `฿1,234`, phone numbers, groupBy/keyBy. These rules already existed inside the expression pipe, the Field Mapper casts and the If evaluator, but those were not reachable from the sandbox. The sandbox is a fresh child process per run with a stripped environment, so whatever it loads costs time on every spawn.
- **Decision:**
  1. **One definition per function (`defineSdkFn`)** in `packages/shared/src/codeSdk/`. Its `examples` run as tests and generate the Handbook pages, editor autocomplete/hover and the MCP reference. The pipe, mapper and evaluator were rewired onto a shared `codeSdk/core/`. Their outputs are pinned by characterization tests whose expected values were not changed.
  2. **Load by `await import(sdkModuleUrl)`** of the built `@api-ops/shared/code-sdk` (`dist/codeSdk/index.js`) inside the child. The URL is resolved once in `codeRunner.ts` and passed in the stdin payload. The isolation rule (`codeSdk/` imports only `codeSdk/`, checked against `dist`) keeps Zod and the rest of shared out of the child.
  3. **Global, not a wrapper parameter:** a parameter named `sdk` would break existing user code that declares `const sdk`. A global can be shadowed by user code. If the import fails, a Proxy throws `Code SDK unavailable: <reason>` on first use, so code that doesn't use `sdk` keeps running.
  4. **Defaults:** UTC timezone, day-first, BE years ≥ 2400, two-digit years return `null` unless `twoDigitYear` is given. Python gets a JS-only stub for now.
- **Benchmark (Windows, 20 sequential spawns, median overhead vs. no SDK; budget ≤ 15 ms):**
  - First implementation: 17.4 / 14.5 / 18.8 / 18.3 ms across 4 runs (over budget). The cause was an eager `new Intl.Collator('th')` at module load (≈ 5 ms).
  - With the collator created lazily (first `sdk.arr.sortBy` on text): **13.7 / 11.8 / 14.3 / 14.7 ms**, within budget. `apps/backend/src/codeSdk.test.ts` always reports the overhead and asserts ≤ 15 ms when run with `SDK_BENCH_ASSERT=1` (opt-in, because shared CI machines vary).
  - For reference, a spawn without the SDK takes ≈ 41 ms. Importing the module graph accounts for ≈ 12 ms of the overhead; a trivial ESM import takes ≈ 2 ms.
- **Alternatives rejected:**
  - *esbuild-bundled string injected into the runner:* adds a build step and a second artifact to keep in sync. Its load-time gain matters only if the budget is exceeded, so it stays the documented fallback (same public API).
  - *Vendoring dayjs/lodash into the sandbox:* adds third-party code to the sandbox and a larger load. It also does not know Thai/BE/Excel rules, which would still need custom code that diverges from the pipe and mapper rules.
- **Consequences:** `sdk.date.parse('01/12/2568')` returns `'2025-12-01'` in preview, workflow runs (top-level, loop body) and per-item legacy nodes. The Docker image copies `packages/shared/dist` and `apps/backend/handbook`. A smoke test of the rebuilt `docker compose` image (2026-12-07) confirmed `sdk.date.parse`, `/api/handbook` and MCP `get_handbook_page` inside the container. Each JS spawn costs ~12–15 ms more. New SDK functions must stay inside `codeSdk/` and keep the module cheap to load: anything heavy at module level breaks the benchmark test.

---

## ADR-015: Code Sandbox Payload — Reference-Sharing Encoding + Usage-Gated Context + Configurable Output Cap (Issue #14)
- **Status:** Accepted (2026-12-07)
- **Context:** Code node บน Excel 30k แถว × 30 คอลัมน์ ส่ง stdin ให้ child 403 MB (`all_items`) และ 537 MB ต่อแถวใน Loop แม้โค้ดใช้แค่ `inputs.id` เพราะ `JSON.stringify` เขียน reference เดียวกัน (`items`, `originalRows`, `nodes.x.rows`, `context.x.items` ...) ซ้ำเต็มทุกจุด และ output cap 15 MB (นับ UTF-16 code unit) ทำให้ `items.map(...)` 30k แถวล้มเหลว
- **Decision:**
  1. เข้ารหัส payload ด้วย codec ที่เขียน object ที่ถูกอ้างซ้ำครั้งเดียว (`$__def`/`$__ref`) แล้วถอดรหัสใน child (JS ฉีด `decodeSharedJson.toString()` ลงสคริปต์, Python มี `decode_shared_json`) — semantic ของ global เดิมไม่เปลี่ยน
  2. ส่ง `nodes`/`context` เฉพาะเมื่อโค้ดอ้างถึง (regex `\bnodes\b`/`\bcontext\b` หลังตัดบรรทัด comment ทั้งบรรทัด) และ `originalRows` เฉพาะ legacy multi-item `per_item` — เลือก false-positive (ส่งเกิน) ดีกว่า false-negative (โค้ดพัง)
  3. output cap ตั้งผ่าน `CODE_MAX_OUTPUT_MB` (default 128, clamp 1–1024) อ่านทุกครั้งที่เรียก นับเป็น bytes จริง; ยังมี cap เสมอตามกฎ sandbox
- **Alternatives rejected:** ส่ง slice เฉพาะ field ที่โค้ดใช้ (วิเคราะห์ static ไม่น่าเชื่อถือ), persistent worker แทน spawn ต่อแถว และ `batchSize` chunking (เลื่อนไปทำภายหลัง), แก้ `executor.ts` (นอกขอบเขต)
- **Consequences:** `all_items` 30k แถว stdin 403 → 33.6 MB; Loop ต่อแถว 537 MB → ~0 MB; `items.map` 30k แถวผ่านภายใต้ default cap; เปลี่ยน `item` ใน legacy per-item แล้วเห็นผ่าน `originalRow` ได้ (reference ร่วมกัน); `eval` ชื่อ global ที่คำนวณได้ไม่รองรับ

---

## ADR-016: Workflow Version Retention, Layout-Only Skip & Graph-Free Lists (Issue #15, Phase 1)
- **Status:** Accepted (2026-12-07)
- **Context:** With a 30k-row x 30-column Excel node (33.6 MB graph) every save got slower (1.4 s to 2.8 s by save 15) because `createWorkflowVersion()` loaded every version, graph included, only to compute the next number. `GET /versions` returned every full graph (456 MB at 15 versions) although the UI reads only counts. Every save that changed the graph string, even a node drag, added a version, and nothing was deleted. `GET /api/workflows` and `PUT` returned full graphs too.
- **Decision:**
  1. **Next version via `max(version_number)`**; `createWorkflowVersion` builds its return value without re-selecting the row.
  2. **Stored `node_count`/`edge_count`** on `workflow_versions` (idempotent `ensureColumn` + boot backfill with `json_array_length`), so the versions list and rollback response are metadata-only summaries (`WorkflowVersionSummary`).
  3. **Layout-only saves create no version** (`isLayoutOnlyChange`: equal after stripping node `position`) but still bump `revision`, so live sync and optimistic concurrency are unchanged.
  4. **Retention** `WORKFLOW_VERSION_KEEP` (default 50, `0` = keep all, otherwise clamped to 5..10000, read at call time): prune `version_number <= new - keep` after insert. Rollback to a pruned version is 404, as for an unknown id.
  5. **`?graph=none`** on `GET /api/workflows` and `PUT /api/workflows/:id` returns `WorkflowListItem` (counts computed in SQL, `graph_json` never selected). Default responses and MCP tools are unchanged; the frontend keeps list items in state and opens a workflow with `GET /api/workflows/:id`, guarded by a request-sequence counter so a slow fetch never paints over a newer open.
- **Alternatives rejected:** a separate summary endpoint (more surface, same effect); deleting versions by age (counts are predictable, age is not); skipping versions for all non-name changes (loses real history).
- **Consequences:** Older versions beyond the keep window are gone for good. Excel rows still live in the graph, so the 35 MB body limit and `graphOverride` on Run remain until Phase 2 moves rows out of the graph.

---

## ADR-017: MCP Round-Trip & Context Reduction — Shared Auto-Layout, Surgical Patching, Bootstrap & Slim Catalog (Issue #17)
- **Status:** Accepted (2026-12-07)
- **Context:** Blind Test #1 (`Thai HR Onboarding & Sync`, logged in `mcp_audit_logs`) took 333.8s across 12 LLM turns, 35 MCP calls, and 174,813 chars (~44,699 tokens) of MCP responses, plus 31,238 chars (~7,810 tokens) of `tools/list` schema prefilled on every turn. Discovery alone cost 5 turns (137s, 27 calls, +22.4K tokens), full-graph authoring with manual coordinates took 88.8s in a single turn, post-run verification needed extra `get_execution_detail` turns, and inspecting a multi-step `loop` node triggered inner truncation.
- **Decision:**
  1. **Shared DAG Auto-Layout (`packages/shared/src/graphLayout.ts`):** Extracted the pure Waterfall + Nested-Loop-Aware auto-layout algorithm from the frontend into `@api-ops/shared` (`computeWorkflowAutoLayout`, `autoLayoutWorkflowGraph`, `normalizeFlexibleWorkflowGraph`, `applyWorkflowGraphPatch`) so frontend canvas and backend MCP stay 100% identical. `create_or_update_workflow_draft` and new `patch_workflow_draft` accept optional `node.position` and `edge.id`, auto-generating deterministic edge IDs and collision-free coordinates.
  2. **Surgical Draft Patching (`patch_workflow_draft`):** Allows upserting/removing nodes & edges on an existing workflow or pending `draftId` without resending the full graph, automatically pruning dangling edges, shallow-merging `data`/`config` on untouched fields, preserving `excel_input` rows via `restoreWorkflowGraphFromActive()`, and still enforcing `submitWorkflowChangeDraft()` + `pending_review` + PROD blocking.
  3. **Collapse Discovery Waterfall:** Added `get_workspace_context` (single-call non-secret connections + wiki shelves with compact page lists + handbook index + custom nodes summary), auto-generated `sdk/cheatsheet` from `SDK_MANIFEST` (all 36 signatures in 3,272 chars < 3,500 chars), and batch `ids[]` (up to 10) on `get_handbook_page` and `get_wiki_page` while preserving single-`id` backward compatibility.
  4. **One-Turn Run + Verify (`inspectNodeIds[]`):** Extended `run_workflow_dev` with `inspectNodeIds[]` so targeted node outputs and persisted Code `logs[]` return inline via `inArray` SQL queries, eliminating follow-up `get_execution_detail` turns.
  5. **Slim `tools/list` & Loop/Item Compaction:** Trimmed redundant property descriptions across all 37 tools (`31,238` → `17,125` chars, `< 20,000` chars even with 2 new tools); condensed `compactLoopOutputForMcp` `items[].steps[]` to summary fields (`nodeId`, `nodeType`, `ok`, `httpStatus`, `errorMessage`, `durationMs`, `replayed`) eliminating inner truncation on 4–10 item loops; added `itemView: "summary" | "full"` on `get_execution_detail`.
- **Alternatives rejected:**
  - *Removing `tools/list` tools behind a profile flag by default:* Risked breaking existing MCP clients expecting all tools; trimming descriptions brought all 37 tools comfortably below 20 KB (`17.1 KB`) without hiding capabilities.
  - *Mutating active workflows directly on `patch_workflow_draft`:* Violates the human-in-the-loop review and PROD safety invariants.
- **Consequences:** All 37 MCP tools fit in 17,125 chars (~4,282 tokens), `sdk/cheatsheet` stays synced automatically with `SDK_MANIFEST`, and frontend/backend graph layout cannot diverge.

---

## ADR-018: Externalized Bulk Loop `output_json`, Capped Hydration & Lazy Single-Node Output Fetch (Issue #9)
- **Status:** Accepted (2026-12-07)
- **Context:** On a 20,000-row bulk run (`excel_input -> field_mapper -> loop -> http_request -> merge(extraFields) -> export_excel`), the loop node persisted its full `collectedResults` array (all 20k `ExecutionItemLog`s + Merge `extra`) into `execution_node_runs.output_json` (~45–60 MB), duplicating `execution_item_logs`. Opening the workflow hydrated `GET /api/executions/:id?items=none` (~76 MB including `excel_input` + `field_mapper` outputs) on every canvas open, and live SSE `node:completed` broadcast full multi-MB outputs. Simply dropping loop `items` would have lost Merge `extraFields` (which were not persisted on `execution_item_logs`) and broken `retry_failed` / `resume_incomplete` replay, `export_excel` fallback, Full JSON download, and Field Mapper / SQL / Code modal upstream previews.
- **Decision:**
  1. **Persist Merge `extra` on `execution_item_logs`:** Added `extra_json TEXT` (with idempotent `ensureColumn` boot migration) and composite index `idx_item_logs_exec_loop(execution_id, loop_node_id, item_index, created_at)` so every loop iteration always persists Merge `extraFields` independently of loop size while keeping legacy NULL rows returning `extra === undefined`.
  2. **Thresholded Externalization for Depth-0 Loops (`packages/shared/src/nodeOutputCompaction.ts`):** When a depth-0 loop exceeds `LOOP_INLINE_ITEMS_LIMIT` (`50`, env `API_OPS_LOOP_INLINE_ITEMS_LIMIT`) or `LOOP_INLINE_MAX_BYTES` (`64 KB`, env `API_OPS_LOOP_INLINE_MAX_BYTES`), persist a compact `ExternalizedLoopOutput` (`_itemsExternalized: true`, `_executionId`, `_loopNodeId`, `_totalItems`, `_previewCount`, all summary counters, and a bounded preview slice of ≤20 items capped ≤24 KB) to `execution_node_runs.output_json`, while keeping full `items` in memory during the live run for downstream nodes. Small loops stay inline for 100% compatibility; nested (`depth > 0`) loops are not externalized because `execution_node_runs` only stores the last outer iteration's sub-loop output.
  3. **Transparent Reconstruction (`executionStore.ts`):** Added `buildReconstructedLoopItemsFromRows`, `reconstructLoopItemsFromItemLogs`, and `hydrateLoopOutputIfExternalized` (deduplicating to the latest attempt per `itemIndex` to match in-place pause/retry semantics and following `_executionId` across chained loop replays). Wired into `loadRetryParentContext`, `loadResumeAncestorContext`, `export_excel` fallback, and the new lazy endpoint. Legacy executions with inline `output_json` and NULL `extra_json` bypass reconstruction and stay untouched.
  4. **Capped Hydration (`outputs=capped`), Lazy Single-Node Endpoint & SSE Capping:** Extended `GET /api/executions/:id` with `outputs=capped` (SQLite `CASE WHEN length(CAST(output_json AS BLOB)) <= 65536` skips loading multi-MB `output_json` into Node heap, deriving shape-preserving bounded previews from `output_preview_json` with `outputCapped: true` and exact `outputFullBytes`). Added `GET /api/executions/:id/node-runs/:nodeId/output` (reconstructing externalized loops on demand). Capped large `node:completed` SSE payloads with the same helper (`outputCapped: true`). Frontend hydrates with `outputs=capped`, caches lazy fetches per `(executionId, nodeId)` (LRU max 20), and auto-fetches full outputs on Full JSON download, Load Full Output, or opening Field Mapper / SQL Query / Code modals.
- **Benchmark (20,000 rows, local fast mock server, built backend):**
  - Loop `output_json` in SQLite: **45.51 MB** full reconstructed (baseline ~60 MB) → **22.98 KB** (`23,536` bytes, `-99.95%`).
  - Workflow-open hydration (`GET /api/executions/:id?items=none&outputs=capped`): baseline **~76 MB** → **52.11 KB** (`53,363` bytes, `-99.93%`) in **18 ms**.
  - Lazy full loop fetch (`GET /api/executions/:id/node-runs/loop_1/output`): reconstructed all **20,000 items** (`45.51 MB`) with exact `extra` fields in **457 ms**.
- **Consequences:** Opening bulk-executed workflows is instantaneous regardless of row count; MCP `get_execution_detail(nodeId=<loop>)` naturally reads compact externalized loop summaries without inner truncation; `reconstructLoopItemsFromItemLogs` and `executionStore` primitives cleanly prepare for upcoming streaming/memory work in Issue #8.

---

## ADR-019: Compacted SSE Replay Buffer with Permanent Event Sequence Numbers + Container Memory Caps (Issue #8, Stage 1)
- **Status:** Accepted (2026-12-08)
- **Context:** After Issue #9, a 20,000-row bulk run (Excel -> Loop(concurrency 5) -> HTTP -> Merge -> Export) peaked at 94 MB of heap (idle 37 MB) and rose to 138 MB while the `upstream_items` export ran, with RSS around 307 MB. Disabling `allItemLogs`, loop `collectedResults` or buffered `item:logged` one at a time saved only 0.4–3.8 MB each, because all three point to the same item objects. The replay buffer also held 80,000 `loop:node_step` and 20,000 `loop:progress` events (~23 MB of JSON). Those objects are not shared with anything, so they are retained independently. The Live Node Trace only shows the latest 500 steps, so replaying older ones has no effect.
- **Decision:**
  1. Every emitted event gets a permanent sequence number (`ActiveRunHandle.eventSeqs`, `nextEventSeq`). The SSE `id:` is that number instead of the buffer position, and `handle.emitter` listeners receive `(event, seq)`.
  2. During the run, `compactReplayBuffer()` keeps only the newest `REPLAY_NODE_STEP_LIMIT` (500) `loop:node_step` events and the newest `loop:progress` per `loopNodeId`. It runs every `REPLAY_COMPACT_BATCH` (1,000) compactable events. All other events, including every `item:logged`, are kept in order.
  3. `docker-compose.yml` caps the V8 heap (`NODE_OPTIONS=--max-old-space-size=${API_OPS_MAX_HEAP_MB:-2048}`) and the container (`mem_limit: ${API_OPS_MEM_LIMIT:-3g}`). Node keeps its peak RSS after a run, so the cap also bounds the steady-state footprint.
- **Alternatives rejected:**
  - *Slim `item:logged` in the buffer (Stage 3):* Clients that open a run midway build their item list from the replay, so this needs a frontend fetch path. It saves little until loop items stop being held (Stage 2).
  - *Drop `allItemLogs` / `collectedResults` first (Stage 2):* No measurable gain on its own because the objects are shared, and it needs paged DB export and graph analysis. Deferred to its own change.
- **Benchmark (20,000 rows, local 0 ms mock, built backend, heap after `gc()`):** peak heap **94 -> 77 MB**, heap right after finish **87 -> 70 MB**, replay buffer **120,009 -> ~20,511 events**, RSS **~307 -> ~301 MB**. Normalised `execution_logs` and `upstream_items` exports were identical to the baseline.
- **Consequences:** A client resuming with an `after` id that compaction dropped still gets every newer kept event, but not the dropped step/progress events. `item:logged`, `allItemLogs` and `collectedResults` still grow with row count, which is Stage 2–3 of Issue #8.

## ADR-020: Item Logs and Lean Loop Items Stay in SQLite; Streaming `execution_logs` Export (Issue #8, Stage 2)
- **Status:** Accepted (2026-12-08)
- **Context:** After ADR-019 a bulk run still kept every item log in `allItemLogs` and every loop item in the loop's `collectedResults` until the run ended, and the `execution_logs` export built every row in memory before writing. Both lists share their objects with the buffered `item:logged` events, so none of them can be freed alone.
- **Decision:**
  1. `allItemLogs` is gone. `EngineRunContext.itemLogStats.count` counts this run's item logs (`auto` export mode needs it). `export_excel` in `execution_logs` mode reads the run's logs from SQLite with `iterateExecutionItemLogPages()` (pages of 1,000, keyset on `idx_item_logs_execution (execution_id, item_index)` plus `rowid`). It returns every attempt, of every loop and top-level HTTP/DB/custom node, in `item_index` then insertion order, the same order as the old stable sort.
  2. `generateExportReport()` takes an array or a page source and makes two passes: the union of `originalRow` keys for the header, then the rows through a file handle (CSV) or ExcelJS `stream.xlsx.WorkbookWriter` with `useStyles` (XLSX). CSV output is byte-identical to the old writer; XLSX has the same cells, header style and status colours.
  3. In `full` mode a depth-0 loop that `loopNeedsInMemoryItems()` clears keeps only a head of its lowest-`itemIndex` items (`max(inline limit, 20)`) plus a counter. If the loop ends above the inline limit it hands downstream the externalized output, built by `buildExternalizedLoopOutput()`, the helper `compactLoopOutputForStorage()` now also uses, so the stored output is the same object. `export_excel` hydrates it, once, and only when it needs upstream items. A loop is kept in memory if a non-export node is reachable from it, if a `code`/`custom_node` runs after it, or if any node that runs after it (including later loop bodies) mentions its id, label (raw or JSON-escaped) or `#N` in its config (Excel row data excluded). Other modes and nested loops are unchanged.
  4. Depth-0 loop `items` are sorted by `itemIndex` (stable) in every mode, so in-memory output, lean output, hydrated replays and both exports agree. Previously the order was completion order when `concurrency > 1`. (User decision: export in `itemIndex` order.)
  5. Exports read from SQLite show values patched mid-run (`patch_execution_item` overwrites `mapped_payload_json` / `original_row_json`). (User decision.) Hydration for export keeps `includePatches` off, so no patch-history columns appear.
- **Alternatives rejected:**
  - *Completion order for rebuilt rows:* an in-place retry keeps its first attempt's position, so it needs a "first attempt rowid" ordering; `itemIndex` matches the source sheet and the #9 replays.
  - *Plain `ORDER BY rowid` pages, sorted afterwards:* needs every row in memory again.
  - *Make every depth-0 loop lean:* `code`, `custom_node`, top-level `merge`/`sql_query` and expressions read `nodeOutputs` directly; the graph check keeps them correct and falls back to memory when unsure.
- **Benchmark (20,000 rows; Excel -> Loop(concurrency 5) -> HTTP -> Merge -> CSV export; 0 ms mock; heap after `gc()`; export peak from a temporary probe in `dist`):**

  | | Baseline (ADR-019) | Stage 2 | Stage 2, lean loop off | Stage 2 + slim `item:logged` (Stage 3 estimate) |
  |---|---|---|---|---|
  | Loop-phase peak heap | 76.5–77.2 MB | 73.6–75.7 MB | 76.8–77.2 MB | 54.4–56.3 MB |
  | Heap right after finish | 69.6–70.8 MB | 70.3–70.7 MB | 70.3 MB | 47.1–47.7 MB |
  | `execution_logs` export peak | 78.6 MB | 75.7 MB | – | 56.4 MB |
  | `upstream_items` export peak | 120.5 MB | 156.6 MB | 121.0 MB | 137.2 MB |

  Normalised `exportHash` was identical to the baseline in every run (3,000 rows: `e768ebbc218bc375` / `aa1622d6101cc1ce`; 20,000 rows: `c5ebd07b38e50175` / `baa28615d4e692da`).
- **Consequences:**
  - Sorting depth-0 loop items also changes what later Code nodes and the stored preview see (`itemIndex` order instead of completion order).
  - A loop kept in memory (because something downstream reads it) still exports pre-patch values for rows patched and *not* retried.
  - Until Stage 3 slims buffered `item:logged` events, they keep every item object alive, so the loop-phase heap barely moves and an `upstream_items` export from a lean loop holds a second, hydrated copy (120.5 -> 156.6 MB). Stage 3 and streaming the flat `upstream_items` export (plan step 5) follow; the user chose to commit Stage 2 first.
  - Elapsed time at 20,000 rows is dominated by machine noise (base commit 25–61 s, Stage 2 19–36 s across runs); no throughput change could be measured.

## ADR-021: Streaming Flat `upstream_items` Export from an Externalized Loop (Issue #8, Stage 2 step 5)
- **Status:** Accepted (2026-12-08)
- **Context:** After ADR-020 an `upstream_items` export from a lean (or stored, externalized) loop hydrated every item from `execution_item_logs` and then built every table row in memory, so its peak rose from 120.5 to 156.6 MB at 20,000 rows. The user chose to stream the flat array modes.
- **Decision:**
  1. `export_excel` in `upstream_items` mode (not `dry_run` / `test_first_row`) picks its source with the same precedence as before (`findExternalizedUpstream`). If that source is an externalized loop output, it calls `generateFlatDataExportFromPages()` with `iterateLoopItemPages()` and never hydrates the items.
  2. `iterateLoopItemPages(ctx, executionId, loopNodeId, pageSize = 1000)` reads one loop's logs in keyset pages ordered by `item_index`, `created_at`, `rowid`. It keeps the last row of each `item_index` across page boundaries and yields the latest attempt with its Merge `extra`, the same items `reconstructLoopItemsFromItemLogs()` returns.
  3. The flat-table logic in `packages/shared/src/exportTables.ts` is split into `resolveExportArrayMode()`, `createFlatExportScanner()` (column kinds and order, one item at a time) and `buildFlatExportRow()`. `buildExportTablesFromItems()` uses the same helpers, so the in-memory and streaming paths share one implementation.
  4. `generateFlatDataExportFromPages()` makes three passes over the pages: scan the field kinds, collect the column set, then write rows through a file handle (CSV: BOM, CRLF) or ExcelJS `WorkbookWriter` (XLSX: frozen header, header fill, auto-filter, `@` format for leading-zero values, truncation warning). It returns `null` before reading any page when the effective mode is `multi_sheet` or `explode`, or the format is `csv_zip`; those still hydrate and build in memory.
- **Benchmark (20,000 rows, same pipeline as ADR-020, CSV):** `upstream_items` export peak 156.6 MB (Stage 2) -> 76.2 MB (below the 120.5 MB baseline); with the Stage 3 slim replay buffer it was 58.5 MB (ADR-022; 57.4 MB with the earlier `dist` patch estimate). `exportHash` stayed `baa28615d4e692da` (3,000 rows: `aa1622d6101cc1ce`).
- **Consequences:**
  - Note that XLSX with the default `arrayMode: multi_sheet` does not stream: it still hydrates. Only `csv` (where `multi_sheet` falls back to `json`) and the `json` / `delimiter` array modes stream.
  - CSV output is byte-identical to `generateDataExport()`. XLSX cells match, except that ExcelJS writes strings inline in streaming mode (`useSharedStrings: false`), and an empty-string cell then reads back as `null`. It shows as an empty cell in Excel either way. The ADR-020 `execution_logs` report has the same behaviour.
  - The pages are read three times. That is SQLite I/O, not heap, and no elapsed-time change could be measured.

## ADR-022: Slim `item:logged` Events in the SSE Replay Buffer; Clients Backfill Full Items (Issue #8, Stage 3)
- **Status:** Accepted (2026-12-08)
- **Context:** After ADR-019 to ADR-021 the replay buffer still held every `item:logged` event with its full `ExecutionItemLog` (payloads, headers, bodies, steps, Merge `extra`) until 30 s after the run, the largest per-row cost left in the heap. The user approved Stage 3.
- **Decision:**
  1. `RunRegistry.emit()` hands live listeners the full event. Only the copy pushed into the buffer gets `toSlimExecutionItemLog(item)`: id, execution id, loop node id, `itemIndex`, status, HTTP method/status, error message, duration, `createdAt` and `_slim: true`. `ExecutionStreamEvent['item:logged'].item` is typed `ExecutionItemLog | SlimExecutionItemLog`, and `isSlimExecutionItemLog()` tells them apart.
  2. So a client that connects or reconnects mid-run (including `?after=` / `Last-Event-ID`) gets slim items for every replayed row and live, full items after that. Every engine site inserts the item log into SQLite before it emits (all modes, `dry_run` included), so the full rows are always there to load.
  3. `packages/shared/src/itemLogBackfill.ts`:
     - `createItemLogBackfiller()` collects slim ids (250 ms debounce, skipping ids already received in full).
     - It calls `backfillExecutionItemLogs()`, which reads `GET /api/executions/:id/items` in 1,000-row pages from offset 0 until every wanted id is found or the pages end, then hands the rows to `mergeItemLogsById()` (replace by id, order by `itemIndex`, `createdAt`).
     - Errors retry after 2 s, up to 3 times.
     - `App.tsx` uses it in the Execution Drawer (flushed on `execution:finished` / stream end, disposed on detach) and in the Dry-run panel, which stays loading until the backfill finishes.
- **Alternatives rejected:**
  - *Drop `item:logged` from the buffer entirely:* the drawer would not know a backfill is needed, nor which rows changed status while disconnected.
  - *Backfill by "all pages" or `total`:* chases a growing run and re-downloads everything; stopping on the wanted id set ends as soon as the replayed rows are loaded. Rows inserted mid-backfill only repeat a row on the next page (merged by id), and they reach the client live anyway.
- **Benchmark (20,000 rows; same pipeline and method as ADR-020):** see the table below; `exportHash` matched the baseline in every run.

  | | Baseline (ADR-019) | Stage 2 + step 5 (ADR-020/021) | Stage 3 |
  |---|---|---|---|
  | Loop-phase peak heap (no export) | 76.5 MB | 74–76 MB | 55.3 MB |
  | Heap right after finish | 69.8–70.8 MB | 70.3–70.7 MB | 47.9–48.0 MB |
  | `execution_logs` export peak | 78.6 MB | 75.7 MB | 57.2 MB |
  | `upstream_items` export peak | 120.5 MB | 76.2 MB | 58.5 MB |

  3,000 rows: heap after finish 38.1–38.5 MB, export peaks 44.2–44.8 MB. Hashes: 3,000 rows `e768ebbc218bc375` / `aa1622d6101cc1ce`, 20,000 rows `c5ebd07b38e50175` / `baa28615d4e692da`. Elapsed 19–20 s at 20,000 rows (noise range of earlier runs: 19–61 s).
- **Consequences:**
  - SSE contract change for external consumers: replayed `item:logged` items have no payloads or bodies. Live events are unchanged.
  - A reconnecting browser downloads the replayed rows' full items over HTTP instead of SSE. It is the same data it received before, now on demand.
  - A slim id that is never found (execution deleted) is dropped after one full pass.
  - Not measured: an `upstream_items` export that still hydrates (XLSX with the default `multi_sheet`, `explode`, `csv_zip`) from a lean loop. The benchmark exports CSV only. The pre-step-5 estimate for the hydrated path with a slim buffer was 137 MB, above the 120.5 MB baseline, so that path may still exceed the baseline until it streams too.
