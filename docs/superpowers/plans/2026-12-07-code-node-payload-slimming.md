# Code Node Payload Slimming & Output Cap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Code nodes (and code-based Custom Nodes) usable on 30k-row × 30-column data by sending only the data the code uses, sending each shared object once, and raising the configurable output cap.

**Architecture:** Every Code / code Custom Node execution goes through `runUserCode()` in `apps/backend/src/services/codeRunner.ts`, which `JSON.stringify`s one payload into the child's stdin. All changes stay in that service plus one new codec module. `executor.ts` does not change. The parent (1) drops payload fields the code cannot read, (2) encodes the rest with a reference-sharing JSON codec, and (3) counts child stdout in bytes against a configurable cap. The JS and Python child runners decode the shared format before running user code.

**Tech Stack:** Node.js 24 (TypeScript, ESM), Vitest, Python 3 stdlib (`json`), no new dependencies.

**Spec:** Inline. See "Background (measured)" below, from the 2026-12-07 investigation in this repo's session.

## Background (measured)

Bench: Excel input of N rows × 30 columns (Thai text mixed in) feeding a Code node, run on the local backend. The stdin size was captured by wrapping `child_process.spawn`.

| Case | Rows | Stdin to child | Result |
|---|---|---|---|
| Top-level Code, `all_items`, `return { count: items.length }` | 5k / 15k / 30k | 66 / 200 / **403 MB** | ok |
| Top-level Code, `all_items`, `return items.map(it => ({...it, status:'migrated'}))` | 30k | 403 MB | **fails: `Code execution output exceeded maximum size limit (15 MB)`** |
| Code inside Loop (per row), code uses only `inputs.id` | 1k / 30k | **17.5 / 537 MB per row** | 1 row ≈ 6 s; 30k rows is impractical. 537 MB is at V8's max string length, so slightly larger data throws `RangeError: Invalid string length` |

Backend heap peaked at 1.3 GB (RSS 1.8 GB) during the 30k `all_items` run.

Root causes, all in `codeRunner.ts` `runUserCode()` (stdin built around line 554):
1. The payload is `{ items, originalRows, nodes, context, ... }`.
   - Top level (`executor.ts:4861`): `nodes = nodeOutputs`, `context = { ...nodeOutputs, $node, input, $input }`, `originalRows === items` (same array).
   - Excel output itself is `{ rows, items }` with the same array twice.
   - `JSON.stringify` writes every reference out in full, so one 27 MB sheet is serialized about 15 times.
2. Inside a Loop (`executor.ts:3421`), `nodes: iterContext, context: iterContext` are the same object. It contains every top-level node output, the whole sheet included, and is sent **per row** even when the code reads only `inputs`.
3. `MAX_OUTPUT_BYTES = 15 MB` is fixed and is compared against `stdout.length`, which counts UTF-16 code units, not bytes.
4. Existing bug: `stdout += chunk.toString('utf8')` decodes each pipe chunk separately. A multi-byte character (Thai is 3 bytes in UTF-8) split across two chunks becomes U+FFFD.

Out of scope (deferred): opt-in `batchSize` chunking for `all_items`, a persistent worker instead of one spawn per row, and the Excel-rows-in-graph / 35 MB body limit / workflow version growth issues.

## Global Constraints

- Node.js v24+. No new npm or pip dependencies.
- AGENTS.md sandbox invariants stay intact: stripped env (never pass `APP_SECRET_KEY`), `timeoutMs` kill, `AbortSignal` cancellation, **a max output buffer limit must still exist**.
- New env var name: `CODE_MAX_OUTPUT_MB`. Default `128`, clamped to `[1, 1024]`, integer MB. It is read at call time, not at module load, so tests can override it.
- The error message format stays `Code execution output exceeded maximum size limit (<N> MB)`, where `<N>` is the effective limit.
- User-visible semantics that must not change: the globals and parameters `items`, `rows`, `item`, `index`, `originalRow`, `nodes`, `context`, `params`, `inputs`, `sdk` keep the same names and meaning whenever the code references them.
- Work on a new branch `perf/code-node-payload` (the repo is on `main`). Commit after each task.
- Before finishing: `npm run build && npm run typecheck && npm run test` all pass. Update `docs/wiki/` per AGENTS.md rule 5.

