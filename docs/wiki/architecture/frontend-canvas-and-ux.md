---
title: Frontend Canvas & UX
type: architecture
updated: 2026-12-07
source_files:
  - apps/frontend/src/App.tsx
  - apps/frontend/src/theme/ThemeProvider.tsx
  - apps/frontend/src/theme/themeEngine.ts
  - apps/frontend/src/components/ThemeMenuAndDrawer.tsx
  - apps/frontend/src/index.css
  - packages/shared/src/theme.ts
  - apps/frontend/src/components/ProjectManagerModal.tsx
  - apps/frontend/src/components/WorkflowNodeCard.tsx
  - apps/frontend/src/components/LoopBoundaryLayer.tsx
  - apps/frontend/src/components/NodeInspector.tsx
  - apps/frontend/src/components/DbOperationInspectorSection.tsx
  - apps/frontend/src/components/GroupToComponentModal.tsx
  - apps/frontend/src/components/CanvasQuickAddMenu.tsx
  - apps/frontend/src/components/CanvasContextMenu.tsx
  - apps/frontend/src/components/VariablePickerPopover.tsx
  - apps/frontend/src/components/ExpressionInput.tsx
  - apps/frontend/src/components/SyntaxEditor.tsx
  - apps/frontend/src/components/FieldMapperModal.tsx
  - apps/frontend/src/components/CodeEditorModal.tsx
  - apps/frontend/src/components/ExecutionDrawer.tsx
  - apps/frontend/src/components/CurrentTasksMenu.tsx
  - apps/frontend/src/utils/graphLayout.ts
  - apps/frontend/src/hooks/useWorkflowLiveSync.ts
  - apps/frontend/src/hooks/useWatchAiMode.ts
  - apps/frontend/src/components/RemoteChangeBanner.tsx
  - apps/frontend/src/components/WatchAiCanvas.tsx
  - packages/shared/src/liveSync.ts
  - packages/shared/src/diffOverlay.ts
  - packages/shared/src/jsonPreview.ts
---

# Frontend Canvas & UX

Frontend สร้างด้วย **React 19 + Vite 6 + Tailwind v4 + `@xyflow/react` + CodeMirror 6** โดยทำงานแบบ Offline-capable (bundle editor/fonts ครบ ไม่พึ่ง CDN ภายนอก)

---

## 1. Top-Level Pages (`App.tsx`)

