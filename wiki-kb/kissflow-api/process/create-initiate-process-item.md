---
id: "wpage_ZkAVy6U5pS"
shelf: "Kissflow API"
title: "Create / Initiate Process Item"
section: "Process"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}"
tags:
  - "kissflow"
  - "process"
  - "create"
  - "post"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:03.997Z"
---

# Create / Initiate Process Item

> **`POST`** `/process/2/{account_id}/{process_id}` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

สร้างรายการใหม่ (Instance / Draft) ใน Kissflow Process

### จุดสำคัญเวลาต่อสายใน Workflow
- เก็บค่า `_id` (`instance_id`) และ `_activity_instance_id` จาก Response ของโหนดนี้ เพื่อส่งต่อไปยิง **Upload Attachment** หรือ **Submit / Approve** ในโหนดถัดไป
- หากมีตารางลูก (Child Table / Grid) สามารถส่งเป็น array of objects ภายใต้ `Table_Field_ID` ได้เลย (จับคู่จากหลาย CSV ด้วย `Field Mapper` Multi-CSV)

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Content-Type` | yes | `application/json` | application/json (หรือ multipart/form-data สำหรับอัปโหลดไฟล์) |
| `Accept` | no | `application/json` | Response format |

## Request Sample JSON

```json
{
  "Title": "Purchase Request - Laptop",
  "Department": "IT",
  "Amount": 45000,
  "Requester": {
    "_id": "Us_12345678"
  }
}
```

## Response Sample JSON

```json
{
  "_id": "Pk9xA1b2C3d4",
  "_activity_instance_id": "Act_001",
  "_current_step": "Start",
  "Title": "Purchase Request - Laptop"
}
```
