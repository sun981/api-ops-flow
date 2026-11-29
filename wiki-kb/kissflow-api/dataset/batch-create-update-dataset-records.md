---
id: "wpage_8ptU4sMiUV"
shelf: "Kissflow API"
title: "Batch Create / Update Dataset Records"
section: "Dataset"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/dataset/2/{account_id}/{dataset_id}/batch"
tags:
  - "kissflow"
  - "dataset"
  - "batch"
  - "bulk"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:04.878Z"
---

# Batch Create / Update Dataset Records

> **`POST`** `/dataset/2/{account_id}/{dataset_id}/batch` · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

เพิ่มหรืออัปเดตข้อมูล Dataset ทีละหลายแถวใน Request เดียว (เร็วกว่ายิงทีละแถวใน Loop มาก)

- แนะนำให้แบ่งขนาด Batch ด้วยโหนด `Code` (เช่น ชุดละ 50–100 แถว) ก่อนยิงเพื่อกัน Timeout หรือ Rate Limit

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Content-Type` | yes | `application/json` | application/json (หรือ multipart/form-data สำหรับอัปโหลดไฟล์) |
| `Accept` | no | `application/json` | Response format |

## Request Sample JSON

```json
[
  {
    "Key": "SKU-001",
    "Item_Name": "Chair A",
    "Price": 4500
  },
  {
    "Key": "SKU-002",
    "Item_Name": "Desk B",
    "Price": 8900
  }
]
```

## Response Sample JSON

```json
{
  "Status": "Success",
  "ProcessedCount": 2
}
```
