# API Ops Flow — Visual Production API Runner

เครื่องมือยิง API สำหรับใช้งานจริง (Production-ready Visual Node Workflow) ที่ออกแบบมาเฉพาะสำหรับงาน Low-code Operations โดยเฉพาะเคส **นำรายชื่อจากไฟล์ Excel มายิงเข้า API ทีละรายการเมื่อชื่อคอลัมน์ไม่ตรงกัน**

## ฟีเจอร์หลัก
- **Visual Node Workflow (Full Control Graph):** ลากต่อโหนดอิสระ 10 โหนดหลัก (`Excel/CSV Input`, `Manual Form Input`, `Field Mapper`, `Code (JS / Python)`, `Custom Node`, `Loop`, `If Condition`, `Merge/Collect`, `HTTP Request`, `Export Excel/CSV`) พร้อมช่องค้นหา Workflow (`Filter workflows...`)
- **n8n-Style Chaining & Grouped Variable Picker (`A → B → C`):**
  - ต่อสายโหนดได้ต่อเนื่องทั้งในและนอก Loop โดยใช้ `{{input}}` (ข้อมูลจากโหนดก่อนหน้าและทะลุผ่าน `If` อัตโนมัติ), อ้างอิงโหนดต้นน้ำตัวไหนก็ได้ทั้งแบบ ID (`{{http_a.body.id}}`) และแบบชื่อโหนด (`{{$("Node A").body.id}}`), และคงค่า `{{loop.item}}` ให้ตรงเสมอ
  - ตัวเลือกตัวแปรแยกกลุ่มตามชื่อโหนดต้นน้ำ + ระยะห่าง (`INPUT`, `LOOP`, `PREV NODE`, `STEP -2...`), แท็บ **Upstream** ดูสายข้อมูลทั้งหมด (`DATA FLOW CHAIN`), แทรกตัวแปรตรงเคอร์เซอร์ + Autocomplete `{{` ใน JSON Template พร้อม **Live Source Badges & Preview** ใต้ช่องกรอก
  - เก็บ Output จริงแยกของทุกโหนดใน Loop และกด **Run here** บนโหนดใน Loop ได้อย่างปลอดภัย (รันเฉพาะ Row 1 และหยุดที่โหนดนั้น)
- **Recursive Nested Loops, Multi-Color Loop Boundaries & Auto-Layout (`Shift+L`):**
  - รองรับ **Loop ซ้อน Loop** แบบ Recursive (สูงสุด 4 ชั้น) พร้อมตัวแปรข้ามชั้น (`{{loop.item}}`, `{{parentLoop.item}}`, `{{loop_id.item}}`) และต่อสายงานหลายชั้นหลังขา `Done` ได้อิสระ
  - แสดงกรอบเส้นประ **Loop Boundary** แยกสีอัตโนมัติตามลำดับและความลึก (**Amber → Fuchsia → Cyan → Violet**) พร้อมป้าย **`▶ Loop Start`** / **`↩ Loop End`** และแถบ `Start → End` บนหัวกรอบ
  - ปุ่ม **Auto Layout** (`Shift+L`) จัดเรียงโหนดอัตโนมัติแบบ Waterfall + Nested-Loop-Aware ไม่ให้โหนดทับกันและวางสาย `Done` ไว้นอกกรอบ Loop อย่างเป็นระเบียบ พร้อมปุ่ม `Fit` และ `Loop Box (N)`
