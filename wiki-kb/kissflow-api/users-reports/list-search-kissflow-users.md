---
id: "wpage_KUA32QjPZM"
shelf: "Kissflow API"
title: "List / Search Kissflow Users"
section: "Users & Reports"
pageType: "endpoint"
source: "official_docs"
httpMethod: "GET"
path: "/user/2/{account_id}/"
tags:
  - "kissflow"
  - "users"
  - "lookup"
  - "get"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:05.068Z"
---

# List / Search Kissflow Users

> **`GET`** `/user/2/{account_id}/` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

ค้นหารายชื่อผู้ใช้ใน Kissflow เพื่อดึง `_id` (`Us_...`) ไปใส่ในฟิลด์ User Picker ของ Process / Board / Dataset

- ใช้ `?q={{input.email}}` เพื่อค้นหา `_id` จากอีเมลพนักงานก่อนส่งเข้า `POST /process/2/...`

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Accept` | no | `application/json` | Response format |

## Query Parameters

| Key | Type | Required | Sample | Description |
| :--- | :--- | :---: | :--- | :--- |
| `page_number` | number | no | `1` | Page index (default 1) |
| `page_size` | number | no | `50` | Users per page |
| `q` | string | no | `somchai@company.co.th` | Search by name or email |

## Response Sample JSON

```json
{
  "Data": [
    {
      "_id": "Us_12345678",
      "Name": "Somchai Jaidee",
      "Email": "somchai@company.co.th",
      "Status": "Active"
    }
  ]
}
```
