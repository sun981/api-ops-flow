---
title: Node Catalog (10 Built-in Types)
type: architecture
updated: 2026-11-25
source_files:
  - packages/shared/src/types.ts
  - packages/shared/src/fieldMapperEngine.ts
  - packages/shared/src/schemaExtractor.ts
  - apps/backend/src/engine/executor.ts
  - apps/frontend/src/components/WorkflowNodeCard.tsx
  - apps/frontend/src/components/NodeInspector.tsx
---

# Node Catalog (10 Built-in Node Types)

Schema ของทุกโหนดนิยามด้วย Zod ใน `packages/shared/src/types.ts` และมี default factory `createDefaultNodeConfig(type)`

---

## 1. Built-in Node Reference

| Category | `type` | UI Title | Handles | Key Config Fields | Runtime Output (`ctx[nodeId]`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Input** | `excel_input` | Excel / CSV Input | Out: default | `fileName`, `sheetName`, `sheets[]`, `columns[]`, `rows[]`, `hasHeader` | `{ fileName, sheetName, columns, rows, items }` |
| **Input** | `manual_form` | Manual Form Input | Out: default | `mode` (`form`/`json`), `fields[]`, `rawJson` | `{ ...record, item, items: [record], rows: [record] }` |
| **Transform** | `field_mapper` | Field Mapper | In / Out | `schemaSource` (GET path, `dataPath`, `candidatePaths`, `sampleResponse`), `targetFields[]`, `mappings[]`, `presetId` | Top-level: `{ ...first, item, items, rows, originalRows, validationErrors }`<br>Loop: `{ ...mapped, item: mapped, items }` |
| **Transform** | `code` | Code (JS / Python) | In / Out | `language` (`javascript`/`python`), `mode` (`all_items`/`per_item`), `timeoutMs`, `code` | Top-level: `{ items, rows, logs, durationMs, language }` (หรือ `{ ...obj, result, item, items }`)<br>Loop: `{ ...resObj, item, result, logs }` |
| **Transform** | `custom_node` | Custom Node | In / Out | `customNodeId`, `customNodeName`, `params` (dynamic from `paramsSchema`) | เหมือน `code` + `customNodeName` (บังคับ `reviewStatus === 'approved'` บน PROD) |
| **Control** | `loop` | Loop | In / Out: `item`, `done` | `sourceExpression`, `concurrency` (1–20), `delayMs`, `stopOnConsecutiveErrors`, `continueOnError` | Inside body (`loop` & `[loopId]`): `{ item, index, rowNumber, total, originalRow, depth }`<br>After `done`: `{ items, total, completed, successCount, failedCount, autoStoppedReason }` |
| **Control** | `if_condition` | If Condition | In / Out: `true`, `false` | `combinator` (`AND`/`OR`), `conditions[]` (`left`, `operator`, `right`) | `{ passed, branch }` — **Pass-through `{{input}}`** จากโหนดก่อนหน้า `If` |
| **Control** | `merge` | Merge / Collect | In / Out | `mode` (`collect`/`combine`), `includeOriginalRow`, `extraFields[]` | Loop: `{ ...origRow, ...extra, status, httpStatus }`<br>Top-level: `{ ...extra, items, count, mode }` |
| **Action** | `http_request` | HTTP Request | In / Out | `connectionId`, `method`, `path`, `queryParams[]`, `headers[]`, `bodyMode` (`mapped`/`json`/`none`), `bodyExpression` (default `{{input}}`), `rawBody`, `timeoutMs`, `retries`, `retryDelayMs` | `{ ok, status, body, headers, durationMs, url, method, error }` |
| **Output** | `export_excel` | Export Excel / CSV | In only | `format` (`xlsx`/`csv`), `fileName`, `includeOriginalFields`, `includeMetaColumns`, `extractResponseFields[]` | `{ fileName, downloadUrl, rowCount, format }` |

---

## 2. Field Mapper & Schema Extractor Details

- **`schemaExtractor.ts`:**
  - `detectCandidateDataPaths(sample)` หาพาธของ record ตัวอย่างอัตโนมัติ (เช่น `data.items[0]`, `data`, `$`)
  - `extractFieldsFromSample(sample, dataPath)` สกัด nested paths พร้อมทำเครื่องหมาย read-only hint (`id`, `createdAt`, `updatedAt`, ฯลฯ → `included: false`)
- **`fieldMapperEngine.ts`:**
  - `autoMatchColumns()` จับคู่คอลัมน์ภาษาไทย/อังกฤษอัตโนมัติผ่าน `SYNONYM_GROUPS` (เช่น `อีเมลบริษัท` ↔ `email`, `แผนก` ↔ `departmentCode`)
  - โหมดการ map: `column`, `static`, `concat`, `split` + `defaultValue` + transforms (`trim`, `lookupTable`, `caseMode`, `castType`: `string`/`number`/`boolean`/`array`)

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
