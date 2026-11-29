---
id: "wiki_page_demo_update_user_quirk"
shelf: "Mock Enterprise API (:4100)"
title: "Update User (Optimistic Lock — Network Capture)"
section: "Users"
pageType: "endpoint"
source: "network_capture"
httpMethod: "PUT"
path: "/api/v1/users/{{input.id}}"
tags:
  - "users"
  - "put"
  - "network-capture"
  - "optimistic-lock"
verificationStatus: "verified"
lastVerifiedAt: "2026-11-29T16:06:03.875Z"
createdBy: "system"
updatedBy: "system"
updatedAt: "2026-11-29T16:06:03.875Z"
---

# Update User (Optimistic Lock — Network Capture)

> **`PUT`** `/api/v1/users/{{input.id}}` · Source: `network_capture` · Status: `verified`

## Notes & Gotchas

### แกะมาจาก Browser DevTools Network Tab
เอกสารทางการไม่ได้บอกไว้ แต่หน้า Admin Portal ส่งฟิลด์ `_version` ไปด้วยทุกครั้ง:

1. ต้องยิง `GET /api/v1/users` หรือ `GET /api/v1/users/:id` ก่อนเพื่อเอาค่า `_version` ล่าสุด
2. หากไม่ส่ง `_version` หรือเลข version เก่ากว่าในระบบ จะโดนดีด `409 Conflict` ทันที
3. หากต้องการแก้แค่บางฟิลด์โดยไม่เขียนทับทั้งก้อน ให้ใช้ `PATCH /api/v1/users/:id` แทน

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `Content-Type` | yes | `application/json` | JSON payload |
| `X-API-Key` | yes | `<REDACTED_SECRET>` | Injected by Connection |

## Request Sample JSON

```json
{
  "email": "somchai@company.co.th",
  "profile": {
    "firstName": "Somchai",
    "lastName": "Jaidee",
    "department": "DEPT_FIN"
  },
  "role": "MANAGER",
  "status": "ACTIVE",
  "_version": 1
}
```

## Response Sample JSON

```json
{
  "id": "usr_1001",
  "_version": 2,
  "updatedAt": "2026-11-29T10:05:00.000Z"
}
```
