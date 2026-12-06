# Code Node Standard SDK & Built-in Handbook — Design

- **Date:** 2026-12-06
- **Status:** Implemented — merged via PR #13 (closes issue #12). Python SDK and other §12 items remain out of scope.
- **Scope:** Standard SDK (`sdk.*`) for **JavaScript** Code nodes, a built-in read-only Handbook (SDK reference + Code node guides) shown in the Wiki page and exposed over MCP, and editor autocomplete. Python SDK, the API-call SDK, user libraries, and sandbox fs/network hardening are out of scope (see §12).

## 1. Problem

Code node authors (humans in `CodeEditorModal` and AI agents over MCP, roughly equally) keep rewriting the same helpers: trimming/normalizing values, number/boolean casting, parsing dates that arrive as Buddhist-era strings, Excel serials or mixed formats, Bangkok-timezone output, and array/object reshaping (group, chunk, diff, nested get/set, filtering).

Equivalent logic already exists in three places that disagree with each other:

| Behaviour | `expression.ts` pipe `\| number` | `fieldMapperEngine.ts` cast `number` | `conditionEvaluator.ts` numeric operand |
|---|---|---|---|
| `""` | `0` | `undefined` | `null` (not numeric) |
| `"abc"` | `"abc"` (unchanged) | `"abc"` (unchanged) | `null` |
| `"1,000"` | `1000` | `1000` | `1000` |

A Code-node SDK that re-implements these a fourth time would drift further. Agents also have no way to discover what helpers exist.

## 2. Goals & Success Criteria

1. JS Code nodes can call `sdk.<ns>.<fn>(...)` with no import, in every execution path (workflow run, per-item, loop body, `run_to_node`, Code editor preview, custom nodes, draft self-test).
2. Adding one SDK function means editing **one file** in `packages/shared/src/codeSdk/`. Runtime, editor autocomplete, Wiki reference page, MCP reference and tests all update from that single definition.
3. Every documented example is executed as a test, so the reference can never disagree with behaviour.
4. Expression pipes, Field Mapper casts, the If/Switch evaluator and the SDK share the same primitive implementations; existing behaviour of pipes/casts/conditions is unchanged (all existing tests still pass).
5. Humans can browse the SDK and Code node guides in a read-only **Built-in** section of the Wiki page; agents find them through MCP and are told to look before writing Code nodes.
6. Existing user code keeps working, including code that declares its own `sdk` variable.

Non-goals: Python SDK (Python Code nodes get a clear "JS-only" error, §6.2), API/DB call SDK, user-authored libraries, editing Handbook pages in the UI, sandbox permission hardening.

## 3. Decisions (from brainstorming)

| Decision | Choice |
|---|---|
| Where the SDK lives | Pure TS in `packages/shared/src/codeSdk/` (Approach A) |
| How it reaches the sandbox | Child process `import()`s the built `dist/codeSdk/index.js` via a file URL the backend resolves once; no new build step |
| Global name | `sdk` (exposed on `globalThis`, **not** as a wrapper parameter — see §6.1) |
| Authoring unit | `defineSdkFn({ ns, name, signature, description, examples, fn })`; the manifest is derived |
| Docs storage | SDK reference generated from definitions; narrative guides as Markdown in `apps/backend/handbook/`; neither stored in SQLite |
| UI | Read-only **Built-in** group pinned at the top of the existing Wiki page sidebar |
| MCP | `list_handbook_pages` + `get_handbook_page` (SDK pages are Handbook pages) |
| Language order | JS now; Python later against the same examples as test vectors |
| Date defaults | Timezone default `UTC` (same as `\| date` pipe); two-digit years return `null` unless `twoDigitYear: 'BE' \| 'CE'` is passed |

## 4. SDK Module (`packages/shared/src/codeSdk/`)

### 4.1 Files

