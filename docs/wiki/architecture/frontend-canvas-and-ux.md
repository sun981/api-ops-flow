---
title: Frontend Canvas & UX
type: architecture
updated: 2026-11-25
source_files:
  - apps/frontend/src/App.tsx
  - apps/frontend/src/components/WorkflowNodeCard.tsx
  - apps/frontend/src/components/LoopBoundaryLayer.tsx
  - apps/frontend/src/components/NodeInspector.tsx
  - apps/frontend/src/components/VariablePickerPopover.tsx
  - apps/frontend/src/components/ExpressionInput.tsx
  - apps/frontend/src/components/SyntaxEditor.tsx
  - apps/frontend/src/components/FieldMapperModal.tsx
  - apps/frontend/src/components/CodeEditorModal.tsx
  - apps/frontend/src/components/ExecutionDrawer.tsx
  - apps/frontend/src/utils/graphLayout.ts
---

# Frontend Canvas & UX

Frontend สร้างด้วย **React 19 + Vite 6 + Tailwind v4 + `@xyflow/react` + CodeMirror 6** โดยทำงานแบบ Offline-capable (bundle editor/fonts ครบ ไม่พึ่ง CDN ภายนอก)

---

## 1. Top-Level Pages (`App.tsx`)

- **Workflows (`canvas`):** Left Sidebar (Workflow list + Import/Export JSON + Node Palette + Custom Nodes Palette), Center React Flow Canvas + Floating Live HUD Pill + Bottom `ExecutionDrawer`, Right 3-Tab `NodeInspector`
- **Connections & Auth (`ConnectionsPage.tsx`):** จัดการ `DEV`/`UAT`/`PROD` Base URL + Multi-header secrets
- **Custom Nodes & MCP (`CustomNodesAndMcpPage.tsx`):** Author/Test/Approve Custom Nodes, Approve AI Draft Workflows, จัดการ MCP Bearer Token
- **Audit Logs (`AuditLogsPage.tsx`):** ดูประวัติ Execution ถาวรทุกครั้ง + สั่ง Retry Failed ย้อนกลับเข้า Canvas ได้ทันที

---

## 2. Canvas Visual Systems

- **`WorkflowNodeCard.tsx`:** แสดงสี/ไอคอนตาม `NODE_META`, ป้าย `▶ Loop Start` / `↩ Loop End`, สถานะ `RUNNING` glow + `durationMs` + `dataPreview`, ปุ่มลัด **Run here** และปุ่มเปิด Mapper / Code Editor
- **`LoopBoundaryLayer.tsx`:** วาดกรอบเส้นประรอบ Loop ทุกชั้นด้วย 4 ชุดสี (`amber` → `fuchsia` → `cyan` → `violet`) คำนวณจาก shared `analyzeLoopScopes()` และขยาย padding อัตโนมัติเมื่อซ้อนกัน
- **`graphLayout.ts` (`Auto Layout` / `Shift+L`):** จัดวางโหนดอัตโนมัติแบบ Waterfall + Nested-Loop-Aware (แยกขา `Done` ไว้นอกกรอบ และกัก Inner `Done` ให้อยู่ในกรอบชั้นนอก)
- **Live Edge Animation:** Edge ที่กำลังส่งข้อมูลเข้าโหนด `running` จะเป็นเส้นฟ้า animated และเปลี่ยนเป็นเขียว/แดงตามผลรันจริง

---

## 3. Node Inspector & n8n-Style Variable Authoring

`NodeInspector.tsx` มี **3 แท็บ** ที่ทำงานร่วมกับ `analyzeUpstreamContext()`:

1. **`Configuration`:**
   - ทุกช่อง Expression ใช้ **`ExpressionInput.tsx`** (แทรกตัวแปรตรงตำแหน่งเคอร์เซอร์ + แสดงป้ายชื่อโหนดต้นทาง + ค่า Preview จริงแบบ Real-time)
   - **`VariablePickerPopover.tsx`:** เรนเดอร์ผ่าน React Portal (`document.body`) พร้อมคำนวณพิกัด viewport ไม่โดนตัดขอบ แบ่งกลุ่มตามต้นทาง (`Previous Input`, `Current Loop`, `Outer Loop`, โหนดต้นน้ำทีละตัวพร้อมระยะห่าง `PREV NODE` / `STEP -N`), ช่อง Search, สาย `Chain: A → B → This Node`, และปุ่ม **▶ Run** ตรงหัวกลุ่มโหนดที่ยังไม่มี live output
   - **HTTP Request JSON Template:** ใช้ `SyntaxEditor` (`forwardRef` รองรับ `insertAtCursor`), Autocomplete เมื่อพิมพ์ `{{`, และ **Live Payload Preview** ที่แสดง JSON จริงหลังแทนค่าตัวแปร
2. **`Upstream (N)`:** แสดง `DATA FLOW CHAIN` breadcrumb + tree ของข้อมูลจากโหนดต้นน้ำทุกตัว คลิกที่ฟิลด์ใดก็ได้เพื่อคัดลอก `{{...}}`
3. **`Output`:** แสดง JSON Output จริงล่าสุดของโหนดนั้น (รวมถึงโหนดที่อยู่ใน Loop!)

---

## 4. Specialized Editors & Modals

- **`SyntaxEditor.tsx` (CodeMirror 6 + One Dark):** ใช้แทน `<textarea>` เสมอสำหรับ JavaScript, Python และ JSON; รองรับ `Mod-Enter` shortcut, custom autocomplete (ทั้ง dot-identifier และ `{{...` template), และ imperative `insertAtCursor()`
- **`FieldMapperModal.tsx`:** GET Schema Discovery + Data Path Picker + SVG Bezier Drag & Drop Mapping + Transforms/Lookup Table + Dry-run JSON Preview + Mapping Presets (ดึงคอลัมน์ต้นทางได้ทั้งจาก Excel, Manual Form, Code, HTTP และ Loop)
- **`CodeEditorModal.tsx`:** Dual JS/Python editor + Snippets + Test Run (`Ctrl+Enter`) + ปุ่ม **Insert Upstream Var** แปลงตัวแปรจากโหนดต้นน้ำเป็น JS (`nodes.id?.body?.data?.id`) หรือ Python (`nodes.get("id", {}).get("body")...`) ตรงตำแหน่งเคอร์เซอร์
- **`ExecutionDrawer.tsx`:** แท็บ `Items` (Inspect Request/Response JSON, Inline Fix Payload + `Retry Failed`, Export `.xlsx`) และแท็บ `Live Node Trace` (chronological trace ทุกโหนด/ทุกแถว)

### Related Pages
- [Expressions, Chaining & Upstream Context](../concepts/expressions-and-chaining.md)
- [Node Catalog](./node-catalog.md)