- **Workflows (`canvas`):** Two-tier decluttered chrome — Top Global Navbar (Navigation + Tasks + ENV + Primary `Save`/`Dry-Run`/`Run`, auto-hidden in Subgraph Mode) + Tier-2 Context Bar (Inline-editable Workflow Title + **Project Selector Pill** + **`Notes` Global Canvas Toggle** + `Versions`/`Triggers`/`Builder`/`Import`/`Export`, seamlessly swapped for the emerald Subgraph Breadcrumb Bar when editing a Component); Collapsible Left Sidebar (`localStorage`-persisted) with **Project Switcher** (`All Projects` / Project list / `Unassigned` + `ProjectManagerModal` for create/edit/color/safe-delete), inline `+ New` workflow creation (auto-assigns active Project), quick hover **Move to Project**, Palette Search, **Components pinned at top** (with hover `Edit Subgraph` & `Settings` buttons), and collapsible Node category groups; Center React Flow Canvas + Floating Live HUD + Bottom `ExecutionDrawer` (with 1-click **Save to Wiki** on HTTP items), Right 4-Tab `NodeInspector` (`Configuration` / `Upstream` / `Output` / **`Notes`**), and semantic color-coded Toasts (`success`/`error`/`warning`/`info`) with zero native `confirm()`/`prompt()` dialogs anywhere in the app
- **API Wiki (`WikiPage.tsx` + `CurlImportModal.tsx` + `WikiQuickModal.tsx` + `MarkdownViewer.tsx`):** ชั้นหนังสือเก็บเอกสาร API แยกตามผู้ให้บริการ/ระบบ (เช่น Kissflow, ERP) รองรับทั้งหน้า `Guide` (Markdown split editor/preview) และ `Endpoint Spec` (`Method`/`Path`/Query Params/Headers/Sample JSON ด้วย `SyntaxEditor`, ป้าย `Network Capture` / `Official Docs` / `AI Discovered` และ `Verified` / `AI Draft` / `Updated by AI`), ปุ่ม **Paste cURL / fetch** จาก Chrome DevTools พร้อม auto-mask secrets, Revision History & Revert, Export/Import `.wiki.json`, ปุ่ม **Use in Workflow** และ **Used in N Workflows** reverse lookup (Lazy-loaded)
- **Connections & Auth (`ConnectionsPage.tsx`):** จัดการ `DEV`/`UAT`/`PROD` Base URL + Multi-header secrets (Lazy-loaded)
- **Custom Nodes & MCP (`CustomNodesAndMcpPage.tsx`):** Author/Test/Approve Custom Nodes, Approve AI Draft Workflows, จัดการ MCP Bearer Token (Lazy-loaded)
- **Audit Logs (`AuditLogsPage.tsx`):** ดูประวัติ Execution ถาวรทุกครั้งพร้อม **Project Filter** และ Project badge (พร้อม `triggeredBy`/`triggerType`, Multi-Step Timeline, Virtualized Table, Retry Failed & Resume Remaining) (Lazy-loaded) — โหลด detail แบบ `items=none&outputs=none` (ชื่อไฟล์ export อ่านจาก `outputPreview`) และ item logs ทีละ 500 แถวผ่าน `GET /api/executions/:id/items` พร้อม filter `All`/`Failed` + `โหลดเพิ่ม`; หลัง Fix payload จะโหลดแถวที่แสดงอยู่ซ้ำ (เป็นชุดละ ≤1000) เพื่อให้ Patch History อัปเดต
- **Team & Access (`UsersAndRbacPage.tsx` + `LoginScreen.tsx`):** จัดการบัญชีผู้ใช้, role matrix (`admin`/`builder`/`operator`) และสวิตช์เปิด-ปิด Auth & RBAC (Lazy-loaded)

---

## 2. Canvas Visual Systems & Productivity

- **`WorkflowNodeCard.tsx` & `StickyNoteNode.tsx`:** แสดงป้ายเลขลำดับ **`#1..#N`** (ข้าม `sticky_note`), ป้าย `🔇 Muted`, `📌 Pinned`, `⚠ Pre-Flight Error/Warn`, Dynamic output handles ของ `switch`, การ์ด **`db_operation`** พร้อมป้ายสี `SELECT`/`INSERT`/`UPDATE`/`DELETE`/`RAW SQL`, การ์ด **ComfyUI-style Composite Component** ที่มีป้าย `Component`, Dynamic Named Input/Output Port Handles สีแยกตามขา และปุ่มลัด **Edit Subgraph Inside**, และ **`StickyNoteNode.tsx`** แบบอัปเกรดครบชุด: ลากปรับขนาดด้วย `<NodeResizer>` (`180–2400 × 90–1800`), โหมด **Section / Group Frame** (`zIndex: -10` พื้นหลังโปร่งใส ลากหัวกรอบย้ายโหนดข้างในยกชุด / กด `Alt` ค้างย้ายเฉพาะกรอบ / `Fit to Nodes` / คลิกขวา `Wrap in Section Frame`), **Markdown Preview + Interactive Checklist (`- [ ]`/`- [x]` พร้อมตัวนับ `checked/total`)**, พับ/กาง (`Collapse`), ป้ายสถานะ (`Note`/`Warn`/`Done`/`WIP`/`Spec`/`Ref`), ฟอนต์ `S/M/L`, 7 สี, Quick Templates, Pin/Lock, และชิป `#N` คลิกกระโดดโฟกัสไปที่โหนดปลายทางบน Canvas ทันที
- **ComfyUI Component Grouping & Subgraph Drill-Down (`App.tsx` + `GroupToComponentModal.tsx`):**
  - เลือกหลายโหนดบน Canvas (`Shift+Click` / Box Select) → ปุ่ม **Group into Component (N)** แปลงกลุ่มโหนดเป็น 1 กล่อง Component พร้อมสร้าง `component_input` / `component_output` และ rewire สายเข้า-ออกอัตโนมัติ
  - ดับเบิลคลิกที่การ์ด Component (หรือกด **Edit Subgraph Inside**) → เจาะเข้าไปแก้ไส้ในบน React Flow Canvas เดียวกันพร้อม **Breadcrumb Bar** (`Workflow › Component A › Component B`), ปุ่ม **Dry-Run / Test (DEV)** ที่แสดงสีผลรันสดบนทุกโหนดย่อย, และ Variable Picker แสดงกลุ่ม `Component Params & Ports` (`{{params.*}}` / `{{ports.*}}`)