```text
codeSdk/
  define.ts        defineSdkFn(), SdkFnDef / SdkExample / SdkManifestEntry types
  core/            primitives shared with expression / mapper / conditions (§5)
    numbers.ts     parseNumberText()
    booleans.ts    parseBooleanValue(), TRUTHY_BOOL_STRINGS
    paths.ts       parsePathSegments(), getByPath(), setByPath(), FORBIDDEN_KEYS
    dates.ts       formatDatePattern(), timezone offset helpers
    compare.ts     compareConditionValues(), parseNumericOperand()
    keys.ts        normalizeJoinKey()
  str.ts  num.ts  to.ts  date.ts  arr.ts  obj.ts     one file per namespace
  index.ts         createSdk(), SDK_MANIFEST, SDK_NAMESPACES
  index.test.ts    runs every example + manifest/runtime consistency checks
```

**Isolation rule:** files under `codeSdk/` may only import other files under `codeSdk/`, plus `import type` from elsewhere (erased at build). This keeps the sandbox import free of zod and the rest of `@api-ops/shared`. A test enforces it by scanning the built `dist/codeSdk/**/*.js` for import specifiers that leave the folder.

### 4.2 `defineSdkFn`

```ts
export interface SdkExample {
  call: unknown[];          // arguments, JSON-serializable
  returns?: unknown;        // expected result, compared with deep equality
  returnsMatch?: string;    // regex source for non-deterministic results (e.g. date.now); exactly one of returns / returnsMatch
  note?: string;            // shown in docs, e.g. "Buddhist-era year"
}

export interface SdkFnDef<F extends (...args: any[]) => unknown> {
  ns: SdkNamespace;         // 'str' | 'num' | 'to' | 'date' | 'arr' | 'obj'
  name: string;
  signature: string;        // human/agent-readable, e.g. "parse(value, opts?) → string | null"
  description: string;      // one or two sentences
  examples: SdkExample[];   // at least one; functions that take data input must also cover null/empty
  languages?: Array<'javascript' | 'python'>; // default ['javascript']
  fn: F;
}
```

`defineSdkFn` returns the def unchanged (typed). Each namespace file exports an array of defs; `index.ts` collects them.

Examples must be JSON-serializable on both sides so they double as Python parity vectors. Functions that take a callback (e.g. `arr.groupBy(list, fn)`) document the callback form in `description` and use the string-key form in `examples`.

### 4.3 `createSdk()` and `SDK_MANIFEST`

- `createSdk()` builds `{ str: {...}, num: {...}, ... }` from the defs, deep-frozen, plus `sdk.version` (an `SDK_VERSION` string constant in `codeSdk/index.ts`, starting at `'1.0.0'`; it cannot read `package.json` because of the isolation rule).
- `SDK_MANIFEST: SdkManifestEntry[]` = defs without `fn` (`ns`, `name`, `signature`, `description`, `examples`, `languages`). Used by the editor, Handbook and MCP.
- Duplicate `ns.name` throws at module load (caught by tests).

### 4.4 Initial function catalog

Conventions for all functions: never throw on bad data; return `null` for "could not parse" (JSON-friendly; `undefined` is never returned). Inputs `null`/`undefined` are always accepted. Path arguments use the same syntax as expressions (`a.b[0].c`).

**`sdk.str`**

| Function | Behaviour |
|---|---|
| `clean(v)` | `String(v)`, remove zero-width chars and NBSP, collapse internal whitespace, trim. `null`/`undefined` → `''`. |
| `isBlank(v)` | `true` for `null`, `undefined`, `''`, whitespace-only. |
| `normalizePhoneTH(v)` | Thai phone to 10-digit (`'0812345678'`) or 9-digit landline (`'021234567'`); accepts `+66`, `66`, spaces, dashes, dots, parentheses. Not valid → `null`. |
| `normalizeEmail(v)` | Trim + lowercase; `null` if not `local@domain.tld` shaped. |
| `splitName(v)` | `{ title, first, last }`; strips known prefixes (`นาย`, `นาง`, `นางสาว`, `น.ส.`, `ด.ช.`, `ด.ญ.`, `Mr.`, `Mrs.`, `Ms.`, `Miss`, `Dr.`) into `title`; `last` is everything after the first token. Blank → `{ title: '', first: '', last: '' }`. |

**`sdk.num`**

