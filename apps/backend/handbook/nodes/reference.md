# Workflow Nodes: Config & Output Reference

Compact schema reference for authoring workflow graphs via `create_or_update_workflow_draft` or surgical edits via `patch_workflow_draft`. Every node has shape `{ id, type, position?: { x, y }, data: { label, note?, config } }`, and every edge has `{ id?, source, target, sourceHandle?, targetHandle? }` (`position` and `edge.id` are optional — omitted coordinates are auto-laid out cleanly and omitted edge IDs are auto-generated).

> **Expressions:** `{{input}}` (upstream flow), `{{loop.item}}` (immutable current loop item), `{{nodeId.field}}` (specific upstream node), and pipe filters like `{{input.email | trim | lower}}`.
> **Code SDK:** Read `sdk/cheatsheet` for all 36 `sdk.*` signatures in one page (`sdk/<ns>` for examples).

---

## 1. Input Nodes

### `excel_input`
- **Config:** `{ fileName?: string, sheetName?: string, columns: string[], rows: Record<string, unknown>[], hasHeader?: true }`
- **Output:** `{ columns, rows, items, rowCount, fileName, sheetName }` — read `{{excel_1.rows}}` or connect directly to `loop` / `field_mapper` / `sql_query`.
- **Update rule:** When updating an existing workflow via MCP, omitting `rows` (or keeping `_rowsOmitted: true`) preserves existing rows unless `clearRows: true` is passed.

### `manual_form`
- **Config:** `{ mode: "form" | "json", fields?: [{ name, label?, type: "string"|"number"|"boolean", value }], rawJson?: string }`
- **Output:** Single object matching the fields or parsed `rawJson`.

---

## 2. Action Nodes (HTTP & Database)

### `http_request`
- **Config:**
  - `connectionId`: HTTP Connection ID from `list_connections`
  - `wikiPageId?`: API Wiki page ID from `search_wiki_pages` / `get_wiki_page` (link when available)
  - `method`: `"GET" | "POST" | "PUT" | "PATCH" | "DELETE"`
  - `path`: e.g. `"/api/v1/users/{{loop.item.id}}"` (supports expressions)
  - `queryParams?`: `[{ key, value, enabled?: true }]`
  - `headers?`: `[{ key, value, enabled?: true }]` (Connection auth headers are injected automatically — never hardcode secrets)
  - `bodyMode`: `"mapped"` (evaluates `bodyExpression`, default `"{{input}}"`) | `"json"` (parses `rawBody` template JSON) | `"multipart"` (`multipartFields[]`) | `"none"` (use for `GET`/`DELETE`)
  - `bodyExpression?`: e.g. `"{{loop.item.payload}}"` (used when `bodyMode: "mapped"`)
  - `rawBody?`: JSON string with `{{...}}` templates (used when `bodyMode: "json"`)
  - `timeoutMs?` (default `15000`), `retries?` (`0..5`), `retryDelayMs?` (`1000`)
- **Output:** `{ ok: boolean, status: number, body: unknown, headers: Record<string,string>, durationMs: number, url: string, method: string, error?: string }`

### `db_operation`
- **Config:**
  - `connectionId`: Database Connection ID (`kind: "database"`) from `list_connections`
  - `operation`: `"select" | "insert" | "update" | "delete" | "raw_sql"`
  - `table`: Table name (from `inspect_db_schema`)
  - `selectColumns?`: default `"*"` (for `select`)
  - `columns?`: `[{ column, value, valueType?: "auto"|"string"|"number"|"boolean"|"null"|"json" }]` (for `insert`/`update`)
  - `where?`: `[{ column, operator: "="|"!="|">"|">="|"<"|"<="|"LIKE"|"IN"|"IS NULL"|"IS NOT NULL", value, valueType? }]` (required for `update`/`delete` unless `allowBulkWithoutWhere: true`)
  - `orderBy?`, `limit?` (default `100`), `returning?` (default `true`)
  - `rawSql?`, `rawParams?`: `[{ name, value, valueType? }]` (for `raw_sql`; parameterized `:name` / `$1` / `?`)
- **Output:** `{ ok: boolean, operation, dialect, table, rows: Record<string,unknown>[], rowCount: number, affectedRows: number, durationMs: number, error?: string }`

---

## 3. Control Flow Nodes