- **Database Connections & DB Inspector (`ConnectionsPage.tsx` + `DbOperationInspectorSection.tsx`):** แยกประเภท HTTP API กับ Database (`PostgreSQL`, `MySQL/MariaDB`, `SQLite`, `MSSQL`) พร้อมปุ่ม **Test DB Connection**, **Discover Tables & Columns** แบบคลิกเพิ่มคอลัมน์/WHERE ได้ทันที และ SQL Editor ด้วย CodeMirror 6 (`@codemirror/lang-sql`)
- **Undo / Redo & Node Cloning:** รองรับ `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` (เก็บประวัติ 40 snapshot), `Ctrl+D` (Duplicate), `Ctrl+C` / `Ctrl+V` (Copy/Paste) และปุ่มลัดบน Canvas Panel
- **Persistent Last Output Hydration & 📌 Pin Sample Data:** เมื่อเปิด Workflow จะดึง `nodeRuns` ล่าสุดจาก SQLite มาเติม `nodeOutputs` อัตโนมัติ และในแท็บ Output ของ Inspector สามารถ Pin/Edit JSON ข้อมูลตัวอย่างไว้ใช้พัฒนาต่อบน DEV/UAT ได้ทันที
- **Performance & Bundle Splitting:** `VirtualTable.tsx` ทำ windowed rendering สำหรับ Excel Grid (>50 แถว) และ Execution/Audit Tables (>100 แถว) รองรับ 10,000+ แถวลื่น 60 FPS; `vite.config.ts` แยก `manualChunks` (`codemirror`, `xyflow`, `lucide`, `react-vendor`) + `React.lazy` ลดขนาด main chunk ลงเหลือ ~300 kB (~74 kB gzip)
- **Large Output Guardrails (ห้าม render output เต็มก้อนลง DOM):** `nodeOutputs` เก็บ output เต็มไว้ใน memory (ใช้ต่อกับ Mapper/Picker/Pin) แต่ทุกจุดที่ **แสดงผล** ต้องผ่าน shared `buildJsonDisplayPreview()` (`jsonPreview.ts`: ตัด array เหลือ 50 รายการ + marker `… N more items`, object 200 keys, string 2,000 ตัว, ลึก 12 ชั้น, ข้อความรวม ≤200k ตัว — display-only ห้ามเอาไปใช้เป็นข้อมูลรัน) และรายการ field ต่อกลุ่ม/หมวดใน Upstream tab + `VariablePickerPopover` render ทีละ 200 พร้อมปุ่ม `แสดงเพิ่ม` (ค้นหายังค้นครบทุก field) — วัดจริง (production build, output 20k แถว + object 5k keys): แท็บ Output ค้าง 2.5 วิ → ไม่มี long frame, แท็บ Upstream ค้าง 6.4 วิ / ~910k DOM elements → ~6k elements; มุมมองดีบัก (Inspect Request/Response ใน `ExecutionDrawer`, Mapper payload preview, HTTP JSON template preview) ใช้ `JSON_DEBUG_PREVIEW_OPTIONS` (string 50k ตัว, array 500, ข้อความรวม ≤500k) เพื่อให้ error body ยาว ๆ ยังอ่านได้; Save-to-Wiki **response** sample ใช้ `trimJsonSample()` (ตัด array เหลือ 5 รายการ ไม่แทรก marker) ส่วน request sample บันทึกเต็มเหมือนเดิม
- **Workflow Modals:** `DryRunPreviewModal.tsx` (จำลอง request จริงก่อนยิง), `WorkflowHistoryModal.tsx` (Version Diff & Rollback), `WorkflowAutomationModal.tsx` (Cron / Webhook / Notifications)
- **`LoopBoundaryLayer.tsx`:** วาดกรอบเส้นประรอบ Loop ทุกชั้นด้วย 4 ชุดสี (`amber` → `fuchsia` → `cyan` → `violet`) คำนวณจาก shared `analyzeLoopScopes()` และขยาย padding อัตโนมัติเมื่อซ้อนกัน
- **`graphLayout.ts` (`Auto Layout` / `Shift+L`):** จัดวางโหนดอัตโนมัติแบบ Smart Waterfall + Nested-Loop-Aware: คงขา `Done` สั้น ๆ (≤ 4 โหนด / ไม่มี Loop ต่อ) ไว้ทางขวาใต้กรอบ Loop โดยตรงไม่โยนย้อนซ้าย, แยกขึ้น Waterfall Tier ใหม่เมื่อเป็น Stage ที่มี Loop ถัดไปหรือยาว, จัดแนวศูนย์กลาง (Center-to-Center) ตามความสูง/ความกว้างจริงของโหนด, เรียงโหนดต้นทางตามลำดับ Input Port เพื่อลดสายไขว้, และรักษาตำแหน่ง `sticky_note` ใกล้โหนดอ้างอิง (หรือเลื่อนขึ้นแถบบนสุดเมื่อทับโหนด) แทนการโยนลงล่างสุด
- **ComfyUI Canvas Ergonomics (`CanvasQuickAddMenu.tsx`, `CanvasContextMenu.tsx`, `App.tsx`, `index.css`):**
  - **Quick-Add Search Popup:** เปิดด้วย **Double-click พื้นว่าง**, ปุ่ม **`Space`**, ปุ่ม **`+ Add (Space)`** หรือ **ลากปลายสายปล่อยบนพื้นว่าง (Drop-Wire Auto-Connect)** ค้นหาได้ทั้ง Components, Built-in Nodes และ Code Nodes พร้อมปุ่มลูกศร `↑↓` + `Enter` และเชื่อมต่อสายให้อัตโนมัติ (รองรับทั้งลากจาก Output ไปสร้างปลายทาง และลากย้อนจาก Input ไปสร้างต้นทาง)
  - **Drag & Drop จาก Sidebar:** ลาก Built-in Node, Composite Component หรือ Code Node จากแถบซ้ายมาวางตรงตำแหน่งเมาส์บน Canvas ได้ทันทีพร้อมเส้นไฮไลต์ Drop Zone
  - **Right-Click Context Menu:** คลิกขวาบนพื้นว่าง (`Add Node`, `Add Sticky Note`, `Paste Here`, `Auto Layout`, `Fit View`), บนโหนด (`Edit Subgraph`, `Group into Component`, `Run to Here`, `Duplicate`, `Copy`, `Mute`, `Delete`), บน Multi-Selection และบนสายไฟ (**`Insert Node Between...`** แทรกโหนดกลางสายพร้อมแตกสายเป็น 2 เส้นอัตโนมัติ / `Delete Wire`)
  - **Semantic Port-Colored Edges (`renderedEdges`):** ย้อมสีสายไฟ + หัวลูกศรอัตโนมัติตามสี Output Port ของ Composite Component (`emerald`/`amber`/`rose`/`sky`/`cyan`/`violet`), `If` (`true`/`false`), `Loop` (`item`/`done`), `Switch` cases และประเภทโหนดต้นทาง โดยยังคง animated glow สีฟ้า/เขียว/แดงขณะรันจริง