## Review Focus

1. **Code that reaches `nodes`/`context` in ways the detector cannot see** (`globalThis['nodes']`, `eval`). Expected: bracket-string access still works because the detector matches the bare word even inside strings. `eval` of a computed name is unsupported and documented. Test in Task 3.
2. **User data containing the codec's marker keys (`$__def`, `$__ref`)**. Expected: values arrive unchanged (the encoder falls back to plain JSON). Test in Task 1.
3. **Thai/multi-byte output larger than one pipe chunk (64 KB)**. Expected: arrives byte-identical, with no U+FFFD. Test in Task 4.
4. **Excel cells holding `Date` objects or `undefined` values**. Expected: the child sees exactly what `JSON.parse(JSON.stringify(x))` would give (ISO string, key omitted). Test in Task 1.
5. **Legacy per-item code that mutates `item` in place and then reads `originalRow`**. Before, they were independent copies; with reference sharing they can be the same object in the child, which matches how the in-process executor already shares them. Expected: accepted and documented, pinned by a test so a change is deliberate. Test in Task 2.

---

### Task 1: Reference-sharing JSON codec

**Files:**
- Create: `apps/backend/src/services/codePayloadCodec.ts`
- Test: `apps/backend/src/codePayloadCodec.test.ts`

**Interfaces:**
- Produces:
  - `encodeSharedJson(value: unknown): string` returns either a plain-JSON document or `{"$__enc":"shared-v1","body":<encoded>}`.
  - `decodeSharedJson(text: string): unknown` is the inverse. **It must be written so `decodeSharedJson.toString()` is valid standalone JavaScript**: no TS-only syntax that survives compilation, no imports, no closures over module scope. Task 2 injects that source into the JS child runner.
- Wire format of `body`:
  - Every object or array reachable more than once is emitted at its **first** occurrence (depth-first, key order as `JSON.stringify`) as `{"$__def":<id>,"$__val":<value>}`.
  - Later occurrences are emitted as `{"$__ref":<id>}`.
  - Ids are integers starting at 0.
  - Values reachable once are emitted as plain JSON.

- [ ] **Step 1: Write failing tests** in `codePayloadCodec.test.ts`:
  - `round-trips like JSON.stringify`: for `v = { a: 1, d: new Date('2026-12-07T00:00:00Z'), u: undefined, n: NaN, arr: [1, undefined, 'ก'] , nested: { x: null } }`, `expect(decodeSharedJson(encodeSharedJson(v))).toEqual(JSON.parse(JSON.stringify(v)))`.
  - `sends a shared array once`: build `rows` = 2,000 objects of 30 string fields. Put it in `p = { items: rows, originalRows: rows, nodes: { excel_1: { rows, items: rows } }, context: { excel_1: { rows, items: rows }, input: { rows, items: rows } } }`. Then:
    - `expect(encodeSharedJson(p).length).toBeLessThan(JSON.stringify(rows).length * 1.2)`
    - after decode, `d.items === d.originalRows`, `d.nodes.excel_1.rows === d.items`, `d.context.input.items === d.items`, and `toEqual(JSON.parse(JSON.stringify(p)))`.
  - `falls back to plain JSON when data uses marker keys`: `v = { row: { $__ref: 3, $__def: 'x' }, again: shared }` where `shared` is referenced twice. Then `encodeSharedJson(v)` does not start with `{"$__enc"`, and the decoded value `toEqual(JSON.parse(JSON.stringify(v)))`.
  - `throws on cycles like JSON.stringify`: `const o: any = {}; o.self = o;` and `expect(() => encodeSharedJson(o)).toThrow(TypeError)`.
  - `decodes plain JSON unchanged`: `decodeSharedJson('{"a":[1,2]}')` equals `{ a: [1, 2] }`.

