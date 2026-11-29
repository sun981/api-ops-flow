---
id: "wpage_PuwBIY4aJ2"
shelf: "Kissflow API"
title: "List Dataset Records (Pagination & View)"
section: "Dataset"
pageType: "endpoint"
source: "official_docs"
httpMethod: "GET"
path: "/dataset/2/{account_id}/{dataset_id}/list"
tags:
  - "kissflow"
  - "dataset"
  - "list"
  - "get"
  - "pagination"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.681Z"
---

# List Dataset Records (Pagination & View)

> **`GET`** `/dataset/2/{account_id}/{dataset_id}/list` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

ดึงรายการข้อมูลจาก Kissflow Dataset แบบแบ่งหน้า (`page_number`, `page_size`)

- หากต้องการดึงเฉพาะข้อมูลที่กรองไว้ใน View ให้เปลี่ยน path เป็น: `/dataset/2/{account_id}/{dataset_id}/view/{view_id}/list`
- ใช้กับ **Field Mapper → GET Schema Discovery** โดยตั้ง `dataPath` เป็น `Data[0]`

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
| `page_size` | number | no | `100` | Rows per page (typically up to 100-200) |

## Response Sample JSON

```json
{
  "Data": [
    {
      "_id": "Pk_Ds_001",
      "Key": "SKU-001",
      "Item_Name": "Ergonomic Office Chair",
      "Price": 4500
    }
  ]
}
```