- **Live Edge Animation:** Edge ที่กำลังส่งข้อมูลเข้าโหนด `running` จะเป็นเส้นฟ้า animated และเปลี่ยนเป็นเขียว/แดงตามผลรันจริง
- **Realtime Live Sync (`hooks/useWorkflowLiveSync.ts` + shared `decideRemoteAction`):** เปิด `EventSource('/api/events/stream')` เส้นเดียวต่อแท็บ (จุดสถานะเขียว/เทาข้างปุ่ม Save) แล้ว refetch ผ่าน REST ที่ redact แล้วเสมอ — Sidebar อัปเดตเมื่อมี workflow ใหม่/ลบ/ย้าย, Draft ใหม่จาก MCP ขึ้น toast `AI proposed changes (rev N)` พร้อมปุ่ม Review + badge, คอมเมนต์รีเฟรชเอง; ถ้า workflow ที่เปิดอยู่ถูกแก้จากที่อื่นและ Canvas **ไม่มีของค้าง** → reload อัตโนมัติ + toast `Workflow updated by AI Agent`; ถ้า **มีของค้าง หรือกำลังรัน execution / อยู่ใน Component subgraph (busy)** → ไม่ reload แต่ขึ้น **`RemoteChangeBanner`** (Load latest / View diff แบบ diff-only ใน ReviewChangesModal / Overwrite ด้วย `force`) — event ของการเซฟตัวเองถูกพักคิวระหว่าง `saving` และกรองด้วย `revision <= known` จึงไม่ reload ตัวเอง; หลุดแล้วต่อใหม่จะ resync ทั้งหมด
- **Save Conflict Guard:** `handleSaveWorkflow` ส่ง `expectedRevision` เสมอ — ได้ 409 จะคง `dirty` ไว้, ขึ้น banner และคืน `null`; ปุ่ม Run/Export ที่เซฟก่อนจะ **ยกเลิกการกระทำ** ถ้าเซฟชน (Dry-Run ไม่ถูกบล็อกเพราะไม่เซฟและเป็น zero-HTTP preview ของ canvas ปัจจุบัน)
- **Watch AI Mode (`hooks/useWatchAiMode.ts` + `WatchAiCanvas.tsx` + shared `buildDiffOverlayGraph`):** ปุ่ม `Watch AI (N)` เปิดได้เมื่อไม่มีของค้าง — ตาม draft `pending_review` ล่าสุด (เลือกตัวอื่นได้), แสดงชั้น React Flow แบบ read-only ทับ Canvas จริง (Canvas จริงยัง mount อยู่และไม่ถูกแตะ; `effectiveLocked` รวมสถานะ watching) โดยใช้ `WorkflowNodeCard` จริงพร้อม `diffStatus` (เขียว `+ Added` / เหลือง `~ Modified` / แดงจางขีดฆ่า `− Removed`), แถบม่วงแสดง `rev N · +a ~b −c` + `aiSummary` + ปุ่ม Review / Approve; ทุก `draft.updated` จะ rebuild overlay และ pulse ~2 วิเฉพาะโหนดที่เปลี่ยนจาก revision ก่อน (`changedNodeIdsBetween`), คลิกโหนดเปิด ReviewChangesModal โฟกัสโหนดนั้น (`initialNodeId`), ออกจากโหมดอัตโนมัติเมื่อ draft ถูก approve/request changes/invalidate/ลบ หรือสลับ workflow — ReviewChangesModal รีเซ็ต state เฉพาะตอนเปิด (ไม่รีเซ็ตทุกครั้งที่ drafts ถูก refetch)

