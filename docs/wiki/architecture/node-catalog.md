---
title: Node Catalog (18 Built-in Types)
type: architecture
updated: 2026-12-06
source_files:
  - packages/shared/src/types.ts
  - packages/shared/src/csvParser.ts
  - packages/shared/src/exportTables.ts
  - packages/shared/src/fieldMapperEngine.ts
  - packages/shared/src/sqlQueryUtils.ts
  - packages/shared/src/schemaExtractor.ts
  - packages/shared/src/conditionEvaluator.ts
  - apps/backend/src/services/excelService.ts
  - apps/backend/src/services/dbDriverService.ts
  - apps/backend/src/services/sqlQueryRunner.ts
  - apps/backend/src/engine/executor.ts
  - apps/frontend/src/components/WorkflowNodeCard.tsx
  - apps/frontend/src/components/StickyNoteNode.tsx
  - apps/frontend/src/components/NodeInspector.tsx
  - apps/frontend/src/components/SqlQueryModal.tsx
  - apps/frontend/src/components/DbOperationInspectorSection.tsx
---

# Node Catalog (18 Built-in Node Types)

Schema ของทุกโหนดนิยามด้วย Zod ใน `packages/shared/src/types.ts` และมี default factory `createDefaultNodeConfig(type)` ทุกโหนดรองรับ `data.disabled` (Mute/Bypass) และ `data.pinnedOutput` (Pin Sample Data บน DEV/UAT)

---

## 1. Built-in Node Reference

