---
id: "wpage_M7YmSVkQUe"
shelf: "Kissflow API"
title: "Upload Child Table / Grid Row Attachment (Process)"
section: "Attachments"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{table_id}/{row_id}/{field_id}/attachment"
tags:
  - "kissflow"
  - "attachment"
  - "child-table"
  - "multipart"
  - "upload"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.579Z"
---

# Upload Child Table / Grid Row Attachment (Process)

> **`POST`** `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{table_id}/{row_id}/{field_id}/attachment` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

อัปโหลดไฟล์แนบเข้าฟิลด์ Attachment ที่อยู่ภายใน **Child Table (Grid Row)** ของ Process Item

### พารามิเตอร์ที่ต้องมี
- `{table_id}`: Field ID ของ Child Table (เช่น `Table_Attachments`)
- `{row_id}`: `_id` ของแถวใน Child Table (ได้จากการสร้างรายการหรือ `GET` item มาดู `_id` ของแต่ละแถวใน table)
- `{field_id}`: Field ID ของคอลัมน์ Attachment ภายในตารางลูกนั้น

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Access Key Secret (ตั้งค่าใน Connection) |
| `Content-Type` | yes | `multipart/form-data` | ส่งแบบ multipart/form-data (ตั้ง bodyMode="multipart" ใน HTTP Node — ระบบสร้าง boundary ให้เอง) |

## Response Sample JSON

```json
{
  "id": "Att_Row_123",
  "name": "supporting_doc.pdf",
  "size": 102400
}
```