---

## 3. Node Inspector & n8n-Style Variable Authoring

`NodeInspector.tsx` เป็น **Drag-Resizable Sidebar** (ค่าเริ่มต้น `440px`, ลากขอบซ้ายปรับได้ `360–760px`, จำค่าใน `localStorage`, ดับเบิลคลิกขอบเพื่อรีเซ็ต) มี **3 แท็บ** (`Configuration` / `Upstream` / `Output`) พร้อมปุ่ม **`⤢ Expand`** เปิดเป็น **3-Pane Full-Screen Modal (Input | Configuration | Output)** สไตล์ n8n:

1. **`Configuration`:**
   - ทุกช่อง Expression ใช้ **`ExpressionInput.tsx`** ในโหมด **Inline Pill / Token** (แสดง `[ #3 POST User › id × ]` สีตามประเภทโหนด, ชี้เมาส์เพื่อดูค่าจริง + ไฮไลต์การ์ดโหนด `#3` บน Canvas, คลิก Pill เพื่อเปลี่ยนฟิลด์, พิมพ์ `{{` หรือกด `Ctrl+Space` เพื่อเปิด Picker, รองรับ Drag & Drop และมีปุ่มสลับ `Raw` เพื่อพิมพ์เอง)
   - **HTTP Request Endpoint Path / URL:** แยก Method ไว้แถวบนคู่กับ Base URL hint ของ Connection แล้วให้ช่อง Endpoint เต็มความกว้าง 100% ด้วย `ExpressionInput` โหมด `multiline` + `stripNewlines` (textarea ขยายความสูงอัตโนมัติในโหมด Raw และ Live Preview แสดง URL เต็มพร้อม Base URL แบบไม่ตัดคำ)
   - **`VariablePickerPopover.tsx` (2-Pane Smart Picker ~580px):** ฝั่งซ้ายเลือกแหล่งข้อมูล (`Previous Input`, `Current Loop`, `#1`, `#2`, `#3`...), ฝั่งขวาแสดง **⭐ Quick Picks** + หมวดหมู่ฟิลด์ (`Response Body`, `HTTP Status & Headers`, `Loop Item`, `Original Row`), ช่องค้นหาข้ามทุกโหนด, ปุ่ม **▶ Run** บนหัวโหนดที่ยังไม่มี live output และรองรับ **Drag & Drop** (`application/x-apiops-expr`)
   - **HTTP Request JSON Template:** ใช้ `SyntaxEditor` (`forwardRef` รองรับ `insertAtCursor`), รองรับ Drop ตัวแปรจาก Picker/Left Pane ตรงเคอร์เซอร์, Autocomplete เมื่อพิมพ์ `{{`, และ **Live Payload Preview**
