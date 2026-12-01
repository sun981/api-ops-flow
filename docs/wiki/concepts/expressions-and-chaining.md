---
title: Expressions, Chaining & Upstream Context
type: concept
updated: 2026-12-01
source_files:
  - packages/shared/src/expression.ts
  - packages/shared/src/upstreamContext.ts
  - apps/backend/src/engine/executor.ts
  - apps/frontend/src/components/VariablePickerPopover.tsx
  - apps/frontend/src/components/ExpressionInput.tsx
  - apps/frontend/src/components/NodeInspector.tsx
  - apps/frontend/src/components/CodeEditorModal.tsx
---

# Expressions, Chaining & Upstream Context

ระบบ Expression ของ **API Ops Flow** ออกแบบตามแนวคิด **n8n** เพื่อให้การต่อสายโหนดยาวๆ (`A → B → C`) ทำได้ตรงไปตรงมา ทั้งนอก Loop และใน Loop โดย Frontend Live Preview กับ Backend Runtime ใช้ตรรกะเดียวกันจาก `@api-ops/shared`

---

## 1. Expression Syntax Reference

All expressions use double braces `{{...}}` and are parsed by `parsePathSegments()` in `packages/shared/src/expression.ts`.

| Pattern | Example | Resolves To |
| :--- | :--- | :--- |
| **Previous Node (flowing input)** | `{{input}}`, `{{input.body.data.id}}`, `{{$input.email}}` | Output จากโหนดก่อนหน้าโดยตรง (และทะลุผ่าน `If Condition` อัตโนมัติ) |
| **Any Upstream Node by ID** *(canonical)* | `{{http_a.body.token}}`, `{{excel_1.rows[0].email}}` | Output ของโหนดต้นน้ำตัวใดก็ได้ในสาย (`A`, `B`, ...) ไม่พังเมื่อเปลี่ยนชื่อ Label |
| **Any Upstream Node by `#N` Step Number** | `{{#1.email}}`, `{{#2.body.data.id}}` | อ้างอิงตามเลขประจำโหนด `#1..#N` (`resolveNodeNumbers(nodes, edges)` คงค่า `nodeNumber` ที่บันทึกไว้ไม่ให้เปลี่ยนเมื่อจัด layout หรือแทรกโหนด และคำนวณเลขใหม่เฉพาะโหนดที่ยังไม่มีเลข) |
| **Any Upstream Node by Label** *(n8n-style)* | `{{$("Login API").body.token}}`, `{{$node["Login API"].body.token}}` | Output ของโหนดต้นน้ำตาม Node Label (หากมีชื่อซ้ำ Backend/Preview/Validator ตกลงกันเลือกโหนดต้นน้ำที่ใกล้ที่สุดเสมอ และขึ้นคำเตือน `duplicate_label`) |
| **Current Loop** *(inside loop only)* | `{{loop.item}}`, `{{loop.item.email}}`, `{{loop.originalRow.ชื่อ}}`, `{{loop.index}}`, `{{loop.rowNumber}}`, `{{loop.total}}` | ข้อมูลรอบปัจจุบันของ Loop ชั้นในสุด (**Immutable** — ไม่ถูกโหนด Code/HTTP ทับ) |
| **Nested Outer Loop** | `{{parentLoop.item.id}}`, `{{loop_outer.item.id}}` | ข้อมูลรอบปัจจุบันของ Loop ชั้นนอก (รองรับซ้อนสูงสุด 4 ชั้น) |
| **Bracket Keys (spaces / Thai / dots)** | `{{excel_1.rows[0]["อีเมล (บริษัท)"]}}`, `{{input["user.code"]}}` | คีย์ที่มีเว้นวรรค จุด หรือสัญลักษณ์พิเศษ |
| **Built-in Timestamp & Pipe Filters** | `{{input.email \| trim \| lower}}`, `{{input.dept \| default("OPS")}}`, `{{now \| date("YYYY-MM-DD", "+07:00")}}` | แปลงค่าแบบ inline ด้วย Pipe Filters 15 ตัว (รองรับ `}` ใน argument ที่อยู่ใน quotes; `bool` ใช้ allow-list เข้มงวด; `date` ใช้ `UTC` เป็นค่าเริ่มต้นพร้อมรับ timezone พารามิเตอร์ตัวที่ 2 เช่น `"+07:00"` / `"Asia/Bangkok"`) และ `{{now}}` / `{{$now}}` |

> **Prototype Pollution & Own-Property Guard:** `FORBIDDEN_KEYS` (`__proto__`, `constructor`, `prototype`) และ `Object.prototype.hasOwnProperty` ถูกบังคับใน `getByPath` (ไม่คืน `toString`/`valueOf` จาก prototype แต่รองรับ `.length` บน string และ array) รวมถึงใน `setByPath`, `walkAndResolve` และ `flattenObjectPaths`

---

## 2. Type-Preserving Resolution Modes

