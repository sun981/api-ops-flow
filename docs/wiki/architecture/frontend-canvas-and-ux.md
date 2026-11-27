---
title: Frontend Canvas & UX
type: architecture
updated: 2026-11-27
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
  - apps/frontend/src/components/CurrentTasksMenu.tsx
  - apps/frontend/src/utils/graphLayout.ts
---

# Frontend Canvas & UX

Frontend สร้างด้วย **React 19 + Vite 6 + Tailwind v4 + `@xyflow/react` + CodeMirror 6** โดยทำงานแบบ Offline-capable (bundle editor/fonts ครบ ไม่พึ่ง CDN ภายนอก)

---

## 1. Top-Level Pages (`App.tsx`)

- **Workflows (`canvas`):** Left Sidebar (Workflow list + Import/Export JSON + 13 Built-in Node Palette + Custom Nodes Palette), Center React Flow Canvas (Undo/Redo, Copy/Paste/Duplicate, Pre-Flight Validation Warning Pill, Auto Layout, Sticky Notes) + Floating Live HUD Pill + Bottom `ExecutionDrawer`, Right 3-Tab `NodeInspector`
- **Connections & Auth (`ConnectionsPage.tsx`):** จัดการ `DEV`/`UAT`/`PROD` Base URL + Multi-header secrets (Lazy-loaded)
- **Custom Nodes & MCP (`CustomNodesAndMcpPage.tsx`):** Author/Test/Approve Custom Nodes, Approve AI Draft Workflows, จัดการ MCP Bearer Token (Lazy-loaded)
- **Audit Logs (`AuditLogsPage.tsx`):** ดูประวัติ Execution ถาวรทุกครั้ง (พร้อม `triggeredBy`/`triggerType`, Multi-Step Timeline, Virtualized Table, Retry Failed & Resume Remaining) (Lazy-loaded)
- **Team & Access (`UsersAndRbacPage.tsx` + `LoginScreen.tsx`):** จัดการบัญชีผู้ใช้, role matrix (`admin`/`builder`/`operator`) และสวิตช์เปิด-ปิด Auth & RBAC (Lazy-loaded)

---

## 2. Canvas Visual Systems & Productivity

- **`WorkflowNodeCard.tsx` & `StickyNoteNode.tsx`:** แสดงป้ายเลขลำดับ **`#1..#N`** (ข้าม `sticky_note`), ป้าย `🔇 Muted`, `📌 Pinned`, `⚠ Pre-Flight Error/Warn`, Dynamic output handles ของ `switch`, `✦ Referenced` cyan spotlight ring, และ Sticky Notes 5 สีที่พิมพ์แก้ inline บน Canvas ได้ทันที
- **Undo / Redo & Node Cloning:** รองรับ `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` (เก็บประวัติ 40 snapshot), `Ctrl+D` (Duplicate), `Ctrl+C` / `Ctrl+V` (Copy/Paste) และปุ่มลัดบน Canvas Panel
- **Persistent Last Output Hydration & 📌 Pin Sample Data:** เมื่อเปิด Workflow จะดึง `nodeRuns` ล่าสุดจาก SQLite มาเติม `nodeOutputs` อัตโนมัติ และในแท็บ Output ของ Inspector สามารถ Pin/Edit JSON ข้อมูลตัวอย่างไว้ใช้พัฒนาต่อบน DEV/UAT ได้ทันที
- **Performance & Bundle Splitting:** `VirtualTable.tsx` ทำ windowed rendering สำหรับ Excel Grid (>50 แถว) และ Execution/Audit Tables (>100 แถว) รองรับ 10,000+ แถวลื่น 60 FPS; `vite.config.ts` แยก `manualChunks` (`codemirror`, `xyflow`, `lucide`, `react-vendor`) + `React.lazy` ลดขนาด main chunk ลงเหลือ ~300 kB (~74 kB gzip)
- **Workflow Modals:** `DryRunPreviewModal.tsx` (จำลอง request จริงก่อนยิง), `WorkflowHistoryModal.tsx` (Version Diff & Rollback), `WorkflowAutomationModal.tsx` (Cron / Webhook / Notifications)
- **`LoopBoundaryLayer.tsx`:** วาดกรอบเส้นประรอบ Loop ทุกชั้นด้วย 4 ชุดสี (`amber` → `fuchsia` → `cyan` → `violet`) คำนวณจาก shared `analyzeLoopScopes()` และขยาย padding อัตโนมัติเมื่อซ้อนกัน
- **`graphLayout.ts` (`Auto Layout` / `Shift+L`):** จัดวางโหนดอัตโนมัติแบบ Waterfall + Nested-Loop-Aware (แยกขา `Done` ไว้นอกกรอบ และกัก Inner `Done` ให้อยู่ในกรอบชั้นนอก)
- **Live Edge Animation:** Edge ที่กำลังส่งข้อมูลเข้าโหนด `running` จะเป็นเส้นฟ้า animated และเปลี่ยนเป็นเขียว/แดงตามผลรันจริง

---

## 3. Node Inspector & n8n-Style Variable Authoring

`NodeInspector.tsx` เป็น **Drag-Resizable Sidebar** (ค่าเริ่มต้น `440px`, ลากขอบซ้ายปรับได้ `360–760px`, จำค่าใน `localStorage`, ดับเบิลคลิกขอบเพื่อรีเซ็ต) มี **3 แท็บ** (`Configuration` / `Upstream` / `Output`) พร้อมปุ่ม **`⤢ Expand`** เปิดเป็น **3-Pane Full-Screen Modal (Input | Configuration | Output)** สไตล์ n8n:

1. **`Configuration`:**
   - ทุกช่อง Expression ใช้ **`ExpressionInput.tsx`** ในโหมด **Inline Pill / Token** (แสดง `[ #3 POST User › id × ]` สีตามประเภทโหนด, ชี้เมาส์เพื่อดูค่าจริง + ไฮไลต์การ์ดโหนด `#3` บน Canvas, คลิก Pill เพื่อเปลี่ยนฟิลด์, พิมพ์ `{{` หรือกด `Ctrl+Space` เพื่อเปิด Picker, รองรับ Drag & Drop และมีปุ่มสลับ `Raw` เพื่อพิมพ์เอง)
   - **HTTP Request Endpoint Path / URL:** แยก Method ไว้แถวบนคู่กับ Base URL hint ของ Connection แล้วให้ช่อง Endpoint เต็มความกว้าง 100% ด้วย `ExpressionInput` โหมด `multiline` + `stripNewlines` (textarea ขยายความสูงอัตโนมัติในโหมด Raw และ Live Preview แสดง URL เต็มพร้อม Base URL แบบไม่ตัดคำ)
   - **`VariablePickerPopover.tsx` (2-Pane Smart Picker ~580px):** ฝั่งซ้ายเลือกแหล่งข้อมูล (`Previous Input`, `Current Loop`, `#1`, `#2`, `#3`...), ฝั่งขวาแสดง **⭐ Quick Picks** + หมวดหมู่ฟิลด์ (`Response Body`, `HTTP Status & Headers`, `Loop Item`, `Original Row`), ช่องค้นหาข้ามทุกโหนด, ปุ่ม **▶ Run** บนหัวโหนดที่ยังไม่มี live output และรองรับ **Drag & Drop** (`application/x-apiops-expr`)
   - **HTTP Request JSON Template:** ใช้ `SyntaxEditor` (`forwardRef` รองรับ `insertAtCursor`), รองรับ Drop ตัวแปรจาก Picker/Left Pane ตรงเคอร์เซอร์, Autocomplete เมื่อพิมพ์ `{{`, และ **Live Payload Preview**
2. **`Upstream (N)` / Left Pane ใน 3-Pane Modal:** แสดง `DATA FLOW CHAIN` breadcrumb, ช่องค้นหา + ปุ่มกรองตามโหนด `#1/#2/#3`, และรายการฟิลด์ที่ **ลากวาง (Drag & Drop)** เข้าช่อง Config ตรงกลางหรือคลิกเพื่อคัดลอกได้ทันที
3. **`Output` / Right Pane ใน 3-Pane Modal:** แสดง JSON Output จริงล่าสุดของโหนดนั้น (รวมถึงโหนดที่อยู่ใน Loop!) พร้อมปุ่ม **Run here**

---

## 4. Specialized Editors & Modals

- **`SyntaxEditor.tsx` (CodeMirror 6 + One Dark):** ใช้แทน `<textarea>` เสมอสำหรับ JavaScript, Python และ JSON; รองรับ `Mod-Enter` shortcut, custom autocomplete (ทั้ง dot-identifier และ `{{...` template), และ imperative `insertAtCursor()`
- **`FieldMapperModal.tsx`:** GET Schema Discovery + Data Path Picker + SVG Bezier Drag & Drop Mapping + Transforms/Lookup Table + Dry-run JSON Preview + Mapping Presets (ดึงคอลัมน์ต้นทางได้ทั้งจาก Excel, Manual Form, Code, HTTP และ Loop)
- **`CodeEditorModal.tsx`:** Dual JS/Python editor + Snippets + Test Run (`Ctrl+Enter`) + ปุ่ม **Insert Upstream Var** แปลงตัวแปรจากโหนดต้นน้ำเป็น JS (`nodes.id?.body?.data?.id`) หรือ Python (`nodes.get("id", {}).get("body")...`) ตรงตำแหน่งเคอร์เซอร์
- **`ExecutionDrawer.tsx`:** แท็บ `Items` (Inspect Request/Response JSON, Inline Fix Payload + `Retry Failed`, Export `.xlsx`) และแท็บ `Live Node Trace` (chronological trace ทุกโหนด/ทุกแถว) พร้อมป้ายระบุแหล่งที่มา (`MCP Agent`, `Cron`, `Webhook`)
- **`CurrentTasksMenu.tsx` + Live External Task Banner (`App.tsx`):** ปุ่ม `Tasks` / `N Running` บน Top Navbar ที่เชื่อมต่อ Global SSE (`/api/executions/active/stream`) ตลอดเวลา แสดงรายการงานที่กำลังรันและเพิ่งจบจากทุกแหล่ง (`MCP Agent`, `Cron`, `Webhook`, `Manual`) พร้อมโหนดปัจจุบัน, progress bar, elapsed timer, ปุ่ม **Watch Live** (สลับไป Workflow นั้นและ attach เข้า `/api/executions/:id/stream` เพื่อ replay + ดูสดบน Canvas), ปุ่ม **Stop** ฉุกเฉิน, สวิตช์ **Auto-watch** เมื่อ Workflow ที่เปิดอยู่ถูกรันจากภายนอก, และแถบ Live Progress Banner ใต้ Navbar สำหรับงานที่กำลังรันอยู่บน Workflow/แท็บอื่น

### Related Pages
- [Expressions, Chaining & Upstream Context](../concepts/expressions-and-chaining.md)
- [Node Catalog](./node-catalog.md)