2. **`Upstream (N)` / Left Pane ใน 3-Pane Modal:** แสดง `DATA FLOW CHAIN` breadcrumb, ช่องค้นหา + ปุ่มกรองตามโหนด `#1/#2/#3`, และรายการฟิลด์ที่ **ลากวาง (Drag & Drop)** เข้าช่อง Config ตรงกลางหรือคลิกเพื่อคัดลอกได้ทันที
3. **`Output` / Right Pane ใน 3-Pane Modal:** แสดง JSON Output จริงล่าสุดของโหนดนั้น (รวมถึงโหนดที่อยู่ใน Loop!) พร้อมปุ่ม **Run here** — output ใหญ่จะแสดงแบบตัดทอน (`buildJsonDisplayPreview`) พร้อมแถบ `แสดงบางส่วน…` และปุ่ม **Full JSON** ดาวน์โหลดตัวเต็ม; Pinned JSON ที่ใหญ่เกิน 5 MB จะไม่ถูกโหลดเข้า inline editor

---

## 4. Specialized Editors & Modals

- **`SyntaxEditor.tsx` (CodeMirror 6 + Live Dark/Light Themes):** ใช้แทน `<textarea>` เสมอสำหรับ JavaScript, Python, SQL และ JSON; รองรับ `Mod-Enter` shortcut, custom autocomplete (ทั้ง dot-identifier และ `{{...` template), hover docs สำหรับ `sdk.*`, imperative `insertAtCursor()`, และสลับธีม Dark (`oneDark`) / Light (`HighlightStyle`) สดผ่าน `Compartment` โดยไม่รีเซ็ต cursor หรือ remount editor (ปรับแยกเป็น `Follow App` / `Always Dark` / `Always Light` ได้)
- **Theme System & Customizer (`packages/shared/src/theme.ts`, `theme/ThemeProvider.tsx`, `theme/themeEngine.ts`, `components/ThemeMenuAndDrawer.tsx`, `index.css`, `index.html`):**
  - รองรับ **Dark / Light / Auto (OS `prefers-color-scheme`)** + 6 Built-in Presets (4 Dark: *Slate Dark*, *Obsidian Zinc*, *Nord Frost*, *Midnight Violet* + 2 Light: *Clean Light*, *Warm Paper*) และสร้าง/บันทึก Custom Themes ได้หลายอัน (Create / Duplicate / Rename / Delete / Reset + Export/Import `.theme.json` ที่ validate ด้วย Zod + strict hex regex กัน CSS injection)
  - **Hybrid Tailwind v4 Token Architecture:** `ThemeProvider` inject CSS custom properties (`--color-slate-50..950`, `--color-indigo-50..950`, `--rf-*`, `--editor-*`, `--surface-code`, `--modal-backdrop`, `--scrollbar-*`) ลง `document.documentElement` และเก็บ FOUC snapshot ไว้ใน `localStorage` เพื่อให้ inline script ใน `index.html` apply ธีมก่อน React mount; ใน Light Mode (`html[data-theme-mode="light"]`) `index.css` จะ calibrate เฉดสี semantic (`emerald`, `amber`, `rose`, `sky`, `cyan`, `violet`, `fuchsia` ฯลฯ) เพื่อล็อกความหมายด้านความปลอดภัย (`PROD` แดง, `UAT` เหลือง, `DEV` เขียว, สีแยกประเภทโหนด) ให้คงเดิมแต่คมชัดบนพื้นสว่าง
  - **UI Entry Point:** ปุ่มไอคอน Palette บน Top Navbar ข้าง `CurrentTasksMenu` เปิด Quick Switcher Popover (สลับ Dark/Light/Auto + Presets ใน 1 คลิก) และปุ่ม **Customize Theme Studio** เปิด Slide-over Drawer ด้านขวาแบบไม่บังหน้าจอ (ปรับ Mode, Neutral Surface Tone/Custom Tint, Brand Accent, Canvas BG, Grid Style `Dots`/`Lines`/`Cross`/`None`, Editor Mode พร้อมเห็น React Flow Canvas ทั้ง 3 จุดเปลี่ยนแบบ Live)