### `loop`
- **Config:** `{ sourceExpression?: string, concurrency?: 1..20 (default 1), delayMs?: number (default 150), stopOnConsecutiveErrors?: number (default 5), continueOnError?: true }`
- **Wiring:**
  - Feed an array (from `excel_input`, `code` returning array, `field_mapper`, `sql_query`, or set `sourceExpression` like `"{{http_1.body.data.items}}"`).
  - Loop-body edges MUST use `sourceHandle: "item"`.
  - Post-loop edges MUST use `sourceHandle: "done"`.
- **Inside body:** Read immutable item via `{{loop.item}}` and 0-based index via `{{loop.index}}`.
- **Output (after `"done"`):** `{ items: [{ itemIndex, status, originalRow, mappedPayload, httpStatus?, responseBody?, errorMessage?, extra }], totalItems, successCount, failedCount, stoppedCount }` — access via `{{loop_id.items}}`.

### `if_condition`
- **Config:** `{ combinator: "AND" | "OR", conditions: [{ left: "{{...}}", operator: "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"contains"|"not_contains"|"is_empty"|"is_not_empty"|"in_range", right: "..." }] }`
- **Wiring:** Outgoing edges MUST use `sourceHandle: "true"` or `sourceHandle: "false"`. Passes upstream `{{input}}` through unchanged.

### `switch`
- **Config:** `{ valueExpression: "{{...}}", cases: [{ id: "case_1", label: "...", operator: "eq"|..., value: "..." }] }`
- **Wiring:** Outgoing edges use `sourceHandle: "<case.id>"` or `sourceHandle: "default"`.

### `merge`
- **Config:** `{ mode: "collect" | "combine", includeOriginalRow?: boolean (default true), extraFields?: [{ key: string, expression: "{{...}}" }] }`
- **Usage inside `loop`:** Place at the end of a loop branch (`mode: "collect"`, `includeOriginalRow: false`, `extraFields: [...]`) to capture per-iteration outputs into `{{loop_id.items}}[].extra`. Iterations skipped by `if_condition` emit `extra: {}` — filter non-empty `.extra` downstream.

### `wait`
- **Config:** `{ delayMs: 0..60000, note?: string }`

---

## 4. Transform & Export Nodes

### `code`
- **Config:** `{ language: "javascript" | "python", inputs: [{ name, value: "{{...}}" }], timeoutMs?: 10000, code: string }`
- **Contract:** Declare every upstream value in `config.inputs[]`, read via `inputs.<name>` (JS) or `inputs.get("<name>")` (Python), and return a plain JSON object or array directly. JS has global `sdk.*` (`get_handbook_page('sdk/overview')`). `console.log(...)` lines are stored and surfaced in `get_execution_detail(nodeId=...)`.

### `set_fields`
- **Config:** `{ keepExisting?: true, fields: [{ key, value: "{{...}}", valueType?: "auto"|"string"|"number"|"boolean"|"json" }] }`

### `field_mapper`
- **Config:** `{ inputPorts?: [{ id, label, color? }], primaryPortId?, primaryKeyColumn?, targetFields: [{ path, type, included?: true, itemType?: "object"|"primitive", itemFields? }], mappings: [{ targetPath, sourceMode: "column"|"static"|"concat"|"split", sourceColumn?, staticValue?, defaultValue?, transforms?: { trim, caseMode, castType, lookupTable } }], arrayMappings?: [{ targetPath, childPortId, parentKeyColumn?, childKeyColumn, emptyBehavior: "empty_array"|"omit", itemMode: "object"|"primitive", itemMappings?, primitiveRule?, filters? }] }`
- **Multi-CSV wiring:** Wire each `excel_input` edge with `targetHandle` matching `inputPorts[].id`. Output: `{ items, count }`.

### `sql_query`
- **Config:** `{ dialect: "sqlite", inputPorts: [{ id, alias, label, joinKeyColumn? }], primaryPortId?, primaryKeyColumn?, sql: string, parseJsonColumns?: true, omitNullFields?: false, timeoutMs?: 5000, maxRows?: 10000 }`
- **Tip:** Aggregate child tables with `json_group_array(json_object(...))` in CTEs BEFORE `LEFT JOIN`ing onto the primary table. Output: `{ rows, items, columns, rowCount }`.

### `export_excel`
- **Config:** `{ format: "xlsx" | "csv" | "csv_zip", fileName: string, dataSource: "auto" | "upstream_items" | "execution_logs", arrayMode?: "multi_sheet" | "delimiter" | "json" | "explode", parentKeyField?, flattenNestedObjects?: true }`

### `custom_node`
- **Config:** `{ customNodeId: string, customNodeName?: string, kind?: "code" | "composite", params: Record<string, unknown> }`