- [ ] **Step 2: Run tests and see them fail**

Run: `npm run test --workspace=@api-ops/backend -- codePayloadCodec`
Expected: FAIL, module `./services/codePayloadCodec.js` not found.

- [ ] **Step 3: Implement both functions in `codePayloadCodec.ts`**

Approach:
- Pass 1 walks the value after applying `toJSON` the way `JSON.stringify` does. It counts visits per object in a `Map`, does not descend into an already-seen object, and sets a flag if any object key equals `$__def`, `$__ref` or `$__enc`.
- Pass 2 serializes into a string-parts array. Primitives go through `JSON.stringify(primitive)`. Drop `undefined`/function/symbol object members and write them as `null` in arrays. Keep an in-progress `Set` to throw `TypeError('Converting circular structure to JSON')`.
- If the marker flag is set, or nothing is shared, return `JSON.stringify(value)`.
- `decodeSharedJson`: `JSON.parse` with a reviver. The reviver is called bottom-up in document order, so a def is registered before any later ref. Store `$__def` values in a local array and return `$__val`. Replace `{ $__ref }` with the stored object. Unwrap the `$__enc` envelope.

- [ ] **Step 4: Run tests and see them pass**

Run: `npm run test --workspace=@api-ops/backend -- codePayloadCodec`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/codePayloadCodec.ts apps/backend/src/codePayloadCodec.test.ts
git commit -m "perf(code): add reference-sharing JSON codec for sandbox payloads"
```

---

### Task 2: Encode the stdin payload and decode it in both child runners

**Files:**
- Modify: `apps/backend/src/services/codeRunner.ts` (stdin build at about lines 554–571, `JS_RUNNER_SCRIPT` `main()` at about line 168, `PYTHON_RUNNER_SCRIPT` `main()` at about line 311)
- Test: `apps/backend/src/codeRunnerPayload.test.ts` (new)

**Interfaces:**
- Consumes: `encodeSharedJson`, `decodeSharedJson` from Task 1.
- Produces: `export function buildCodeStdinPayload(input: CodeRunInput): string` in `codeRunner.ts`. It returns exactly what is written to the child's stdin. `runUserCode` must call it instead of building the object inline. Task 3 extends this function.

- [ ] **Step 1: Write failing tests** in `codeRunnerPayload.test.ts`. Use the shared 2,000 × 30 `rows` fixture from Task 1, copied locally.
  - `payload sends a shared sheet once`: `buildCodeStdinPayload({ language: 'javascript', mode: 'all_items', code: 'return nodes.excel_1.rows.length + context.input.items.length;', items: rows, originalRows: rows, nodes: { excel_1: { rows, items: rows } }, context: { excel_1: { rows, items: rows }, input: { rows, items: rows } } }).length` is `< JSON.stringify(rows).length * 1.3`.
  - `JS child sees shared refs`: the same input through `runUserCode` gives `result === 4000`.
  - `Python child sees shared refs` (`it.skipIf(!detectPythonBinary())`): the same data with `language: 'python'`, `code: 'return len(nodes["excel_1"]["rows"]) + len(context["input"]["items"])'` gives `4000`.
  - `legacy per_item mutation is visible through originalRow` (pins Review Focus 5): `mode: 'per_item'`, `items: [r]`, `originalRows: [r]` (same object `r = { a: 1 }`), `code: 'item.a = 2; return originalRow.a;'`. Expect `result` to equal `[2]`.

- [ ] **Step 2: Run tests and see them fail**

Run: `npm run test --workspace=@api-ops/backend -- codeRunnerPayload`
Expected: FAIL. `buildCodeStdinPayload` is not exported, and the size assertion fails.

- [ ] **Step 3: Implement**
  - In `codeRunner.ts`, move the stdin object into `buildCodeStdinPayload` and serialize it with `encodeSharedJson`. `runUserCode` writes its result.
  - JS runner: inject `${decodeSharedJson.toString()}` into `JS_RUNNER_SCRIPT` and replace `JSON.parse(raw)` with `decodeSharedJson(raw)`. Interpolated values are inserted verbatim, so escaping applies only to literal script text you add, which uses `\\n` as the script already does. Use the compiled function's source; do not hand-copy it. Check that the compiled output has no tslib/downlevel helpers (backend targets ES2022+).
  - Python runner: add `decode_shared_json(raw)` using `json.loads(raw, object_hook=...)`. Handle `$__def`/`$__val`/`$__ref` and the `$__enc` envelope with the same bottom-up rule. Call it in place of `json.loads(raw)`.

- [ ] **Step 4: Run tests and see them pass**

Run: `npm run test --workspace=@api-ops/backend -- codeRunnerPayload codeSdk codeNodeInputs`
Expected: PASS. The existing `codeSdk` and `codeNodeInputs` suites are unchanged.

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/codeRunner.ts apps/backend/src/codeRunnerPayload.test.ts
git commit -m "perf(code): send shared objects once to JS/Python sandbox"
```

