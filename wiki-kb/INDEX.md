# API Wiki — Knowledge Bookshelf Index

> Auto-generated secret-safe Markdown mirror from **API Ops Flow** (`data/api-ops.db`). Safe to open in VS Code / Obsidian or commit to Git.

## Kissflow API (14)
Kissflow REST API v2 (Process, Attachments, Dataset, Board/Case, Users & Reports) พร้อมที่เก็บ Undocumented Network Capture endpoints
- Shelf Overview: [`kissflow-api/_shelf.md`](./kissflow-api/_shelf.md)

| Section | Method | Title | Path | Source | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Attachments | `POST` | [Upload Child Table / Grid Row Attachment (Process)](./kissflow-api/attachments/upload-child-table-grid-row-attachment-process.md) | `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{table_id}/{row_id}/{field_id}/attachment` | `official_docs` | `ai_draft` |
| Attachments | `POST` | [Upload Form-Level Attachment (Process)](./kissflow-api/attachments/upload-form-level-attachment-process.md) | `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/{field_id}/attachment` | `official_docs` | `ai_draft` |
| Board / Case | `POST` | [Create Board / Case Item](./kissflow-api/board-case/create-board-case-item.md) | `/case/2/{account_id}/{case_id}/item` | `official_docs` | `ai_draft` |
| Dataset | `POST` | [Batch Create / Update Dataset Records](./kissflow-api/dataset/batch-create-update-dataset-records.md) | `/dataset/2/{account_id}/{dataset_id}/batch` | `official_docs` | `ai_draft` |
| Dataset | `POST` | [Create / Upsert Dataset Record](./kissflow-api/dataset/create-upsert-dataset-record.md) | `/dataset/2/{account_id}/{dataset_id}` | `official_docs` | `ai_draft` |
| Dataset | `GET` | [List Dataset Records (Pagination & View)](./kissflow-api/dataset/list-dataset-records-pagination-view.md) | `/dataset/2/{account_id}/{dataset_id}/list` | `official_docs` | `ai_draft` |
| Overview | `GUIDE` | [Kissflow API v2 — Authentication, Base URL & Field Rules](./kissflow-api/overview/kissflow-api-v2-authentication-base-url-field-rules.md) | `-` | `official_docs` | `ai_draft` |
| Process | `POST` | [Approve Process Item](./kissflow-api/process/approve-process-item.md) | `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/approve` | `official_docs` | `ai_draft` |
| Process | `POST` | [Create / Initiate Process Item](./kissflow-api/process/create-initiate-process-item.md) | `/process/2/{account_id}/{process_id}` | `official_docs` | `ai_draft` |
| Process | `GET` | [Get Process Item Details](./kissflow-api/process/get-process-item-details.md) | `/process/2/{account_id}/{process_id}/{instance_id}` | `official_docs` | `ai_draft` |
| Process | `POST` | [Reject Process Item](./kissflow-api/process/reject-process-item.md) | `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/reject` | `official_docs` | `ai_draft` |
| Process | `POST` | [Submit Process Draft / Advance Step](./kissflow-api/process/submit-process-draft-advance-step.md) | `/process/2/{account_id}/{process_id}/{instance_id}/{activity_instance_id}/submit` | `official_docs` | `ai_draft` |
| Users & Reports | `GET` | [Fetch Process Report Data](./kissflow-api/users-reports/fetch-process-report-data.md) | `/process-report/2/{account_id}/{process_id}/{report_id}` | `official_docs` | `ai_draft` |
| Users & Reports | `GET` | [List / Search Kissflow Users](./kissflow-api/users-reports/list-search-kissflow-users.md) | `/user/2/{account_id}/` | `official_docs` | `ai_draft` |

## Mock Enterprise API (:4100) (4)
ชั้นหนังสือตัวอย่างสำหรับ Mock Low-code / Enterprise API (:4100) รวมทั้งเอกสารทางการและข้อควรระวังที่ได้จากการแกะ Network Tab
- Shelf Overview: [`mock-enterprise-api/_shelf.md`](./mock-enterprise-api/_shelf.md)

| Section | Method | Title | Path | Source | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Overview | `GUIDE` | [Authentication, Headers & Optimistic Lock Guide](./mock-enterprise-api/overview/authentication-headers-optimistic-lock-guide.md) | `-` | `official_docs` | `verified` |
| Users | `POST` | [Create User Account](./mock-enterprise-api/users/create-user-account.md) | `/api/v1/users` | `official_docs` | `verified` |
| Users | `GET` | [List Users (Pagination & Search)](./mock-enterprise-api/users/list-users-pagination-search.md) | `/api/v1/users` | `official_docs` | `verified` |
| Users | `PUT` | [Update User (Optimistic Lock — Network Capture)](./mock-enterprise-api/users/update-user-optimistic-lock-network-capture.md) | `/api/v1/users/{{input.id}}` | `network_capture` | `verified` |
