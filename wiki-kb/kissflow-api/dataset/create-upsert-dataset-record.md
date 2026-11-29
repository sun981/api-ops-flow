---
id: "wpage_S4RkIOmblt"
shelf: "Kissflow API"
title: "Create / Upsert Dataset Record"
section: "Dataset"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/dataset/2/{account_id}/{dataset_id}"
tags:
  - "kissflow"
  - "dataset"
  - "create"
  - "post"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.782Z"
---

# Create / Upsert Dataset Record

> **`POST`** `/dataset/2/{account_id}/{dataset_id}` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

เพิ่มแถวใหม่เข้า Kissflow Dataset

### ข้อควรระวัง
- ฟิลด์ **`Key`** (ฟิลด์แรกของ Dataset) เป็นค่าบังคับ ต้องไม่ซ้ำ และแก้ไขทีหลังไม่ได้
- หากต้องการอัปเดตแถวเดิม ใช้ `PUT /dataset/2/{account_id}/{dataset_id}` หรือ `POST .../dataset/2/{account_id}/{dataset_id}/batch` สำหรับยิงเป็นชุด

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
  "Key": "SKU-001",
  "Item_Name": "Ergonomic Office Chair",
  "Price": 4500,
  "In_Stock": true
}
```

## Response Sample JSON

```json
{
  "_id": "Pk_Ds_001",
  "Key": "SKU-001",
  "Item_Name": "Ergonomic Office Chair"
}
```
