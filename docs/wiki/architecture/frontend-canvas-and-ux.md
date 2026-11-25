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

- **`WorkflowNodeCard.tsx`:** แสดงป้ายเลขลำดับการทำงาน **`#1`, `#2`, `#3`...** (คำนวณสดตาม topological flow + loop `item` ก่อน `done` รันเลขใหม่อัตโนมัติเมื่อเพิ่ม/ลบ/ต่อเส้นโหนด), สี/ไอคอนตาม `NODE_META`, ป้าย `▶ Loop Start` / `↩ Loop End`, สถานะ `RUNNING` glow, **`✦ Referenced` cyan spotlight ring** เมื่อชี้เมาส์บน Pill/Picker ที่อ้างถึงโหนดนี้, `durationMs` + `dataPreview`, ปุ่มลัด **Run here** และปุ่มเปิด Mapper / Code Editor
- **`LoopBoundaryLayer.tsx`:** วาดกรอบเส้นประรอบ Loop ทุกชั้นด้วย 4 ชุดสี (`amber` → `fuchsia` → `cyan` → `violet`) คำนวณจาก shared `analyzeLoopScopes()` และขยาย padding อัตโนมัติเมื่อซ้อนกัน
- **`graphLayout.ts` (`Auto Layout` / `Shift+L`):** จัดวางโหนดอัตโนมัติแบบ Waterfall + Nested-Loop-Aware (แยกขา `Done` ไว้นอกกรอบ และกัก Inner `Done` ให้อยู่ในกรอบชั้นนอก)
- **Live Edge Animation:** Edge ที่กำลังส่งข้อมูลเข้าโหนด `running` จะเป็นเส้นฟ้า animated และเปลี่ยนเป็นเขียว/แดงตามผลรันจริง

---

## 3. Node Inspector & n8n-Style Variable Authoring

`NodeInspector.tsx` มี **3 แท็บ** (`Configuration` / `Upstream` / `Output`) พร้อมปุ่ม **`⤢ Expand`** เปิดเป็น **3-Pane Full-Screen Modal (Input | Configuration | Output)** สไตล์ n8n:

1. **`Configuration`:**
   - ทุกช่อง Expression ใช้ **`ExpressionInput.tsx`** ในโหมด **Inline Pill / Token** (แสดง `[ #3 POST User › id × ]` สีตามประเภทโหนด, ชี้เมาส์เพื่อดูค่าจริง + ไฮไลต์การ์ดโหนด `#3` บน Canvas, คลิก Pill เพื่อเปลี่ยนฟิลด์, พิมพ์ `{{` หรือกด `Ctrl+Space` เพื่อเปิด Picker, รองรับ Drag & Drop และมีปุ่มสลับ `Raw` เพื่อพิมพ์เอง)
   - **`VariablePickerPopover.tsx` (2-Pane Smart Picker ~580px):** ฝั่งซ้ายเลือกแหล่งข้อมูล (`Previous Input`, `Current Loop`, `#1`, `#2`, `#3`...), ฝั่งขวาแสดง **⭐ Quick Picks** + หมวดหมู่ฟิลด์ (`Response Body`, `HTTP Status & Headers`, `Loop Item`, `Original Row`), ช่องค้นหาข้ามทุกโหนด, ปุ่ม **▶ Run** บนหัวโหนดที่ยังไม่มี live output และรองรับ **Drag & Drop** (`application/x-apiops-expr`)
   - **HTTP Request JSON Template:** ใช้ `SyntaxEditor` (`forwardRef` รองรับ `insertAtCursor`), รองรับ Drop ตัวแปรจาก Picker/Left Pane ตรงเคอร์เซอร์, Autocomplete เมื่อพิมพ์ `{{`, และ **Live Payload Preview**
2. **`Upstream (N)` / Left Pane ใน 3-Pane Modal:** แสดง `DATA FLOW CHAIN` breadcrumb, ช่องค้นหา + ปุ่มกรองตามโหนด `#1/#2/#3`, และรายการฟิลด์ที่ **ลากวาง (Drag & Drop)** เข้าช่อง Config ตรงกลางหรือคลิกเพื่อคัดลอกได้ทันที
3. **`Output` / Right Pane ใน 3-Pane Modal:** แสดง JSON Output จริงล่าสุดของโหนดนั้น (รวมถึงโหนดที่อยู่ใน Loop!) พร้อมปุ่ม **Run here**

---

## 4. Specialized Editors & Modals

- **`SyntaxEditor.tsx` (CodeMirror 6 + One Dark):** ใช้แทน `<textarea>` เสมอสำหรับ JavaScript, Python และ JSON; รองรับ `Mod-Enter` shortcut, custom autocomplete (ทั้ง dot-identifier และ `{{...` template), และ imperative `insertAtCursor()`
- **`FieldMapperModal.tsx`:** GET Schema Discovery + Data Path Picker + SVG Bezier Drag & Drop Mapping + Transforms/Lookup Table + Dry-run JSON Preview + Mapping Presets (ดึงคอลัมน์ต้นทางได้ทั้งจาก Excel, Manual Form, Code, HTTP และ Loop)
- **`CodeEditorModal.tsx`:** Dual JS/Python editor + Snippets + Test Run (`Ctrl+Enter`) + ปุ่ม **Insert Upstream Var** แปลงตัวแปรจากโหนดต้นน้ำเป็น JS (`nodes.id?.body?.data?.id`) หรือ Python (`nodes.get("id", {}).get("body")...`) ตรงตำแหน่งเคอร์เซอร์
- **`ExecutionDrawer.tsx`:** แท็บ `Items` (Inspect Request/Response JSON, Inline Fix Payload + `Retry Failed`, Export `.xlsx`) และแท็บ `Live Node Trace` (chronological trace ทุกโหนด/ทุกแถว)

### Related Pages
- [Expressions, Chaining & Upstream Context](../concepts/expressions-and-chaining.md)
- [Node Catalog](./node-catalog.md)
