---
id: "wpage_Hsc5qHO_KR"
shelf: "Kissflow API"
title: "Kissflow API v2 — Authentication, Base URL & Field Rules"
section: "Overview"
pageType: "guide"
source: "official_docs"
httpMethod: ""
path: ""
tags:
  - "kissflow"
  - "auth"
  - "access-key"
  - "guide"
verificationStatus: "ai_draft"
lastVerifiedAt: ""
createdBy: "mcp-agent"
updatedBy: "mcp-agent"
updatedAt: "2026-11-29T16:06:03.882Z"
---

# Kissflow API v2 — Authentication, Base URL & Field Rules

> Guide · Source: `official_docs` · Status: `ai_draft`

## Notes & Gotchas

# Kissflow REST API v2 — คู่มือหลักสำหรับทีมและ AI Agent

## 1. Base URL & Authentication
- **Base URL:** `https://{subdomain}.kissflow.com`
- **Headers ที่ต้องส่งทุก Request** (แนะนำให้สร้าง HTTP Connection ชื่อ `Kissflow` แยก `DEV`/`UAT`/`PROD` แล้วเก็บค่าลับแบบเข้ารหัส):
  - `X-Access-Key-Id`: รหัส Access Key จาก Service Account (`Account Administration → Service Accounts`)
  - `X-Access-Key-Secret`: Secret Key คู่กัน
  - `Accept`: `application/json`

## 2. โครงสร้าง Path หลักของแต่ละโมดูล
| Module | Base Path Pattern |
| :--- | :--- |
| **Process** | `/process/2/{account_id}/{process_id}/...` |
| **Process Report** | `/process-report/2/{account_id}/{process_id}/{report_id}` |
| **Dataset** | `/dataset/2/{account_id}/{dataset_id}/...` |
| **Board / Case** | `/case/2/{account_id}/{case_id}/...` |
| **Users** | `/user/2/{account_id}/` |

## 3. ข้อควรระวังสำคัญ (Kissflow Quirks)
- **Field ID เป็น Case-Sensitive:** ชื่อฟิลด์ใน JSON payload ต้องตรงกับ Field ID จริง (เช่น `Request_Number`, `Total_Amount` — ช่องว่างถูกแปลงเป็น `_`)
- **User / Lookup Field:** หลายฟิลด์ที่เป็น User Picker ต้องส่งเป็น Object เช่น `{ "_id": "Us..." }` หรือ ID ผู้ใช้ที่ได้จาก `GET /user/2/{account_id}/`
- **Attachment (ไฟล์แนบ):** แยกยิงแบบ `multipart/form-data` เข้า endpoint `/attachment` หลังจากได้ `instance_id` และ `activity_instance_id` แล้ว (ใน API Ops Flow ใช้โหนด `Local Folder File Matcher` คู่กับ `HTTP Request → multipart → Local Path` ได้ทันที)
- **Endpoint ที่ไม่มีใน Docs ทางการ:** เปิด Chrome DevTools Network Tab → คลิกขวา `Copy as cURL` หรือ `Copy as fetch` → กดปุ่ม **cURL** ด้านซ้ายเพื่อเพิ่มเข้าชั้นหนังสือนี้พร้อมตัด secret อัตโนมัติ

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-Access-Key-Id` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key ID (ตั้งค่าใน Connection) |
| `X-Access-Key-Secret` | yes | `<REDACTED_SECRET>` | Kissflow Service Account Access Key Secret (ตั้งค่าใน Connection) |
| `Content-Type` | yes | `application/json` | application/json (หรือ multipart/form-data สำหรับอัปโหลดไฟล์) |
| `Accept` | no | `application/json` | Response format |
