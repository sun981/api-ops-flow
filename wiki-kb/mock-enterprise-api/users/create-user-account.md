---
id: "wiki_page_demo_create_user"
shelf: "Mock Enterprise API (:4100)"
title: "Create User Account"
section: "Users"
pageType: "endpoint"
source: "official_docs"
httpMethod: "POST"
path: "/api/v1/users"
tags:
  - "users"
  - "post"
  - "bulk-create"
verificationStatus: "verified"
lastVerifiedAt: "2026-11-29T16:06:03.875Z"
createdBy: "system"
updatedBy: "system"
updatedAt: "2026-11-29T16:06:03.875Z"
---

# Create User Account

> **`POST`** `/api/v1/users` · Source: `official_docs` · Status: `verified`

## Notes & Gotchas

สร้างผู้ใช้งานใหม่ทีละรายการภายใน Loop

### ข้อควรระวัง
- ฟิลด์ `email` ต้องเป็นตัวพิมพ์เล็กและไม่ซ้ำ (หากซ้ำจะคืน `409 Conflict`)
- ค่า `role` ที่รองรับ: `ADMIN`, `MANAGER`, `MEMBER`, `VIEWER`

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `Content-Type` | yes | `application/json` | Must be application/json |
| `X-API-Key` | yes | `<REDACTED_SECRET>` | Injected by Connection |

## Request Sample JSON

```json
{
  "email": "new.hire@company.co.th",
  "profile": {
    "firstName": "Nattapong",
    "lastName": "Srisuk",
    "department": "DEPT_IT",
    "phone": "081-234-5678"
  },
  "role": "MEMBER",
  "status": "ACTIVE"
}
```

## Response Sample JSON

```json
{
  "id": "usr_2042",
  "email": "new.hire@company.co.th",
  "status": "ACTIVE",
  "_version": 1,
  "createdAt": "2026-11-29T10:00:00.000Z"
}
```
