---
id: "wiki_page_demo_list_users"
shelf: "Mock Enterprise API (:4100)"
title: "List Users (Pagination & Search)"
section: "Users"
pageType: "endpoint"
source: "official_docs"
httpMethod: "GET"
path: "/api/v1/users"
tags:
  - "users"
  - "get"
  - "schema-discovery"
verificationStatus: "verified"
lastVerifiedAt: "2026-11-29T16:06:03.875Z"
createdBy: "system"
updatedBy: "system"
updatedAt: "2026-11-29T16:06:03.875Z"
---

# List Users (Pagination & Search)

> **`GET`** `/api/v1/users` · Source: `official_docs` · Status: `verified`

## Notes & Gotchas

ใช้ดึงรายชื่อผู้ใช้งานทั้งหมด หรือใช้กับ **Field Mapper → GET Schema Discovery** (`dataPath: "data.items[0]"`)

> 💡 Tip: ส่ง `?limit=1` เพื่อให้ Response เบาและดึงโครงสร้างฟิลด์ได้เร็วขึ้น

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-API-Key` | yes | `<REDACTED_SECRET>` | Injected by Connection |
| `X-Platform-Tenant` | yes | `thai-hq` | Tenant code |

## Query Parameters

| Key | Type | Required | Sample | Description |
| :--- | :--- | :---: | :--- | :--- |
| `limit` | number | no | `10` | Max rows per page (default 20) |
| `search` | string | no | `somchai` | Filter by email or name |

## Response Sample JSON

```json
{
  "data": {
    "items": [
      {
        "id": "usr_1001",
        "email": "somchai@company.co.th",
        "profile": {
          "firstName": "Somchai",
          "lastName": "Jaidee",
          "department": "DEPT_IT"
        },
        "role": "MEMBER",
        "status": "ACTIVE",
        "_version": 1
      }
    ],
    "total": 1
  }
}
```
