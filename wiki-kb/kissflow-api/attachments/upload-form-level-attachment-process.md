---
id: "wpage_7wcA3BEUqf"
shelf: "Kissflow API"
title: "Upload Form-Level Attachment (Process)"
section: "Attachments"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{field_id}/attachment"
tags:
  - "kissflow"
  - "attachment"
  - "multipart"
  - "upload"
  - "process"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.483Z"
---

# Upload Form-Level Attachment (Process)

> **`POST`** `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{field_id}/attachment` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

อัปโหลดไฟล์แนบเข้าฟิลด์ Attachment บนฟอร์มหลักของ Process Item แบบ **`multipart/form-data`**

### วิธีตั้งค่าใน API Ops Flow (`http_request`)
1. เลือก `Body Mode` เป็น **`Form / File (multipart/form-data)`**
2. เพิ่มฟิลด์ `file` (Type = `File`)
3. สำหรับงาน Migrate ไฟล์จำนวนมากบนเครื่อง/NAS → เลือก Source = **`Local Path`** แล้วเชื่อม `{{input.matchedFullPath}}` จาก Custom Node **`Local Folder File Matcher`**
- `{field_id}` คือ Field ID ของช่อง Attachment (Case-sensitive) และสำหรับลบ/ดาวน์โหลดไฟล์เฉพาะชิ้นใช้ path ต่อท้ายด้วย `/{attachment_id}`

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Access Key Secret (ตั้งค่าใน Connection) |
| `Content-Type` | yes | `multipart/form-data` | ส่งแบบ multipart/form-data (ตั้ง bodyMode="multipart" ใน HTTP Node — ระบบสร้าง boundary ให้เอง) |

## Response Sample JSON

```json
{
  "id": "Att_987654",
  "name": "contract_01.pdf",
  "size": 245120,
  "content_type": "application/pdf"
}
```