---

### Task 3: Omit `nodes` / `context` / `originalRows` when the code cannot read them

**Files:**
- Modify: `apps/backend/src/services/codeRunner.ts`
- Test: `apps/backend/src/codeRunnerPayload.test.ts` (extend), `apps/backend/src/issue6Regressions.test.ts` style E2E in a new `apps/backend/src/codeNodeLargeInput.test.ts`

**Interfaces:**
- Consumes: `buildCodeStdinPayload` from Task 2.
- Produces: `export function detectCodeContextUsage(code: string, language: CodeLanguage): { nodes: boolean; context: boolean }` in `codeRunner.ts`.

Rules (decided):
- **Strip only whole-line comments** before matching. In JS, those are lines whose first non-space characters are `//`. In Python, those are lines starting with `#`. Never strip inline or block comments: a false "used" only costs size, but a false "unused" breaks user code.
- `nodes` is used when the stripped code matches `/\bnodes\b/`. `context` is used when it matches `/\bcontext\b/`. Matches inside strings count, which covers `globalThis['nodes']`.
- In `buildCodeStdinPayload`, send `nodes: {}` / `context: {}` when unused.
- Send `originalRows: []` unless `mode === 'per_item' && !singleItemMode`. That is the only branch in either runner that reads `originalRows`; `all_items` and single-item never do.

- [ ] **Step 1: Write failing tests**
  - `detectCodeContextUsage` table, each `expect(...).toEqual({ nodes, context })`:
    - `DEFAULT_JS_CODE` (import from `@api-ops/shared`) → `{ nodes: false, context: false }`
    - `DEFAULT_JS_PER_ITEM_CODE` → `{ false, false }` (its only mention is a whole-line comment)
    - `'return nodes.excel_1.rows.length;'` → `{ true, false }`
    - `'return context.loop.item;'` → `{ false, true }`
    - `"return globalThis['nodes'];"` → `{ true, false }`
    - `'const x = 1; // context'` → `{ false, true }` (inline comment counts)
    - `'const nodesCount = 1;'` → `{ false, false }` (word boundary)
    - python `'# nodes and context\nreturn inputs.get("id")'` → `{ false, false }`
    - python `'return context["excel_1"]'` → `{ false, true }`
  - `loop-style payload stays small`: `rows` with 30,000 rows × 30 fields, input `{ language: 'javascript', mode: 'per_item', singleItemMode: true, code: DEFAULT_JS_CODE, inputs: { id: 'REC-1' }, item: rows[0], originalRow: rows[0], nodes: ctx, context: ctx }` where `ctx = { excel_1: { rows, items: rows }, loop: { item: rows[0] } }`. Expect `buildCodeStdinPayload(...).length < 100_000`.
  - `all_items omits originalRows`: decode the payload of an `all_items` input with 10 `originalRows`. Expect `originalRows` to equal `[]`.
  - E2E in `codeNodeLargeInput.test.ts` (follow the `issue6Regressions.test.ts` setup: `buildApp({ dataDir: tempDir, serveStatic: false })`, `app.inject`, poll until done):
    - Workflow `excel_input` (3,000 rows × 30 cols) → `loop` (`delayMs: 0`) → `code` (`inputs: [{ name: 'id', value: '{{loop.item.id}}' }]`, `code: 'return { id: inputs.id };'`), run `mode: 'full'`. Expect status `completed`, `successCount === 3000`.
    - Same graph with the code `return { n: context.excel_1.rows.length };`, run `mode: 'test_first_row'`. Expect the code node's output `n === 3000`. This proves context is still sent when referenced.

