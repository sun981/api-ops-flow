---
id: "wiki_page_demo_auth_guide"
shelf: "Mock Enterprise API (:4100)"
title: "Authentication, Headers & Optimistic Lock Guide"
section: "Overview"
pageType: "guide"
source: "official_docs"
httpMethod: ""
path: ""
tags:
  - "auth"
  - "headers"
  - "optimistic-lock"
  - "guide"
verificationStatus: "verified"
lastVerifiedAt: "2026-11-29T16:06:03.875Z"
createdBy: "system"
updatedBy: "system"
updatedAt: "2026-11-29T16:06:03.875Z"
---

# Authentication, Headers & Optimistic Lock Guide

> Guide · Source: `official_docs` · Status: `verified`

## Notes & Gotchas

# Mock Enterprise API — Quick Guide

## 1. Required Headers
- `X-API-Key`: จัดการผ่าน **Connections → Demo Low-code Platform** (เข้ารหัส AES-256-GCM)
- `X-Platform-Tenant`: ระบุรหัสสาขา/Tenant เช่น `thai-hq`

## 2. Common Quirks & Gotchas
- **Optimistic Locking:** การเรียก `PUT /api/v1/users/:id` ต้องแนบ `_version` ล่าสุดจากการ `GET` มิฉะนั้นจะเจอ `409 Conflict`
- **Idempotent Retry:** หากส่งอีเมลซ้ำเข้า `POST /api/v1/users` จะคืน `409` — แนะนำให้เช็กด้วย `GET` ก่อน หรือใช้ Node `If Condition` ดัก

## 3. Recommended Agent Workflow
1. อ่านหน้า Endpoint ในชั้นหนังสือนี้ก่อนสร้าง Workflow เสมอ
2. ผูก `config.wikiPageId` บนโหนด `http_request` เพื่อเชื่อมเอกสารกับกราฟ
3. รันทดสอบบน `DEV` ด้วย `run_workflow_dev` ก่อนส่งให้คนตรวจ

## Headers

| Key | Required | Sample | Description |
| :--- | :---: | :--- | :--- |
| `X-API-Key` | yes | `<REDACTED_SECRET>` | Secret API key configured inside Connection headers (never hardcode in Wiki) |
| `X-Platform-Tenant` | yes | `thai-hq` | Tenant identifier, e.g. thai-hq |
