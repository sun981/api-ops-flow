---
title: Code SDK (`sdk.*`) & Built-in Handbook
type: concept
updated: 2026-12-07
source_files:
  - packages/shared/src/codeSdk/define.ts
  - packages/shared/src/codeSdk/index.ts
  - packages/shared/src/codeSdk/core/
  - packages/shared/src/codeSdk/index.test.ts
  - apps/backend/src/services/codeRunner.ts
  - apps/backend/src/services/handbookService.ts
  - apps/backend/src/routes/handbook.ts
  - apps/backend/handbook/
  - apps/frontend/src/lib/sdkCompletions.ts
  - apps/frontend/src/components/HandbookPeekModal.tsx
  - apps/frontend/src/components/HandbookSidebarGroup.tsx
---

# Code SDK (`sdk.*`) & Built-in Handbook

JavaScript Code nodes (and JS Code Custom Nodes) have a frozen global named `sdk` (`SDK_VERSION = '1.0.0'`). It holds 36 helpers for cleaning operational data, with nothing to import:

| Namespace | Functions |
| :--- | :--- |
| `sdk.str` | `clean`, `isBlank`, `normalizePhoneTH`, `normalizeEmail`, `splitName` |
| `sdk.num` | `parse` (Thai digits, commas, `฿`), `round`, `isNumeric` |
| `sdk.to` | `string`, `number`, `bool`, `array`, `json` |
| `sdk.date` | `parse`, `parseDateTime`, `format`, `fromExcel`, `now`, `add`, `diff`, `isValid` |
| `sdk.arr` | `groupBy`, `keyBy`, `chunk`, `uniqBy`, `sortBy`, `sum`, `compact`, `diffBy`, `where` |
| `sdk.obj` | `get`, `set`, `pick`, `omit`, `rename`, `compact` |

```js
return sdk.date.parse('01/12/2568'); // → '2025-12-01'
```

The full reference is the **Built-in Handbook** (Wiki tab → *Built-in* group, the **SDK** button in the Code workbench, or MCP `get_handbook_page('sdk/overview')`).

---

## 1. One Definition Drives Everything (authoring rule)

- Add or change a function **only** through `defineSdkFn({ ns, name, signature, description, examples, impl })` in `packages/shared/src/codeSdk/<ns>.ts`.
- `examples` are **executed as tests** (`codeSdk/index.test.ts` runs every example against `createSdk()`), so the documentation cannot drift from behavior.
- The same definitions produce `SDK_MANIFEST`, which generates:
  - the Handbook pages `sdk/overview`, `sdk/cheatsheet` (single-page summary of all 36 signatures under 3,500 chars for fast MCP discovery), and `sdk/<ns>`
  - CodeMirror autocomplete and hover docs (`apps/frontend/src/lib/sdkCompletions.ts`)
  - the MCP `get_handbook_page` reference
- **Never hand-edit generated Handbook pages.** Hand-written pages (`apps/backend/handbook/**/*.md`, listed in `_index.json`) can embed a function's reference block with the directive `<!-- sdk:ns.fn -->`.
- Functions never throw on bad data. Anything they can't parse becomes `null` (or `undefined` for missing paths). A non-array passed to `sdk.arr.*` is treated as `[]`. Only programming errors throw, such as an `sdk.arr` key that is neither a path string nor a function (`TypeError`).

## 2. Shared Core (no behavior drift)

`codeSdk/core/` holds the primitives that the expression pipe, Field Mapper cast and If evaluator used to implement separately: `normalizeDigits`, `parseNumberText`, `parseBooleanValue`, `normalizeJoinKey`, path split/get/set with `FORBIDDEN_KEYS`, zoned date parts and comparison. Those modules now import the core and keep their old exports. Their outputs are pinned by `packages/shared/src/codeSdkCharacterization.test.ts`, whose expected values must not change.

**Isolation rule:** files under `codeSdk/` import only from inside `codeSdk/` (`import type` from elsewhere is allowed). A test checks the built `dist/codeSdk/` so the sandbox never pulls in Zod or the rest of shared.

## 3. How the Sandbox Loads It

1. `@api-ops/shared` exports `./code-sdk` → `dist/codeSdk/index.js`.
2. `codeRunner.ts` resolves `CODE_SDK_MODULE_URL` once at startup. It tries `import.meta.resolve` and accepts only a `file:` URL, then falls back to `createRequire().resolve`. If both fail it uses `null` and logs a warning.
3. The JS child receives `sdkModuleUrl` in its stdin payload. It runs `await import(sdkModuleUrl)` and sets `globalThis.sdk = createSdk()` before the user code runs. The stripped environment and timeout guardrails are unchanged.
4. If loading fails, `sdk` is a `Proxy` that throws `Code SDK unavailable: <reason>` on first use. Code that never touches `sdk` still runs.
5. **Python is not supported:** Python nodes get an `_SdkUnavailable` stub that raises `sdk is JavaScript-only in this version`.

All of these paths go through `runUserCode`, so they all get `sdk`: `/api/code/test` preview, workflow runs (top-level, loop body, composite subgraph) and legacy `per_item` nodes. Tests in `apps/backend/src/codeSdk.test.ts` cover the preview, top-level, loop-body and `per_item` paths. The Docker image ships `packages/shared/dist` and `apps/backend/handbook`. A smoke test of the rebuilt image showed `sdk` resolving inside the container.

## 4. Date Defaults

- The timezone defaults to **UTC** (`SDK_DEFAULT_TZ`). Pass `{ tz: 'Asia/Bangkok' }` or `'+07:00'` explicitly.
- `d/M/yyyy` is read day-first by default. Years ≥ 2400 are treated as Buddhist era (−543). Excel serials are accepted as a number or as 5-digit text.
- Two-digit years return `null` unless you pass `twoDigitYear: 'BE' | 'CE'`.
- Impossible dates (`31/02/2568`) return `null`.
- `format` adds a `BBBB` token for Buddhist-era years.

## 5. Handbook

- `handbookService.ts` loads the Markdown pages listed in `apps/backend/handbook/_index.json` and generates the `Code SDK` group from the manifest. The result is cached. `loadHandbook({ strict: true })` is used in tests and fails on any unknown `<!-- sdk:… -->` directive.
- REST: `GET /api/handbook` returns page summaries. `GET /api/handbook/*` returns one page, or `404` for an unknown id.
- MCP: `list_handbook_pages({ group? })` and `get_handbook_page({ id | ids[] })` (supports batching up to 10 pages per call, e.g. `ids: ['nodes/reference', 'sdk/cheatsheet']`). The `initialize` instructions and draft-authoring tools point agents to `get_workspace_context`, `sdk/cheatsheet`, and `sdk/overview`.
- UI: a read-only *Built-in* group sits above the shelves in the Wiki tab (no edit, verify or revision controls). In JS mode the Code workbench has an **SDK** peek modal plus `sdk.*` autocomplete and hover docs. Python mode shows none of these.

### Related Pages
- [Node Catalog](../architecture/node-catalog.md)
- [REST API & MCP Reference](../architecture/api-and-mcp-reference.md)
- [Security & Production Guardrails](./security-and-guardrails.md)
- [ADR-014](../decisions/adr-log.md#adr-014-code-sdk-loaded-by-dynamic-import-of-shared-dist-issue-12)