- [ ] **Step 2: Run tests and see them fail**

Run: `npm run test --workspace=@api-ops/backend -- codeRunnerPayload codeNodeLargeInput`
Expected: FAIL. `detectCodeContextUsage` is not exported, and the small-payload assertion fails.

- [ ] **Step 3: Implement `detectCodeContextUsage` and apply the rules in `buildCodeStdinPayload`.**

- [ ] **Step 4: Run tests and see them pass**

Run: `npm run test --workspace=@api-ops/backend`
Expected: PASS, the whole backend suite included.

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/codeRunner.ts apps/backend/src/codeRunnerPayload.test.ts apps/backend/src/codeNodeLargeInput.test.ts
git commit -m "perf(code): skip unused nodes/context/originalRows in sandbox payload"
```

---

### Task 4: Configurable byte-accurate output cap + UTF-8-safe stdout

**Files:**
- Modify: `apps/backend/src/services/codeRunner.ts` (replace `MAX_OUTPUT_BYTES` at line 11 and the stdout handler at about lines 479–485)
- Modify: `docker-compose.yml` (commented `CODE_MAX_OUTPUT_MB` example under the app service `environment`)
- Test: `apps/backend/src/codeRunnerPayload.test.ts` (extend)

**Interfaces:**
- Produces: `export function getCodeMaxOutputBytes(): number`. It reads `process.env.CODE_MAX_OUTPUT_MB` on each call, defaults to 128, clamps to `[1, 1024]`, and floors non-integers. A non-numeric value falls back to 128.

- [ ] **Step 1: Write failing tests**
  - `getCodeMaxOutputBytes`: unset → `128 * 1024 * 1024`; `'0'` → `1 * 1024 * 1024`; `'5000'` → `1024 * 1024 * 1024`; `'abc'` → `128 * 1024 * 1024`. Restore the env in `afterEach`.
  - `output over the cap fails with the effective limit`: set `CODE_MAX_OUTPUT_MB='1'`, then `runUserCode({ language: 'javascript', mode: 'all_items', code: "return 'x'.repeat(2 * 1024 * 1024);" })`. Expect it to reject with `'Code execution output exceeded maximum size limit (1 MB)'`.
  - `30k-row map now fits under the default`: return a 30k × 30 array built inside the child (`return Array.from({length:30000},(_,i)=>Object.fromEntries(Array.from({length:30},(_,c)=>['f'+c,'ข้อมูล '+i])))`). Expect `result.length === 30000`.
  - `multi-byte output survives chunk boundaries`: `code: "return 'ก'.repeat(300000);"`. Expect `result === 'ก'.repeat(300000)`. On current code this fails with U+FFFD.

- [ ] **Step 2: Run tests and see them fail**

Run: `npm run test --workspace=@api-ops/backend -- codeRunnerPayload`
Expected: FAIL. `getCodeMaxOutputBytes` is not exported, the 30k map hits 15 MB, and the Thai string is corrupted.

- [ ] **Step 3: Implement**
  - Keep stdout as `Buffer[]` plus a running `stdoutBytes`.
  - Check `stdoutBytes > limit`, where `limit = getCodeMaxOutputBytes()` is captured once per run. On exceeding it, kill the child and fail with the exact message from Global Constraints.
  - Decode with `Buffer.concat(chunks).toString('utf8')` once in `close`.
  - Leave stderr as it is.
  - Add the commented env example to `docker-compose.yml`.

- [ ] **Step 4: Run tests and see them pass**

Run: `npm run test --workspace=@api-ops/backend -- codeRunnerPayload codeSdk`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/backend/src/services/codeRunner.ts apps/backend/src/codeRunnerPayload.test.ts docker-compose.yml
git commit -m "perf(code): configurable byte-accurate output cap, UTF-8 safe stdout"
```

