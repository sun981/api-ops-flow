---
id: "wpage_1joH_W3T-W"
shelf: "Kissflow API"
title: "Get Process Item Details"
section: "Process"
pageType: "endpoint"
source: "official_docs"
httpMethod: "GET"
path: "/process/2/{account_id}/{process_id}/{instance_id}"
tags:
  - "kissflow"
  - "process"
  - "get"
  - "schema-discovery"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.094Z"
---

# Get Process Item Details

> **`GET`** `/process/2/{account_id}/{process_id}/{instance_id}` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

ดึงรายละเอียดทั้งหมดของ Process Item ตาม `instance_id`

> 💡 Tip: ใช้ Endpoint นี้กับ **Field Mapper → GET Schema Discovery** เพื่อดึงชื่อ `Field_ID` จริงของฟอร์ม Kissflow โดยไม่ต้องพิมพ์เองทีละฟิลด์ และใช้ดึง `_activity_instance_id` ล่าสุดก่อนยิง Approve/Reject/Attachment

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Accept` | no | `application/json` | Response format |

## Response Sample JSON

```json
{
  "_id": "Pk9xA1b2C3d4",
  "_status": "InProgress",
  "_activity_instance_id": "Act_002",
  "_current_step": "Manager_Approval",
  "Title": "Purchase Request - Laptop",
  "Amount": 45000
}
```