- **`FieldMapperModal.tsx`:** GET Schema Discovery + **Paste Sample JSON** (`SyntaxEditor`) + Data Path Picker + Multi-CSV Named Ports (ตารางหลัก + ตารางลูก 1:N, ขา `+ CSV` ลากปล่อยบนการ์ดโหนด) + Expandable `array[]` item mapping (`object[]` / `primitive[]`, child row filters, `[]` vs `Omit field`) + SVG Bezier Drag & Drop + Transforms/Lookup Table + **Reference ID Live Preview & Key/Orphan Diagnostics** (Zero HTTP calls) + Mapping Presets (ดึงคอลัมน์ต้นทางได้ทั้งจาก Excel/CSV, Manual Form, Code, HTTP และ Loop); Live Preview dry-run **ทุกแถวเสมอ** (diagnostics ต้องตรง) แต่เมื่อแถวต้นทางรวม >2,000 จะ debounce 300ms ตาม config (แสดง `กำลังอัปเดต preview…`), ตาราง source ถูก cache ต่อ output object (`mapperTableCache` ใน `App.tsx`) และ modal คง `normalizedTables` เดิมเมื่อ rows/columns/labels ไม่เปลี่ยน (เทียบ row pointer ทีละตัว จึงครอบคลุม multi-port ที่ต่อ array ใหม่ทุกครั้ง) เพื่อไม่ให้ dry-run วิ่งทุก keystroke (production build, 20k แถว: single-table ~197ms → ~35ms, 2 ports parent+child ~120ms → ~10ms ต่อ keystroke); dropdown Reference ID render สูงสุด 300 option (ที่เหลือใช้ Filter ID / Prev-Next)
- **`CodeEditorModal.tsx`:** Dual JS/Python editor + Snippets + Test Run (`Ctrl+Enter`) + ปุ่ม **Insert Upstream Var** แปลงตัวแปรจากโหนดต้นน้ำเป็น JS (`nodes.id?.body?.data?.id`) หรือ Python (`nodes.get("id", {}).get("body")...`) ตรงตำแหน่งเคอร์เซอร์
- **`ExecutionDrawer.tsx`:** แท็บ `Items` (Inspect Request/Response JSON, Inline Fix Payload + `Retry Failed`, Export `.xlsx`) และแท็บ `Live Node Trace` (chronological trace ทุกโหนด/ทุกแถว) พร้อมป้ายระบุแหล่งที่มา (`MCP Agent`, `Cron`, `Webhook`) — **Paged mode (prop `itemsPaging`):** เมื่อ Inspect งานที่จบแล้ว (Current Tasks → Recently Finished) `App.tsx` โหลด detail แบบ `items=none` แล้วดึง item logs ทีละ 500 แถวจาก `GET /api/executions/:id/items` พร้อมแถบ `All (N)` / `Failed (N)` (filter ฝั่ง server เพื่อให้แถวที่ fail แก้ & retry ได้เสมอ) และปุ่ม `โหลดเพิ่ม`; ตัวนับ OK/Failed, progress bar และ `Retry Failed (N)` ใช้ `statusCounts` จาก server; ระหว่างรันสด (SSE) ยังเป็นโหมดเดิม (`itemsPaging = null`, items สะสมจาก `item:logged`; item ที่ replay จาก buffer เป็นแบบ slim จึงโหลดตัวเต็มจาก `GET /api/executions/:id/items` ผ่าน `createItemLogBackfiller` แล้ว merge ตาม id — #8 Stage 3)
- **`CurrentTasksMenu.tsx` + Live External Task Banner (`App.tsx`):** ปุ่ม `Tasks` / `N Running` บน Top Navbar ที่เชื่อมต่อ Global SSE (`/api/executions/active/stream`) ตลอดเวลา แสดงรายการงานที่กำลังรันและเพิ่งจบจากทุกแหล่ง (`MCP Agent`, `Cron`, `Webhook`, `Manual`) พร้อมโหนดปัจจุบัน, progress bar, elapsed timer, ปุ่ม **Watch Live** (สลับไป Workflow นั้นและ attach เข้า `/api/executions/:id/stream` เพื่อ replay + ดูสดบน Canvas), ปุ่ม **Stop** ฉุกเฉิน, สวิตช์ **Auto-watch** เมื่อ Workflow ที่เปิดอยู่ถูกรันจากภายนอก, และแถบ Live Progress Banner ใต้ Navbar สำหรับงานที่กำลังรันอยู่บน Workflow/แท็บอื่น

### Related Pages
- [Expressions, Chaining & Upstream Context](../concepts/expressions-and-chaining.md)
- [Node Catalog](./node-catalog.md)