---

### Task 5: Docs, full verification, before/after benchmark

**Files:**
- Modify: `docs/wiki/concepts/security-and-guardrails.md` (lines 49–50: replace `MAX_OUTPUT_BYTES (15 MB)` with `CODE_MAX_OUTPUT_MB` (default 128 MB, 1–1024), and add one paragraph on payload slimming: shared-ref encoding, `nodes`/`context` sent only when referenced, the whole-line-comment rule, `eval` of computed names unsupported, shared `item`/`originalRow` references)
- Modify: `docs/wiki/decisions/adr-log.md` (new ADR: "Code sandbox payload: reference-sharing encoding + usage-gated context". Add a note under the 2026 output-cap ADR at line 52 that the cap is now configurable)
- Modify: `docs/wiki/log.md` (new top entry `## [YYYY-MM-DD] perf | Code Node Payload Slimming & Configurable Output Cap`, with Problem / Change / Verification in the existing style, and the before/after numbers from Step 3)
- Bench scripts (already in repo): `docs/superpowers/plans/assets/2026-12-07-code-node-bench/` (`spawnlog.mjs`, `memlog.mjs`, `codebench.mjs`, `loopcode.mjs`)

- [ ] **Step 1: Full verification**

Run: `npm run build && npm run typecheck && npm run test`
Expected: 0 errors, all tests pass (shared + backend).

- [ ] **Step 2: Docker smoke test** (AGENTS.md checklist item 2; engine-adjacent change)

Run: `docker compose up -d --build`, then `curl http://localhost:4000/api/health`, then run one small Code node workflow from the UI or `/api/executions/run`.
Expected: `{"ok":true,...}` and the run `completed`. If Docker Desktop is not running, say so in the log entry; do not skip silently.

- [ ] **Step 3: Before/after benchmark** (from the repo root, bash; `B` = bench dir, `T` = a temp dir outside the repo)

```bash
B="$PWD/docs/superpowers/plans/assets/2026-12-07-code-node-bench"; T="$(mktemp -d)"
(cd apps/backend && DATA_DIR="$T" PORT=4300 HOST=127.0.0.1 SPAWNLOG_FILE="$T/spawn.jsonl" MEMLOG_FILE="$T/mem.jsonl" \
  node --import "file:///$B/spawnlog.mjs" --import "file:///$B/memlog.mjs" dist/server.js &) ; sleep 3
for V in count map; do BASE=http://127.0.0.1:4300 ROWS=30000 VARIANT=$V node "$B/codebench.mjs"; tail -1 "$T/spawn.jsonl"; done
BASE=http://127.0.0.1:4300 ROWS=30000 node "$B/loopcode.mjs"; tail -1 "$T/spawn.jsonl"
```

Expected:
- `all_items` stdin ≤ 40 MB (was 403 MB), and both variants `completed`.
- Loop first-row stdin < 1 MB (was 536.9 MB), with `secsForOneRow` < 2.

Stop the server (port 4300) and delete `$T` afterwards.

- [ ] **Step 4: Commit**

```bash
git add docs/wiki docs/superpowers/plans
git commit -m "docs(wiki): code node payload slimming & configurable output cap"
```