- **Real-Time Visual Execution Feedback:** ดูข้อมูลไหลสดผ่าน SSE (`loop:node_step`), แถบ **Live Execution HUD** (`Row X/Y › Sub A/B`), โหนดเรืองแสง `RUNNING` พร้อมกันหลายกิ่งตอนรัน Parallel, เส้น Edge สีฟ้าเคลื่อนไหวตามข้อมูลจริง และแท็บ **`Live Node Trace`** ใน Execution Monitor
- **Code Node (JavaScript & Python 3):** เขียนสคริปต์แปลงข้อมูล กรองแถว ลบซ้ำ หรือเทียบกับโหนดต้นน้ำได้ทั้งโหมด All Items และ Per Item (CodeMirror 6 Syntax Highlighting + Autocomplete, รันแยก Process + Timeout + ป้องกันการเข้าถึง Secret Env)
- **Custom Nodes & Human-in-the-Loop AI Review:** สร้าง Custom Node (JS/Python + Dynamic Form Parameters) เพื่อนำไปวางซ้ำในแถบ Add Node ได้ พร้อมระบบ Review & Approve (ห้ามรันโหนด/Workflow ที่ยังไม่ผ่านการอนุมัติบน `PROD`)
- **Built-in MCP Server (`/mcp` — 12 Tools):** รองรับ Model Context Protocol (Streamable HTTP JSON-RPC 2.0 + Bearer Token) ให้ AI Agent (Antigravity, Cursor, Claude Code) ช่วยดึง GET Schema บน DEV/UAT, สร้าง Custom Node Draft, เทสต์ใน Sandbox, ร่าง Workflow Draft และสั่งรันทดสอบ/แก้ Payload บน DEV/UAT โดยไม่เปิดเผย API Key และบล็อก PROD
- **Portable Workflow JSON Import / Export:** ส่งออก Workflow เป็น `.workflow.json` พร้อมแนบ Custom Nodes ที่ใช้, Strip ข้อมูลรายชื่อ Excel (PII) อัตโนมัติ, ไม่ส่งออก API Key และจับคู่ Connection ปลายทางอัตโนมัติตอน Import
- **GET Schema Discovery + Drag & Drop Field Mapper:** ยิง `GET` ดึงโครงสร้าง Field จริงจากระบบปลายทาง (รองรับ Nested JSON + Data Path Picker + ตัด Read-only Field อัตโนมัติ) แล้วลากจับคู่กับคอลัมน์ Excel พร้อมแปลงค่า (Default, Trim, Type Cast, Split/Concat, Value Lookup Table) และบันทึก **Mapping Preset** ไว้ใช้ซ้ำได้
- **Connection & Multi-Header Auth Manager:** จัดการ Base URL และ Header API Key หลายคู่ แยกตาม `DEV` / `UAT` / `PROD` (เข้ารหัส AES-256-GCM และสลับ Env ทั้ง Workflow ได้จุดเดียวพร้อมแถบแดงเตือนบน `PROD`)
- **Interactive Safe Runner & Permanent Audit Log:** รันทดสอบทีละโหนด (`Run here`), ปุ่ม **Test Row 1** ก่อนยิงทั้งหมด, คุม Concurrency/Delay/Auto-stop Circuit Breaker, กล่องยืนยันก่อนยิง `PROD`, **Inline Fix + Retry เฉพาะแถวที่ Failed**, บันทึก Audit Log ถาวร (Mask API Key อัตโนมัติ) และดาวน์โหลดรายงาน `.xlsx` / `.csv`
- **Bundled Stateful Dummy Enterprise Server (`:4100`):** เซิร์ฟเวอร์จำลองพร้อม **Live Telemetry Dashboard** (In-Flight Concurrent, Method Counters, P50/P95/Max Latency), รองรับครบ `GET` / `POST` / `PUT` (Optimistic Locking `expectedVersion`) / `PATCH` / `DELETE` (Hard & Soft) / Idempotent ERP Ledger Settlement (`/api/v1/transactions/settle`), ปรับ Speed Profile ได้ 4 ระดับ (`Instant`, `Realistic ERP 200–980ms`, `Slow DB`, `Extreme Chaos + 429/503`) และดาวน์โหลด `/sample.xlsx` ได้ทันที

---

## วิธีรันด้วย Docker (แนะนำ — ย้ายเครื่องง่าย)

```bash
docker compose up -d --build
```

- เปิดใช้งานแอปได้ที่: **http://localhost:4000**
- Mock Low-code API สำหรับทดสอบ: **http://localhost:4100** (API Key: `demo-secret-key-2026`)
- ข้อมูล SQLite, Encryption Key และไฟล์ Export ถูกเก็บถาวรใน Docker Volume `api_ops_data`

### ย้ายไปรันเครื่องอื่น
1. Copy โฟลเดอร์โปรเจกต์ไปเครื่องปลายทาง (หรือ `docker save api-ops-flow:latest -o api-ops-flow.tar`)
2. ตั้งค่า `APP_SECRET_KEY` ให้ตรงกันใน `.env` หากย้ายไฟล์ฐานข้อมูล `/app/data/api-ops.db` ไปด้วย
3. รัน `docker compose up -d --build`

---

## วิธีรันแบบ Local Development

ต้องใช้ Node.js v24+:

```bash
npm install
npm run dev:all
```

- Frontend (Vite): `http://localhost:5173`
- Backend API: `http://localhost:4000`
- Mock Low-code API: `http://localhost:4100`

### คำสั่งทดสอบและ Build
```bash
npm run typecheck
npm run test
npm run build
```

---

## เอกสารเพิ่มเติม
- **[docs/wiki/index.md](./docs/wiki/index.md)** — **LLM Wiki** คลังความรู้แบบเชื่อมโยงสำหรับคนและ AI Agent (ครอบคลุม Expressions/Chaining, Execution & Loops, Security, 10 Node Catalog, DB Schema, API/MCP Reference และ ADR) + [llms.txt](./llms.txt)
- **[AGENTS.md](./AGENTS.md)** — คู่มือและกฎความปลอดภัยสำหรับ AI Coding Agents (Antigravity, Cursor, Claude Code, Codex)
- **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)** — สรุปสถาปัตยกรรมระบบ, รายละเอียด 10 โหนด, DB Schema, Execution Engine และ MCP Server Reference