| Function (`expression.ts`) | Used For | Behavior |
| :--- | :--- | :--- |
| `resolveTemplateString(tpl, ctx)` | HTTP URL path, Query Params, Extra Headers | แทนค่าทุก `{{...}}` เป็น string (object → `JSON.stringify`, `null`/`undefined` → `""`) ด้วย quote-aware scanner |
| `resolveTemplatePreservingType(tpl, ctx)` | `If Condition` left/right, `Merge` extraFields, `Custom Node` params | ถ้าทั้งสตริงเป็น `{{expr}}` เดี่ยว จะคง type เดิม (`number`, `boolean`, `object`, `array`); ถ้ามีข้อความปนจะคืน `string` |
| `resolveExpressionValue(expr, ctx)` | `HTTP Request` (`bodyMode: 'mapped'`), `Loop` `sourceExpression` | คืนค่าต้นฉบับตรงๆ จาก `getByPath` |
| `resolveJsonTemplate(rawJson, ctx)` | `HTTP Request` (`bodyMode: 'json'`) | ถ้าทั้ง body เป็น `{{expr}}` เดี่ยวคืนค่านั้นเลย; มิฉะนั้น `JSON.parse` แล้วเดิน `walkAndResolve` และมี JSON-string-aware scanner รองรับการผสม `"{{a}}"` กับ `{{b}}` โดยไม่ซ้อนเครื่องหมายคำพูด |

---

## 3. Data Flow Contract (`A → B → C` & `deriveFlowOutput`)

`deriveFlowOutput()` ใน `packages/shared/src/upstreamContext.ts` ถูกเรียกใช้ร่วมกันทั้งใน Backend `executor.ts` และ Frontend `analyzeUpstreamContext` เพื่อให้ `{{input}}` ใน Live Preview ตรงกับตอนรันจริง 100%:

| Upstream Node Type | Stored at `ctx[nodeId]` | Flowing `{{input}}` to Next Node |
| :--- | :--- | :--- |
| `excel_input` | `{ fileName, sheetName, columns, rows, items }` | `rows[0]` (หรือ Loop จะดึง `rows` ทั้ง array แม้คั่นด้วย `If`/`Switch`/`Wait`) |
| `manual_form` | `{ ...record, item: record, items: [record], rows: [record] }` | `record` (เข้าถึง `{{input.email}}` ได้ทันที) |
| `set_fields` | clean record (single) หรือ `{ ...first, item, items, rows }` (array) | `item` (clean record ไม่มี key `item`/`items`/`rows` ปน) |
| `field_mapper` | `{ ...firstMapped, item: firstMapped, items, rows, originalRows, validationErrors }` | `mappedItem` (ต่อเข้า HTTP ได้ทันทีด้วย `{{input}}`) |
| `http_request` | `{ ok, status, body, headers, durationMs, url, method, error }` | object เดียวกับ `ctx[nodeId]` (`{{input.body.data.id}}`, `{{input.status}}`) |
| `code` / `custom_node` | `{ ...resObj, item, result, items?, rows?, logs }` | ใน Loop = `codeRes.result`; นอก Loop = `item ?? items[0] ?? result` |
| `loop` (`item` handle) | `{ item, index, rowNumber, total, originalRow, depth }` | `entry.item` (เท่ากับ `{{loop.item}}`) |
| `loop` (`done` handle) | `{ items, total, completed, successCount, failedCount, autoStoppedReason }` | summary object ทั้งก้อน |
| `if_condition` | `{ passed, branch }` | **Pass-through** `input` จากโหนดก่อนหน้า `If`! (เช่น `HTTP A → If → HTTP B` ที่ B ค่า `{{input}}` ยังเป็นของ `HTTP A`) |
| `merge` | `{ ...origRow, ...extra, status, httpStatus }` (ใน Loop) / `{ ...extra, items, count, mode }` (นอก Loop) | merge output |

### Concurrency Safety for Loop Contexts
ในโหมด `concurrency > 1`, `processOneItem()` ใน `executor.ts` จะสร้าง `iterDollarNode` (`$node`) และ `iterFlowOutputs` (`Map`) ใหม่แยกต่อ iteration เสมอ ทำให้ worker ที่รันขนานกันไม่มีทางเขียนทับ context ของแถวอื่น

---

## 4. Shared Upstream Analyzer & Frontend UX

`analyzeUpstreamContext(nodes, edges, selectedNodeId, liveNodeOutputs)` คำนวณทุกอย่างในครั้งเดียว:
1. **Reverse BFS** จาก `selectedNodeId` ย้อนตาม edges → หาเฉพาะโหนดต้นน้ำจริงพร้อมระยะห่าง (`distance: 1, 2, ...`) — ไม่ปนโหนดปลายน้ำหรือโหนดที่ไม่ต่อสาย
2. **Enclosing Loop Detection** ผ่าน `analyzeLoopScopes()` → แสดงกลุ่ม `Current Loop` / `Outer Loop` **เฉพาะเมื่อโหนดอยู่ใน Loop จริงๆ**
3. **Static Schema Fallback** (`inferStaticNodeOutput`) → โหนด `excel_input`, `manual_form`, `field_mapper`, `if_condition`, `merge` แสดงฟิลด์และค่าตัวอย่างได้ทันทีแม้ยังไม่กด Run
4. **Live Expression Attribution** (`describeExpressionReferences`) → แปลง `{{http_9a2f.body.data.id}}` กลับเป็นป้ายอ่านง่าย **`POST Create User › body.data.id`** + ตัวอย่างค่าที่ resolve แล้วใต้ทุกช่อง `ExpressionInput` และใต้ JSON Template editor

### Related Pages
- [Execution Engine & Nested Loops](./execution-and-nested-loops.md)
- [Frontend Canvas & UX](../architecture/frontend-canvas-and-ux.md)
- [ADR-003: Pure `loop.item` + Flowing `{{input}}`](../decisions/adr-log.md#adr-003-immutable-loopitem-flowing-input--n8n-style-upstream-context)
