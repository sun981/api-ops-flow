# API Ops Flow — Visual Production API Runner

เครื่องมือยิง API สำหรับใช้งานจริง (Production-ready Visual Node Workflow) ที่ออกแบบมาเฉพาะสำหรับงาน Low-code Operations โดยเฉพาะเคส **นำรายชื่อจากไฟล์ Excel มายิงเข้า API ทีละรายการเมื่อชื่อคอลัมน์ไม่ตรงกัน**

## ฟีเจอร์หลัก
- **Visual Node Workflow (Full Control Graph):** ลากต่อโหนดอิสระ 9 โหนดหลัก (`Excel/CSV Input`, `Manual Form Input`, `Field Mapper`, `Code (JS / Python)`, `Loop`, `If Condition`, `Merge/Collect`, `HTTP Request`, `Export Excel/CSV`)
- **Code Node (JavaScript & Python 3):** เขียนสคริปต์แปลงข้อมูล กรองแถว ลบซ้ำ หรือเทียบกับโหนดต้นน้ำได้ทั้งโหมด All Items และ Per Item (CodeMirror 6 Syntax Highlighting + Autocomplete, รันแยก Process + Timeout + ป้องกันการเข้าถึง Secret Env)
- **Custom Nodes & Human-in-the-Loop AI Review:** สร้าง Custom Node (JS/Python + Dynamic Form Parameters) เพื่อนำไปวางซ้ำในแถบ Add Node ได้ พร้อมระบบ Review & Approve (ห้ามรันโหนด/Workflow ที่ยังไม่ผ่านการอนุมัติบน `PROD`)
- **Built-in MCP Server (`/mcp`):** รองรับ Model Context Protocol (Streamable HTTP JSON-RPC 2.0 + Bearer Token) ให้ AI Agent (Antigravity, Cursor, Claude Code) ช่วยดึง GET Schema บน DEV, สร้าง Custom Node Draft, เทสต์ใน Sandbox, และร่าง Workflow Draft ส่งเข้า Review Queue โดยไม่เปิดเผย API Key และบล็อก PROD
- **Portable Workflow JSON Import / Export:** ส่งออก Workflow เป็น `.workflow.json` พร้อมแนบ Custom Nodes ที่ใช้, Strip ข้อมูลรายชื่อ Excel (PII) อัตโนมัติ, ไม่ส่งออก API Key และจับคู่ Connection ปลายทางอัตโนมัติตอน Import
- **GET Schema Discovery + Drag & Drop Field Mapper:** ยิง `GET` ดึงโครงสร้าง Field จริงจากระบบปลายทาง (รองรับ Nested JSON + Data Path Picker + ตัด Read-only Field อัตโนมัติ) แล้วลากจับคู่กับคอลัมน์ Excel พร้อมแปลงค่า (Default, Trim, Type Cast, Split/Concat, Value Lookup Table) และบันทึก **Mapping Preset** ไว้ใช้ซ้ำได้
- **Connection & Multi-Header Auth Manager:** จัดการ Base URL และ Header API Key หลายคู่ แยกตาม `DEV` / `UAT` / `PROD` (เข้ารหัส AES-256-GCM และสลับ Env ทั้ง Workflow ได้จุดเดียวพร้อมแถบแดงเตือนบน `PROD`)
- **Interactive Safe Runner:** รันทดสอบทีละโหนด (`Run here`), ปุ่ม **Test Row 1** ก่อนยิงทั้งหมด, แสดงผลแบบ Real-time (SSE), คุม Concurrency/Delay/Stop, กล่องยืนยันก่อนยิง `PROD`, และ **Inline Fix + Retry เฉพาะแถวที่ Failed**
- **Permanent Full Audit Log & Excel Export:** บันทึกประวัติ Request/Response ทุกแถวถาวร (Mask API Key อัตโนมัติ) พร้อมดาวน์โหลดรายงาน `.xlsx` / `.csv`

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
- **[AGENTS.md](./AGENTS.md)** — คู่มือและกฎความปลอดภัยสำหรับ AI Coding Agents (Antigravity, Cursor, Claude Code, Codex)
- **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)** — สถาปัตยกรรมระบบ, รายละเอียด 10 โหนด, DB Schema, Execution Engine และ MCP Server Reference