| Function | Behaviour |
|---|---|
| `parse(v)` | Converts Thai digits `๐–๙`; strips commas, all whitespace incl. NBSP/thin space, `฿`/`THB`; parenthesised `(1,200)` → `-1200`. Empty or invalid → `null`. |
| `round(v, digits = 0)` | Half away from zero, correct for `1.005 → 1.01` (uses exponent shifting, not `toFixed`). Non-numeric → `null`. |
| `isNumeric(v)` | `parse(v) !== null`. |

**`sdk.to`** — same semantics as Field Mapper casts, but with `null` for empty/invalid instead of `undefined`/passthrough:

| Function | Behaviour |
|---|---|
| `string(v)` | `null`/`undefined` → `''`; objects → `JSON.stringify`. |
| `number(v)` | `num.parse(v)` without currency handling — matches mapper cast numbers. |
| `bool(v)` | `parseBooleanValue` (shared truthy set: `true/yes/y/1/on/...`). |
| `array(v)` | Array passthrough; JSON array string parsed; else comma split, trimmed, empties dropped; blank → `[]`. |
| `json(v)` | Object passthrough; JSON string parsed; invalid → `null`. |

**`sdk.date`** — all outputs are ISO strings. Default timezone constant `SDK_DEFAULT_TZ = 'UTC'` — the same default as the `{{x | date}}` pipe, so `sdk.date.format(x, p)` and `{{x | date:p}}` agree for every input the pipe can parse when `tz` is omitted or the input carries an offset (the SDK additionally parses BE, Excel serials and `d/M/yyyy`). Bangkok output is explicit: pass `'Asia/Bangkok'` (or `'+07:00'`). Wall-clock inputs without an offset are interpreted in the given `tz`.