| Category | `type` | UI Title | Handles | Key Config Fields | Runtime Output (`ctx[nodeId]`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Input** | `excel_input` | Excel / CSV Input | Out: default | `fileName`, `sheetName`, `sheets[]`, `columns[]`, `rows[]`, `hasHeader` | `{ fileName, sheetName, columns, rows, items }` — CSV/TSV และ Paste ใช้ RFC 4180 parser ร่วมกัน (`packages/shared/src/csvParser.ts`) รองรับ multi-line quoted cells, mid-field `"`, `sep=`, `;`, Windows-874/UTF-16LE และ deduplicate header |
| **Input** | `manual_form` | Manual Form Input | Out: default | `mode` (`form`/`json`), `fields[]`, `rawJson` | `{ ...record, item, items: [record], rows: [record] }` (ผสาน `webhookPayload` อัตโนมัติเมื่อถูกทริกเกอร์ผ่าน Webhook) |
| **Transform** | `field_mapper` | Field Mapper | In *(or dynamic Named CSV Ports + `+ Add CSV` drop handle)* / Out | `schemaSource`, `inputPorts[]`, `primaryPortId`, `primaryKeyColumn`, `failOnOrphanChildRows`, `targetFields[]` (รองรับ `itemType`/`itemFields[]`), `mappings[]`, `arrayMappings[]` (1:N child join + `emptyBehavior` + `filters[]` + `itemMappings[]`/`primitiveRule`), `presetId` | Top-level: `{ ...first, item, items, rows, originalRows, validationErrors, diagnostics }`<br>Loop: `{ ...mapped, item: mapped, items }` — ในโหมด Multi-CSV จะ fail ทันทีหากคีย์หลักว่างหรือซ้ำ |
| **Transform** | `sql_query` | SQL Query | In *(dynamic Named CSV Table Alias Ports + `+ Add CSV` drop handle)* / Out | `dialect` (`sqlite`), `inputPorts[]` (`id`, `alias`, `label`, `joinKeyColumn`), `primaryPortId`, `primaryKeyColumn`, `outputKeyColumn`, `failOnKeyErrors`, `failOnOrphanChildRows`, `sql` (read-only `SELECT`/`WITH` + `json_group_array`/`json_object`), `parseJsonColumns`, `omitNullFields`, `timeoutMs`, `maxRows` | `{ ...first, item, items, rows, columns, rowCount, durationMs, dialect, originalRows, diagnostics }` — รันใน isolated child-process `:memory:` SQLite 3.53 (`PRAGMA query_only = ON` + `setAuthorizer` + stripped env), รักษาคีย์เลขศูนย์นำหน้า (`00127`) และแปลงคอลัมน์ JSON array/object กลับเป็น JSON จริงตลอดทางไปยัง `field_mapper` / `loop` / `http_request` / `export_excel` |
| **Transform** | `set_fields` | Set / Edit Fields | In / Out | `keepExisting` (merge/replace), `fields[]` (`key` dot-path, `value` with expressions & pipe filters, `valueType`: `auto`/`string`/`number`/`boolean`/`json`) | Top-level: แปลงทุกแถวหากต้นน้ำเป็น array หรือแปลง object เดี่ยว<br>Loop: แปลง object ของรอบปัจจุบัน |
| **Transform** | `code` | Code (JS / Python) | In / Out | `language` (`javascript`/`python`), `inputs[]` (`{ name, value }` Kissflow-style explicit bindings via `inputs.<name>` / `inputs.get("<name>")`, type-preserving; empty `inputs: []` passes `{}`), `timeoutMs`, `code` *(legacy `mode: 'per_item'` supported when `inputs` is empty)*. JavaScript also gets the frozen `sdk` global (`sdk.str`/`num`/`to`/`date`/`arr`/`obj`, see [Code SDK](../concepts/code-sdk.md)). Python gets a stub that raises a JS-only error. | คืนค่าที่สคริปต์ `return` ออกมาตรง ๆ (object, array หรือ primitive — ไม่ห่อซ้ำด้วย `result`/`item`/`items`/`rows` หรือปน metadata) |
| **Transform / Action** | `custom_node` | Custom / Component | In / Out *(dynamic named ports when `kind === 'composite'`)* | `customNodeId`, `customNodeName`, `kind` (`code` \| `composite`), `params` (dynamic from `paramsSchema` with `{{...}}` support) | `code`: เหมือนโหนด `code` + `customNodeName`<br>`composite`: `{ ok, componentId, componentName, activePorts[], portOutputs{}, primaryOutput, item, items, steps[], durationMs }` — รองรับ multi-port routing และบังคับ `reviewStatus === 'approved'` แบบ recursive บน PROD |
| **Control** | `loop` | Loop | In / Out: `item`, `done` | `sourceExpression`, `concurrency` (1–20), `delayMs`, `stopOnConsecutiveErrors`, `continueOnError` | Inside body (`loop` & `[loopId]`): `{ item, index, rowNumber, total, originalRow, depth }`<br>After `done`: `{ items, total, completed, successCount, failedCount, autoStoppedReason }` |
| **Control** | `if_condition` | If Condition | In / Out: `true`, `false` | `combinator` (`AND`/`OR`), `conditions[]` (`left`, `operator`, `right`) | `{ passed, branch }` — **Pass-through `{{input}}`** จากโหนดก่อนหน้า |
| **Control** | `switch` | Switch Router | In / Out: dynamic `case_*` + `default` | `valueExpression`, `cases[]` (`id`, `label`, `operator`, `value`) | `{ matchedHandle, matchedLabel, evaluatedValue }` — **Pass-through `{{input}}`**, ปิดขาอื่นทุกขา (first match wins) |
| **Control** | `wait` | Wait / Delay | In / Out | `delayMs` (0–60,000), `note` | `{ waitedMs, note }` — **Pass-through `{{input}}`** (ข้ามการรอใน `dry_run`) |
| **Control** | `merge` | Merge / Collect | In / Out | `mode` (`collect`/`combine`), `includeOriginalRow`, `extraFields[]` | Loop: `{ ...origRow, ...extra, status, httpStatus }`<br>Top-level: `{ ...extra, items, count, mode }` |
| **Action** | `http_request` | HTTP Request | In / Out | `connectionId`, `method`, `path`, `queryParams[]`, `headers[]`, `bodyMode` (`mapped`/`json`/`multipart`/`none`), `bodyExpression` (default `{{input}}`), `rawBody`, `multipartFields[]`, `timeoutMs`, `retries`, `retryDelayMs` | `{ ok, status, body, headers, durationMs, url, method, error }` (Smart Retry เฉพาะ network/429/5xx + `Retry-After`) |
| **Action** | `db_operation` | Database Operation | In / Out | `connectionId` (DB connection), `operation` (`select`/`insert`/`update`/`delete`/`raw_sql`), `table`, `selectColumns`, `columns[]`, `where[]`, `orderBy`, `limit`, `returning`, `allowBulkWithoutWhere`, `rawSql`, `rawParams[]`, `timeoutMs` | `{ ok, operation, dialect, table, sql, params, rows, items, item, rowCount, affectedRows, lastInsertId, durationMs, error }` — Parameterized query 100% รองรับ PostgreSQL / MySQL / SQLite / MSSQL + WHERE guard + PROD 409 guard |
| **Output** | `export_excel` | Export Excel / CSV | In only | `dataSource` (`auto`/`upstream_items`/`execution_logs`), `format` (`xlsx`/`csv`/`csv_zip`), `fileName`, `arrayMode` (`multi_sheet`/`delimiter`/`json`/`explode`), `parentKeyField`, `arrayDelimiter`, `flattenNestedObjects`, `includeArrayCounts`, `explodeField`, `preserveLeadingZeros`, `includeOriginalFields`, `includeMetaColumns`, `extractResponseFields[]` | `{ dataSource, fileName, downloadUrl, format, effectiveArrayMode?, parentKeyField?, rowCount, sheets[]?, warnings[]? }` — รองรับทั้ง Export รายงาน HTTP/DB Logs และ Export ข้อมูลตรงจาก `field_mapper`/`code` โดยไม่ต้องยิง API (Multi-Sheet `.xlsx`, Multi-CSV `.zip`, Flat `.csv` พร้อมป้องกัน Excel ตัดเลข `0` นำหน้าและเลข ID ยาวด้วย `numFmt='@'`) |
| **Annotation** | `sticky_note` | Sticky Note / Section Frame | None | `title`, `text` (Markdown + interactive `- [ ]` checklists + `#N` jump chips), `color` (`amber`/`sky`/`emerald`/`rose`/`violet`/`cyan`/`slate`), `variant` (`note`/`section`), `badge` (`note`/`warning`/`done`/`wip`/`spec`/`ref`/`none`), `fontSize` (`sm`/`md`/`lg`), `collapsed`, `pinned`, `width` (180–2400), `height` (90–1800) | **ไม่รันใน Execution Engine และไม่นับเลข `#1..#N`**; โหมด `section` เป็นกรอบจัดกลุ่มโซนที่ลากย้ายโหนดข้างในพร้อมกันได้ |
| **Component** | `component_input` | Component Input | Out: dynamic `ports[]` | `ports[]` (`id`, `label`, `color`), `sampleInput` | ใช้ภายใน Composite Component `subGraph` — ส่งค่าเข้าผ่าน `{{input}}`, `{{ports.<id>}}` และ `{{params.<name>}}` |
| **Component** | `component_output` | Component Output | In only | `portId`, `portLabel`, `color`, `outputExpression` (default `{{input}}`) | ใช้ภายใน Composite Component `subGraph` — ส่งค่าออกไปเปิดใช้งาน Output Port `portId` ของกล่อง Component ด้านนอก |

---

## 2. Field Mapper & Schema Extractor Details

- **`schemaExtractor.ts`:**
  - `detectCandidateDataPaths(sample)` หาพาธของ record ตัวอย่างอัตโนมัติ (เช่น `data.items[0]`, `data`, `$`)
  - `extractFieldsFromSample(sample, dataPath)` สกัด nested paths พร้อมทำเครื่องหมาย read-only hint (`id`, `createdAt`, `updatedAt`, ฯลฯ → `included: false`) และแตก item schema ของฟิลด์ `array` (`itemType: 'object' | 'primitive'`, `itemFields[]` รวม nested object ใน item โดย merge keys ข้ามตัวอย่างแรกไม่เกิน 5 รายการ)
  - `extractFieldsFromJsonSample(rawJson)` สำหรับ **Paste Sample JSON** ใน UI (เลือก `$` อัตโนมัติเมื่อเป็น payload object ตรง ๆ)
- **`fieldMapperEngine.ts`:**
  - `autoMatchColumns()` และ `autoMatchArrayItemColumns()` จับคู่คอลัมน์ภาษาไทย/อังกฤษอัตโนมัติผ่าน `SYNONYM_GROUPS` (รวม `Reference ID`, `FileName`, `Title`)
  - โหมดการ map: `column`, `static`, `concat`, `split` + `defaultValue` + transforms (`trim`, `lookupTable`, `caseMode`, `castType`: `string`/`number`/`boolean`/`array`/`json`)
  - **`applyMultiTableFieldMappings(tables, config)`:** รวมหลาย CSV ด้วย text join key (`normalizeJoinKey` ไม่ cast เป็นตัวเลข จึงรักษา `00127` เสมอ), pre-group แถวลูกแยกแต่ละ `ArrayFieldMappingRule` ก่อนประกอบ payload (ไม่เกิด Cartesian product), รองรับการใช้ตารางลูกเดิมซ้ำคนละฟิลด์พร้อม `filters[]`, รองรับ `object[]` (รวม nested object ใน item) และ `primitive[]`, เลือก `emptyBehavior` เป็น `[]` หรือ `omit`, และคืน `diagnostics` + `fatalKeyErrors` (คีย์หลักว่าง/ซ้ำ, แถวลูก orphan, รายการหลักที่ไม่มีแถวลูก)

---

## 3. If Condition Operators (`conditionEvaluator.ts`)

รองรับ 11 operators: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `not_contains`, `is_empty`, `is_not_empty`, `in_range` (เช่น `200..299` หรือ `200-299` หรือ `200,299`). ทั้ง `left` และ `right` รองรับ `{{...}}` expression

---

## Checklist: Adding a New Built-in Node Type

ตามกฎใน [AGENTS.md](../../../AGENTS.md) ต้องอัปเดตทั้ง 4 จุดพร้อมกัน (และอัปเดตหน้า wiki นี้ด้วย):
1. `packages/shared/src/types.ts` — เพิ่มใน `NodeTypeSchema`, สร้าง Zod config schema, เพิ่มใน `NodeConfigMap` และ `createDefaultNodeConfig()`
2. `packages/shared/src/upstreamContext.ts` — อัปเดต `deriveFlowOutput()`, `inferStaticNodeOutput()` และ `buildFallbackSuggestionsForNode()` ถ้าจำเป็น
3. `apps/backend/src/engine/executor.ts` — เพิ่ม case ใน top-level `switch (node.type)` และใน `executeLoopRecursive` หากใช้ใน Loop ได้
4. `apps/frontend/src/components/WorkflowNodeCard.tsx` (`NODE_META` + `getNodeSummary`), `apps/frontend/src/components/NodeInspector.tsx` (UI config), และ `apps/frontend/src/App.tsx` (`NODE_TYPES_LIST`)

### Related Pages
- [Expressions, Chaining & Upstream Context](../concepts/expressions-and-chaining.md)
- [Execution Engine & Nested Loops](../concepts/execution-and-nested-loops.md)
- [Frontend Canvas & UX](./frontend-canvas-and-ux.md)
