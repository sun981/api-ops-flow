---
id: "wpage_7--f_v8lRm"
shelf: "Kissflow API"
title: "Reject Process Item"
section: "Process"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/reject"
tags:
  - "kissflow"
  - "process"
  - "reject"
  - "workflow-action"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.386Z"
---

# Reject Process Item

> **`POST`** `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/reject` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

ปฏิเสธ (Reject) รายการ Process ที่ค้างอยู่ พร้อมแนบเหตุผลในฟิลด์ `Comment`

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
  "Comment": "Rejected due to missing supporting document"
}
```

## Response Sample JSON

```json
{
  "_id": "Pk9xA1b2C3d4",
  "_status": "Rejected"
}
```
