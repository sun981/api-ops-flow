---
id: "wpage_I8T07Og4Bn"
shelf: "Kissflow API"
title: "Submit Process Draft / Advance Step"
section: "Process"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/submit"
tags:
  - "kissflow"
  - "process"
  - "submit"
  - "workflow-action"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.188Z"
---

# Submit Process Draft / Advance Step

> **`POST`** `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/submit` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

กด Submit รายการ Process จากสถานะ Draft หรือส่งต่อจาก Step ปัจจุบันไปยัง Step ถัดไป

### ลำดับการยิงที่พบบ่อย
1. `POST /process/2/{account_id}/{process_id}` → ได้ `_id` และ `_activity_instance_id`
2. (ถ้ามีไฟล์แนบ) ยิง `POST .../attachment` ให้ครบทุกไฟล์ก่อน
3. ยิง `POST .../{instance_id}/{activity_instance_id}/submit` เพื่อปิด Draft และส่งเข้า Workflow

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
  "Note": "Submitted via API Ops Flow"
}
```

## Response Sample JSON

```json
{
  "_id": "Pk9xA1b2C3d4",
  "_status": "InProgress",
  "_current_step": "Approval_Step_1"
}
```
