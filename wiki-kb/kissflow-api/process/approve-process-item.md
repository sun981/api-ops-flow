---
id: "wpage_I6AVatTRNq"
shelf: "Kissflow API"
title: "Approve Process Item"
section: "Process"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/approve"
tags:
  - "kissflow"
  - "process"
  - "approve"
  - "workflow-action"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.289Z"
---

# Approve Process Item

> **`POST`** `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/approve` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

อนุมัติรายการ Process ที่ค้างอยู่ที่ Step ปัจจุบัน (`activity_instance_id`)

- ผู้ถือ Access Key ต้องเป็น Assignee ของ Step นั้น หรือมีสิทธิ์ Process Admin
- ต้องส่ง `activity_instance_id` ที่ตรงกับ Step ปัจจุบัน (ดึงจาก `GET .../{instance_id}` ก่อนถ้าไม่แน่ใจ)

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
  "Comment": "Approved via API Ops Flow"
}
```

## Response Sample JSON

```json
{
  "_id": "Pk9xA1b2C3d4",
  "_status": "Completed"
}
```
