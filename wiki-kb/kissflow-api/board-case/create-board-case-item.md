---
id: "wpage_-bcdPtj6lo"
shelf: "Kissflow API"
title: "Create Board / Case Item"
section: "Board / Case"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/case/2/{account_id}/{case_id}/item"
tags:
  - "kissflow"
  - "board"
  - "case"
  - "create"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.973Z"
---

# Create Board / Case Item

> **`POST`** `/case/2/{account_id}/{case_id}/item` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

สร้างการ์ด/รายการใหม่บน Kissflow Board (Case Management)

- สำหรับดูผู้ติดตามการ์ด (Watchers): `GET /case/2/{account_id}/{case_id}/{item_id}/watchers`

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
  "Title": "IT Support Ticket #104",
  "Priority": "High",
  "Description": "VPN connection issue"
}
```

## Response Sample JSON

```json
{
  "_id": "Pk_Case_104",
  "Title": "IT Support Ticket #104",
  "_status": "Open"
}
```