| Function | Behaviour |
|---|---|
| `parse(v, opts?)` | → `'YYYY-MM-DD'` or `null`; inputs that are instants (`Date`, ISO with `Z`/offset) are converted to the calendar date in `opts.tz` (default `UTC`). Thai digits `๐–๙` are accepted. Accepts `Date`; ISO strings; Excel serials (a `number` in `1..2958465`, or a **5-digit** numeric string `10000..99999` with optional fraction; fraction ignored; 1900 leap-year bug honoured: serial `60` (Excel's non-existent 1900-02-29) → `null` — 4-digit strings like `"2568"` are never serials and return `null`); `d/M/yyyy`, `d-M-yyyy`, `d.M.yyyy`; `yyyy-M-d`, `yyyy/M/d`; `d MMM yyyy` / `d MMMM yyyy` with English or Thai month names/abbreviations (`ม.ค.`, `มกราคม`, ...). Four-digit year ≥ 2400 is treated as Buddhist era (−543). Two-digit years require `opts.twoDigitYear`: `'BE'` (`68` → 2568 → 2025) or `'CE'` (pivot 1950–2049, so `68` → 1968, `25` → 2025); **without the option a two-digit year returns `null`** (no silent guessing). Numeric day/month order follows `opts.dayFirst` (default `true`). Impossible dates (`31/02/2025`) → `null`. |
| `parseDateTime(v, opts?)` | Same inputs plus a time part (`HH:mm[:ss]`, Excel fraction); → ISO with offset in `opts.tz` (default `UTC`, rendered `+00:00`), e.g. with `{ tz: 'Asia/Bangkok' }`: `'2025-12-01T09:30:00+07:00'`. Inputs with an explicit offset/`Z` keep their instant and are re-expressed in `opts.tz`. |
| `format(v, pattern = 'YYYY-MM-DD', tz = SDK_DEFAULT_TZ)` | Parses `v` with `parseDateTime`, formats with the shared `formatDatePattern`. Tokens: `YYYY MM DD HH mm ss` (existing) plus **new `BBBB`** (Buddhist-era year). Unparseable → `null`. |
| `fromExcel(serial, tz?)` | Excel serial → `parseDateTime` result (keeps the time fraction). |
| `now(tz?)` | Current time as ISO with offset. |
| `add(v, amount, unit)` | `unit` ∈ `days hours minutes months years`; month/year arithmetic clamps to month end (`31 Jan + 1 month` → `28/29 Feb`). Returns same shape as input (date-only stays date-only); datetime results are rendered in `SDK_DEFAULT_TZ` (UTC). |
| `diff(a, b, unit)` | `b − a` in whole `unit`s (truncated toward zero); `null` if either side unparseable. |
| `isValid(v)` | `parseDateTime(v) !== null`. |

Two-digit years deliberately have no default: Thai sheets often mean BE (`1/12/68` = 2568) but CE files exist, and guessing wrong shifts dates by decades without any error. The reference page and the recipes page show the `twoDigitYear` option prominently.

**`sdk.arr`** — `key` arguments accept a path string or a function `(item, index) => value`.

| Function | Behaviour |
|---|---|
| `groupBy(list, key)` | → `{ [groupKey]: item[] }`; group keys via `normalizeJoinKey` (text, leading zeros kept). |
| `keyBy(list, key)` | → `{ [k]: item }`, last wins. |
| `chunk(list, size)` | `size < 1` → `[list]`. |
| `uniqBy(list, key)` | First occurrence wins. |
| `sortBy(list, key, dir = 'asc')` | Stable; numbers numeric, strings `localeCompare('th')`, `null`s last. Returns a new array. |
| `sum(list, key?)` | Sums `num.parse` of each value; non-numeric skipped; empty → `0`. |
| `compact(list)` | Drops `null`, `undefined`, `''`. |
| `diffBy(prev, next, key)` | → `{ added, removed, same }`; `same` holds `{ prev, next }` pairs. Keys via `normalizeJoinKey`. |
| `where(list, rules, combinator = 'AND')` | `rules`: `[{ field, operator, value }]`, `operator` uses the **If node operator set** (`eq neq gt gte lt lte contains not_contains is_empty is_not_empty in_range`) evaluated by the shared `compareConditionValues`. |

**`sdk.obj`**

| Function | Behaviour |
|---|---|
| `get(o, path, fallback = null)` | Shared `getByPath`; missing → `fallback`. |
| `set(o, path, value)` | Returns a **new** object (structured clone of `o`, then shared `setByPath`); input untouched. Forbidden keys (`__proto__` etc.) ignored as today. |
| `pick(o, keys)` / `omit(o, keys)` | Shallow. |
| `rename(o, map)` | `{ oldKey: newKey }`, shallow, returns new object. |
| `compact(o)` | Drops keys whose value is `null`, `undefined` or `''` (shallow). |

Total: 36 functions. Anything else waits for a real request (YAGNI).

## 5. Shared Primitives Refactor

Move the primitives listed in §4.1 `core/` into `codeSdk/core/` and **re-export them from their current modules** (`expression.ts`, `fieldMapperEngine.ts`, `conditionEvaluator.ts`) so no import site or public export changes.

**Characterization first:** before moving anything, add tests pinning today's output of the pipe, mapper cast and condition operand for `null`, `undefined`, `true`/`false`, `NaN`, `Infinity`, `""`, `" "`, `"1,000"`, `"abc"`. They differ today (the pipe stringifies with `String(v ?? '')`, so `null` → `0`; the mapper uses `String(v)`, so `null` → `"null"` → returned unchanged) and must stay identical.

Thai-digit and inner-whitespace handling live only in `sdk.num.parse` / `sdk.date`, never in the shared primitive, so pipes/mapper/conditions do not change. The shared primitive is `parseNumberText(text: string)` → `{ kind: 'empty' | 'invalid' | 'ok', value?: number }`. Each caller keeps its **own pre-stringification** (unchanged) and its own mapping on top:

- expression `| number`: `empty → 0`, `invalid → original value`
- mapper cast `number`: `empty → undefined`, `invalid → original value`
- condition numeric operand: `empty | invalid → null`
- `sdk.to.number`: `empty | invalid → null`

`formatDatePattern` gains the `BBBB` token; this also makes `{{x | date:'DD/MM/BBBB'}}` work (documented as a bonus, no other pipe behaviour changes; the `date` pipe keeps its UTC default).

Existing tests in `shared.test.ts`, `issue6Regressions.test.ts`, mapper and condition tests are the regression guard; no expected values in them may change.

## 6. Sandbox Integration (`apps/backend/src/services/codeRunner.ts`)

### 6.1 JavaScript

- `packages/shared/package.json` `exports` gains `"./code-sdk": { "types": "./dist/codeSdk/index.d.ts", "import": "./dist/codeSdk/index.js", "default": "./dist/codeSdk/index.js" }` (`default` lets `createRequire().resolve` work too).
- `codeRunner.ts` resolves once at module load: `import.meta.resolve('@api-ops/shared/code-sdk')`, falling back to `createRequire(import.meta.url).resolve(...)` converted with `pathToFileURL`; only if both fail → `null` and a warn log. Verified under plain Node for the package root; the first implementation task re-verifies it under the backend's vitest and `tsx` dev runner, because a silent `null` there would look like "SDK unavailable".
- `runUserCode` adds `sdkModuleUrl: CODE_SDK_URL` to the JSON payload. No signature change for the 13 call sites.
- In `JS_RUNNER_SCRIPT`, before compiling user code:
  ```js
  let sdk;
  try { sdk = (await import(payload.sdkModuleUrl)).createSdk(); }
  catch (e) { sdk = unavailableSdk(String(e && e.message || e)); }
  globalThis.sdk = sdk;
  ```
  `unavailableSdk(reason)` is a Proxy that throws `Code SDK unavailable: <reason>` on any property access, so code that never touches `sdk` still runs.
- `sdk` is a **global, not a wrapper parameter**. The wrapper stays `(async function(inputs, console) {...})`: a parameter named `sdk` would make existing user code containing `const sdk = ...` fail with "Identifier 'sdk' has already been declared" (the same reason `rows`/`items` are globals today). A user-declared `sdk` simply shadows the global.
- Load cost is measured in the implementation (benchmark test: 20 sequential `runUserCode` calls with and without SDK). Acceptance: median overhead ≤ 15 ms per spawn. If exceeded, fall back to an esbuild-bundled string (API unchanged); this is recorded as an ADR either way.

### 6.2 Python

`PYTHON_RUNNER_SCRIPT` puts a stub into `ns` (globals, so user assignments shadow it):

```python
class _SdkUnavailable:
    def __getattr__(self, name):
        raise RuntimeError("sdk is JavaScript-only in this version. See Handbook: sdk/overview")
ns["sdk"] = _SdkUnavailable()
```

### 6.3 Unchanged

`inputs`, legacy globals (`items`, `rows`, `nodes`, `context`, `params`, `item`, `index`, `originalRow`), env stripping, timeout/abort/output limits. `require` remains available (sandbox hardening is out of scope).

## 7. Built-in Handbook

### 7.1 Content on disk (`apps/backend/handbook/`)

```text
handbook/
  _index.json              ordered groups and page ids
  code-node/
    getting-started.md     inputs, return values, per-item vs all-items, sandbox limits, sdk intro
    sdk-recipes.md         mixed-format/BE/Excel dates, Thai phone cleanup, diffing two sheets, filtering with arr.where
```

Plain Markdown (no frontmatter): the first `# Heading` is the title; `_index.json` provides each page's `id`, `group`, `order`, `tags` and file path. Directive `<!-- sdk:date.parse -->` is replaced at load time with that function's signature, description and examples rendered as Markdown. Unknown directive → load fails in tests (and logs a warning at runtime, leaving the directive text).

### 7.2 Generated SDK pages

`handbookService` synthesizes, from `SDK_MANIFEST`:
- `sdk/overview` — what `sdk` is, JS-only note, the UTC default timezone and the explicit `twoDigitYear` rule, namespace list.
- `sdk/<ns>` for each namespace — one section per function: signature, description, language badges, examples rendered as `sdk.date.parse('01/12/2568') // → '2025-12-01'`.

### 7.3 Service & routes

- `apps/backend/src/services/handbookService.ts`: loads `_index.json` + Markdown once on first use, merges generated pages, caches in memory. Path resolved relative to the module (`new URL('../../handbook/', import.meta.url)`) so dev (`tsx src/`) and prod (`dist/`) both work.
- `apps/backend/src/routes/handbook.ts` (registered in `server.ts`, same auth as `/api/wiki`):
  - `GET /api/handbook` → `HandbookPageSummary[]` (`id`, `group`, `title`, `tags`, `order`)
  - `GET /api/handbook/:id` → `HandbookPage` (`summary` + `markdown`); unknown id → 404.
- Types `HandbookPageSummary`, `HandbookPage` (Zod) in `packages/shared/src/types.ts`.
- `Dockerfile` runtime stage: `COPY --from=builder /app/apps/backend/handbook ./apps/backend/handbook`.
- Handbook is excluded from wiki md-sync, wiki export/import, and the DB.

## 8. Frontend

### 8.1 Wiki page (`apps/frontend/src/pages/WikiPage.tsx`)

- Sidebar gets a **Built-in** group above user shelves, collapsed state remembered in `localStorage`. Entries show a lock badge.
- Selecting an entry renders its Markdown with the existing `MarkdownViewer`; edit/verify/delete/revision controls are hidden.
- The existing search box also filters Handbook titles/tags client-side (list is small).
- `WikiPage`'s existing `initialTarget` prop gains `handbookId?: string`, so other screens can open a Handbook page in the Wiki tab (same pattern as `WikiPeekModal` → "Open in Wiki").

### 8.2 Code editor (`CodeEditorModal.tsx`, `SyntaxEditor.tsx`)

- For JavaScript, add completions from `SDK_MANIFEST` (imported directly from `@api-ops/shared`): typing `sdk.` lists namespaces; `sdk.date.` lists functions with `signature` as detail and `description` as info. Python editors get none.
- Hover tooltip on `sdk.<ns>.<fn>` showing signature + first example.
- An **SDK** button in the modal header opens a `HandbookPeekModal` (new, modelled on `WikiPeekModal`) on top of the editor showing `sdk/overview`, with namespace tabs and an "Open in Wiki" button that switches to the Wiki tab via `initialTarget.handbookId`.
- One built-in example snippet in the existing snippet list: "Clean dates with sdk.date.parse".

### 8.3 API client

`api/client.ts`: `listHandbookPages()`, `getHandbookPage(id)`.

## 9. MCP (`apps/backend/src/routes/mcp.ts`)

- New tools:
  - `list_handbook_pages({ group? })` → summaries.
  - `get_handbook_page({ id })` → `{ id, title, markdown }`. Ids are listed in the description for the common case (`sdk/overview`, `sdk/str`, `sdk/num`, `sdk/to`, `sdk/date`, `sdk/arr`, `sdk/obj`, `code-node/getting-started`, `code-node/sdk-recipes`).
- Neither tool touches env, secrets or execution, so no PROD guard is involved.
- The Code-node paragraph of `create_or_update_workflow_draft`, the descriptions of `create_custom_node_draft` / `update_custom_node_draft`, and the server `instructions` gain one sentence: "JavaScript Code nodes have a built-in `sdk` global (dates incl. Buddhist era/Excel serials, numbers, strings, arrays, objects); call `get_handbook_page('sdk/overview')` before writing Code nodes and prefer `sdk.*` over hand-written helpers. Python Code nodes do not have `sdk` yet."

## 10. Error Handling

| Situation | Behaviour |
|---|---|
| SDK module fails to import in the child | `sdk` is the throwing Proxy; message includes the import error; runs not using `sdk` are unaffected |
| `CODE_SDK_URL` cannot be resolved at backend start | Logged once at warn; payload sends `null`; same Proxy behaviour |
| SDK function receives bad data | Returns `null` / documented fallback; never throws |
| User code passes a non-function/non-string `key` to `arr.*` | Throws `TypeError` with the function name (programming error, not data error) |
| Python code touches `sdk` | `RuntimeError` pointing to `sdk/overview` |
| Handbook Markdown missing or `_index.json` invalid | Route returns generated SDK pages only and logs an error; tests fail on it |

## 11. Testing

- `packages/shared/src/codeSdk/index.test.ts`
  - Executes every `examples[]` entry against `createSdk()` (deep equal).
  - Every def has ≥ 1 example; no duplicate `ns.name`; manifest keys == runtime keys.
  - Isolation check over built `dist/codeSdk` import specifiers (skipped with a clear message if `dist` is absent).
- Focused unit tests beyond examples for `date.parse` edge cases: Excel serial 60 (fake 1900-02-29), 4-digit strings never treated as serials, two-digit year without option → `null`, BE/CE boundaries, `31/02`, Thai month names, `dayFirst: false`, two-digit years both modes; `num.round(1.005, 2)`; `obj.set` immutability; `arr.sortBy` stability.
- Regression: all existing shared tests unchanged and green; add tests pinning the three `parseNumberText` caller semantics from §5 and the new `BBBB` pipe token.
- Backend `codeRunner` tests (`apps/backend/src/codeSdk.test.ts`, new):
  - JS code using `sdk.date.parse` returns the expected value in `all_items` and `per_item` modes.
  - User code with `const sdk = 1; return sdk;` returns `1`.
  - Python code touching `sdk` fails with the JS-only message.
  - Bogus `sdkModuleUrl` → code without `sdk` still succeeds; code with `sdk` fails with "Code SDK unavailable".
  - Load-overhead benchmark (§6.1), reported, asserted against the 15 ms budget.
- Backend handbook tests: list contains generated + Markdown pages; directives expanded; unknown id → 404; MCP `get_handbook_page('sdk/date')` contains `parse(`.
- Verification checklist from `AGENTS.md`: `npm run build && npm run typecheck && npm run test`, Docker rebuild + smoke test of `/api/handbook`, `/mcp` (`tools/list` includes the two tools), and a Code node run using `sdk` in the UI.

## 12. Out of Scope / Follow-ups

- Python SDK: port namespace by namespace; the JS examples are the parity vectors (`languages` flips to include `python` per function as it lands).
- API-call SDK (`sdk.api.call(connection, ...)`) over a parent-process RPC channel.
- User libraries (`lib('name@version')`) — will appear in the Wiki Built-in area under a "Libraries" group.
- Sandbox hardening (cwd, fs/network/process permissions) — known open issue: Code nodes can currently read `data/.secret.key` and the SQLite file.

## 13. Documentation

- `docs/wiki/concepts/code-sdk.md` (new): concept, authoring rule ("one `defineSdkFn` per function; never hand-edit generated pages"), loading mechanism, isolation rule, JS-only status.
- `docs/wiki/index.md` link; `docs/wiki/architecture/api-and-mcp-reference.md` (new routes + MCP tools); `docs/wiki/architecture/node-catalog.md` (Code node `sdk` global); `docs/wiki/decisions/adr-log.md` (ADR: SDK loaded via dynamic import of shared dist + measured overhead); `docs/wiki/log.md` entry.
- `AGENTS.md`: one line under Engineering Conventions: "Code SDK functions are added only via `defineSdkFn` in `packages/shared/src/codeSdk/`; examples are tests." Update MCP tool count in the overview.

## 14. Files Touched (summary)

| Area | Files |
|---|---|
| Shared (new) | `packages/shared/src/codeSdk/**` |
| Shared (edit) | `expression.ts`, `fieldMapperEngine.ts`, `conditionEvaluator.ts` (re-export from `codeSdk/core`), `types.ts` (Handbook types), `index.ts` (exports), `package.json` (`./code-sdk` export) |
| Backend (new) | `handbook/**`, `src/services/handbookService.ts`, `src/routes/handbook.ts`, `src/codeSdk.test.ts`, handbook tests |
| Backend (edit) | `src/services/codeRunner.ts`, `src/routes/mcp.ts`, `src/server.ts` |
| Frontend (edit) | `pages/WikiPage.tsx`, `components/CodeEditorModal.tsx`, `components/SyntaxEditor.tsx`, `api/client.ts` |
| Infra / docs | `Dockerfile`, `AGENTS.md`, `docs/wiki/**` |
