---
id: "wpage_P-V_x9fYCA"
shelf: "Kissflow API"
title: "Fetch Process Report Data"
section: "Users & Reports"
pageType: "endpoint"
source: "official_docs"
httpMethod: "GET"
path: "/process-report/2/{account_id}/{process_id}/{report_id}"
tags:
  - "kissflow"
  - "report"
  - "process-report"
  - "get"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:05.165Z"
---

# Fetch Process Report Data

> **`GET`** `/process-report/2/{account_id}/{process_id}/{report_id}` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

ดึงรายการ Process Items ผ่าน Report ที่ตั้งค่า Filter/Columns ไว้แล้วใน Kissflow

- หากต้องการดึงจำนวนรายการทั้งหมดเพื่อคำนวณจำนวนหน้า (Pagination) ให้ยิง: `GET /process-report/2/{account_id}/{process_id}/{report_id}/count`

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Accept` | no | `application/json` | Response format |

## Query Parameters

| Key | Type | Required | Sample | Description |
| :--- | :--- | :---: | :--- | :--- |
| `page_number` | number | no | `1` | Page index starting from 1 |
| `page_size` | number | no | `100` | Rows per page |

## Response Sample JSON

```json
{
  "Data": [
    {
      "_id": "Pk9xA1b2C3d4",
      "Request_Number": "REQ-2026-001",
      "Status": "Completed"
    }
  ]
}
```
