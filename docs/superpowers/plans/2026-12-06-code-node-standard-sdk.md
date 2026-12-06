# Code Node Standard SDK & Built-in Handbook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give JavaScript Code nodes a built-in `sdk` global (strings, numbers, casts, dates incl. Buddhist era/Excel serials, arrays, objects) defined once in `packages/shared`, documented automatically in a read-only Handbook shown in the Wiki page, editor autocomplete, and MCP.

**Architecture:** Each SDK function is one `defineSdkFn({...})` object in `packages/shared/src/codeSdk/`; `createSdk()` builds the runtime and `SDK_MANIFEST` the docs. Primitives already duplicated across expression pipes, Field Mapper casts and condition evaluation move into `codeSdk/core/` and are re-exported from their old modules. The Code node child process `import()`s the built `dist/codeSdk/index.js` via a URL resolved once by the backend. A new `handbookService` merges Markdown from `apps/backend/handbook/` with pages generated from the manifest and serves them over REST and MCP.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), Vitest, Fastify 5, Node 24 child processes, React 19 + CodeMirror 6 (`@codemirror/autocomplete`, `@codemirror/view` `hoverTooltip`).

**Spec:** `docs/superpowers/specs/2026-12-06-code-node-standard-sdk-design.md`

**Status:** Complete. All 11 tasks were implemented and verified (build, typecheck, tests, browser and a Docker smoke test); merged via PR #13.

## Global Constraints

- SDK is JavaScript-only in this release; Python Code nodes get a stub that raises `RuntimeError("sdk is JavaScript-only in this version. See Handbook: sdk/overview")`.
- Files under `packages/shared/src/codeSdk/` import only other files under `codeSdk/` (plus `import type`).
- SDK functions never throw on bad data; "could not parse" returns `null`; `undefined` is never returned. Only programming errors (bad `key` argument type in `arr.*`) throw `TypeError`.
- `SDK_DEFAULT_TZ = 'UTC'`. Two-digit years return `null` unless `twoDigitYear: 'BE' | 'CE'` is passed (`CE` pivot 1950–2049). 4-digit year ≥ 2400 is Buddhist era (−543).
- Excel serials: a `number` in `1..2958465` or a 5-digit numeric string `10000..99999` (optional fraction). 4-digit strings are never serials.
- `sdk` is exposed only as `globalThis.sdk`; the wrapper stays `(async function(inputs, console) {...})`.
- `SDK_VERSION = '1.0.0'`.
- Existing expected values in shared/backend tests must not change.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Work on branch `feat/code-node-sdk`. Before Task 1 (once the user OKs it): `git switch -c feat/code-node-sdk`, then commit the spec and this plan as the branch's first commit. Never commit `data/`, `*.db*`, `.secret.key`, `.env`, `dist/`, `.claude/`.
- After editing `packages/shared/src/`, run `npm run build --workspace=@api-ops/shared` before backend/frontend tests (they import `dist`).

## Review Focus

1. **Thai digits** (`'๑,๒๐๐'`, `'๑/๑๒/๒๕๖๘'`) — expected to parse like ASCII digits → `num.parse` = `1200`, `date.parse(…, {})` = `'2025-12-01'`. Test in Task 3 and Task 4.
2. **NBSP / thin-space thousands separators from Excel** (`'1 200'`, `'1 200'`) — expected `num.parse` = `1200`. Test in Task 3.
3. **ISO instants near midnight** (`'2025-11-30T20:00:00Z'`) — `date.parse` returns the calendar date in `opts.tz`: UTC → `'2025-11-30'`, `{tz:'Asia/Bangkok'}` → `'2025-12-01'`. Test in Task 4.
4. **Excel numbers with time fraction** (`45992.75`) — `date.parse` → `'2025-12-01'`, `date.parseDateTime(45992.75)` → `'2025-12-01T18:00:00+00:00'`. Test in Task 4.
5. **Agent asks for an unknown Handbook id** — MCP error message lists valid ids instead of a bare "not found". Test in Task 8.

---

### Task 1: Characterization tests for primitives that will move

**Files:**
- Create: `packages/shared/src/codeSdkCharacterization.test.ts`

**Interfaces:**
- Consumes: existing exports `resolveExpressionValue`, `applyFieldMappingToRow` (or the exported cast helper used by mapper rules — `evaluateMappingRule`), `compareConditionValues`, `getByPath`, `setByPath`, `parseBooleanValue`, `normalizeJoinKey`.
- Produces: a regression net used by Tasks 2–5. No production code changes.

- [ ] **Step 1: Write tests that record today's outputs**

For inputs `null, undefined, true, false, NaN, Infinity, 'Infinity', '', ' ', '1,000', '1 200', '1 200', '๑๒', 'abc', 0, '0012'`:
- pipe: `resolveExpressionValue('{{v | number}}', { v })`, `'{{v | bool}}'`, `'{{v | string}}'`, `'{{v | date:YYYY-MM-DD}}'` (for `'2025-12-01T00:00:00Z'`, `''`, `'abc'` only — skip `''`/`undefined` date cases that depend on `new Date()`).
- mapper cast: run `evaluateMappingRule` with `castType` `number`, `boolean`, `string`, `array`, `json`.
- condition: `compareConditionValues(v, 'gt', '0')`, `(v, 'eq', '1000')`, `(v, 'in_range', '0..10')`, `(v, 'is_empty', '')`.
- paths: `getByPath({a:{b:[{c:1}]}}, 'a.b[0].c')` = `1`; `getByPath(x, 'a.__proto__')` = `undefined`; `setByPath({}, 'a.b[1]', 5)` creates `{a:{b:[<empty>,5]}}`.

Write expected values by running the current code once (`it.each` tables with literal expectations — no snapshots, so reviewers can read them). Key known values from the spec: pipe `number` of `null` → `0`, of `''` → `0`, of `'abc'` → `'abc'`; mapper `number` of `''` → `undefined`, of `'abc'` → `'abc'`, of `null` → `null`; condition numeric operand of `''`/`null` is non-numeric.

- [ ] **Step 2: Run and confirm green against unchanged code**

Run: `npm run test --workspace=@api-ops/shared -- codeSdkCharacterization`
Expected: PASS (these document current behaviour).

- [ ] **Step 3: Commit**

```bash
git add packages/shared/src/codeSdkCharacterization.test.ts
git commit -m "test(shared): characterize number/bool/path/date primitives before Code SDK refactor"
```

---

### Task 2: Move primitives into `codeSdk/core` and add `BBBB`

**Files:**
- Create: `packages/shared/src/codeSdk/core/numbers.ts`, `booleans.ts`, `paths.ts`, `dates.ts`, `compare.ts`, `keys.ts`, `digits.ts`
- Modify: `packages/shared/src/expression.ts` (lines ~1, 31–126, 306–411, 437–444), `fieldMapperEngine.ts` (lines 48–51, 170–212), `conditionEvaluator.ts` (lines 9–19, 62–125)
- Test: `packages/shared/src/codeSdk/core/core.test.ts`

**Interfaces:**
- Produces (all exported from their core file):
  - `normalizeDigits(text: string): string` — Thai `๐–๙` → `0–9`.
  - `parseNumberText(text: string): { kind: 'empty' | 'invalid' | 'ok'; value?: number }` — **today's rules only**: strip `,`, trim; empty → `empty`; `Number()` is `NaN` → `invalid`; otherwise `ok` (keeps `Infinity` as `ok`, because pipe and mapper return `Infinity` today). The condition operand keeps its own extra `Number.isFinite` check. Thai digits and inner-whitespace stripping are **not** here — they belong to `num.parse`/`date` (Tasks 3–4) so pipes, mapper casts and If nodes do not change.
  - `TRUTHY_BOOL_STRINGS: ReadonlySet<string>`, `parseBooleanValue(value: unknown): boolean` (moved verbatim).
  - `FORBIDDEN_KEYS`, `splitPathSegments(path: string): Array<string | number>` (the regex loop + `$.`/`$[` strip, **without** expression `$("Node")` normalization), `getBySegments(obj: unknown, segs: Array<string|number>): unknown`, `setBySegments(target: Record<string, unknown>, segs: Array<string|number>, value: unknown): void` (moved logic).
  - `formatDatePattern(date: Date, pattern: string, timeZone?: string): string` (moved; adds `BBBB`), `getZonedParts(date: Date, timeZone: string): { year, month, day, hour, minute, second, offsetMinutes }` (extract from current helper so Task 4 can reuse).
  - `compareConditionValues(left: unknown, operator: ConditionOperator, right: unknown): boolean`, `parseNumericOperand(val: unknown): number | null`, `parseRangeBounds(right: unknown): [number, number] | null` (all three moved from `conditionEvaluator.ts` lines 9–125 — these are the only helpers `compareConditionValues` calls; `ConditionOperator` via `import type`).
  - `normalizeJoinKey(value: unknown): string` (moved).
- Old modules keep exporting the same names (re-export or thin wrapper): `expression.ts` `parsePathSegments = (p) => splitPathSegments(normalizeExpressionSyntax(p))`, `getByPath`/`setByPath` delegate to the segment functions; `parseBooleanValue` re-exported; `fieldMapperEngine.ts` re-exports `normalizeJoinKey`; `conditionEvaluator.ts` re-exports `compareConditionValues`.
- Callers keep their pre-stringification: pipe `String(value ?? '')`, mapper `String(val)`, condition operand unchanged rules — and map `parseNumberText` results to their existing semantics (spec §5 table).

- [ ] **Step 1: Write failing core tests**

```ts
expect(parseNumberText('1,000')).toEqual({ kind: 'ok', value: 1000 });
expect(parseNumberText('')).toEqual({ kind: 'empty' });
expect(parseNumberText('abc')).toEqual({ kind: 'invalid' });
expect(normalizeDigits('๑,๒๐๐')).toBe('1,200');
expect(formatDatePattern(new Date('2025-12-01T00:00:00Z'), 'DD/MM/BBBB')).toBe('01/12/2568');
expect(formatDatePattern(new Date('2025-11-30T20:00:00Z'), 'DD/MM/BBBB', 'Asia/Bangkok')).toBe('01/12/2568');
expect(splitPathSegments('a.b[0]["x y"]')).toEqual(['a', 'b', 0, 'x y']);
```

Plus one pipe test in the same file: `resolveExpressionValue("{{d | date:'DD/MM/BBBB'}}", { d: '2025-12-01T00:00:00Z' })` → `'01/12/2568'`.

- [ ] **Step 2: Run — expect FAIL (modules missing)**

Run: `npm run test --workspace=@api-ops/shared -- core`

- [ ] **Step 3: Create core files by moving code, then rewire old modules**

Add `BBBB` as one more token next to the existing `.replace(/YYYY/g, …)` chain: `.replace(/BBBB/g, String(Number(year) + 543))` (no overlap with other tokens).

- [ ] **Step 4: Run all shared tests**

Run: `npm run test --workspace=@api-ops/shared`
Expected: PASS, including Task 1 characterization and all pre-existing suites, with no expected values edited.

- [ ] **Step 5: Typecheck + commit**

Run: `npm run typecheck --workspace=@api-ops/shared` → 0 errors.

```bash
git add packages/shared/src
git commit -m "refactor(shared): move shared primitives into codeSdk/core; add BBBB date token"
```

---

### Task 3: SDK framework + `str`, `num`, `to`, `obj` namespaces + package export

**Files:**
- Create: `packages/shared/src/codeSdk/define.ts`, `str.ts`, `num.ts`, `to.ts`, `obj.ts`, `index.ts`, `index.test.ts`
- Modify: `packages/shared/src/index.ts` (add `export { SDK_MANIFEST, SDK_NAMESPACES, SDK_VERSION, createSdk } from './codeSdk/index.js'` and `export type * from './codeSdk/define.js'`), `packages/shared/package.json` (exports)

**Interfaces:**
- Produces:
  - `type SdkNamespace = 'str' | 'num' | 'to' | 'date' | 'arr' | 'obj'`
  - `interface SdkExample { call: unknown[]; returns?: unknown; returnsMatch?: string; note?: string }`
  - `interface SdkFnDef { ns: SdkNamespace; name: string; signature: string; description: string; examples: SdkExample[]; languages?: Array<'javascript'|'python'>; fn: (...args: any[]) => unknown }`
  - `type SdkManifestEntry = Omit<SdkFnDef, 'fn'> & { languages: Array<'javascript'|'python'> }`
  - `defineSdkFn<T extends SdkFnDef>(def: T): T`
  - `SDK_NAMESPACES: readonly SdkNamespace[]` (order: str, num, to, date, arr, obj), `SDK_VERSION = '1.0.0'`, `SDK_DEFS: SdkFnDef[]`, `SDK_MANIFEST: SdkManifestEntry[]`, `createSdk(): Readonly<Record<SdkNamespace, Record<string, Function>> & { version: string }>` (deep-frozen; throws on duplicate `ns.name` at module load).
  - `index.ts` imports `date.ts`/`arr.ts` arrays too; until Tasks 4–5 land they export empty arrays (`export const DATE_DEFS: SdkFnDef[] = []`, `ARR_DEFS`).
- `package.json` exports add: `"./code-sdk": { "types": "./dist/codeSdk/index.d.ts", "import": "./dist/codeSdk/index.js", "default": "./dist/codeSdk/index.js" }`.

- [ ] **Step 1: Write the framework tests (`index.test.ts`)**

```ts
const sdk = createSdk();
describe.each(SDK_DEFS.map((d) => [`${d.ns}.${d.name}`, d] as const))('%s', (_id, def) => {
  it.each(def.examples.map((e, i) => [i, e] as const))('example %i', (_i, ex) => {
    const out = (sdk as any)[def.ns][def.name](...structuredClone(ex.call));
    if (ex.returnsMatch !== undefined) expect(String(out)).toMatch(new RegExp(ex.returnsMatch));
    else expect(out).toEqual(ex.returns);
    expect(out).not.toBeUndefined();
  });
});
it('every def has ≥1 example and exactly one of returns/returnsMatch', ...);
it('manifest keys equal runtime keys', () => { /* compare `${ns}.${name}` sets */ });
it('sdk is frozen', () => { expect(Object.isFrozen(sdk.str)).toBe(true); });
it('codeSdk dist imports stay inside codeSdk', () => {
  // read packages/shared/dist/codeSdk/**/*.js; every `from '...'` / `import('...')` specifier
  // must start with './' or '../' and resolve inside dist/codeSdk; skip with message if dist missing
});
```

- [ ] **Step 2: Write example-bearing defs (these are the tests) with spec values**

Required examples (add more freely; each data-taking fn needs a null/empty example):
- `str.clean('  a​  b  ')` → `'a b'`; `str.clean(null)` → `''`
- `str.isBlank(' ')` → `true`; `str.isBlank(0)` → `false`
- `str.normalizePhoneTH('+66 81-234-5678')` → `'0812345678'`; `('02 123 4567')` → `'021234567'`; `('12345')` → `null`
- `str.normalizeEmail(' A@B.CO ')` → `'a@b.co'`; `('a@b')` → `null`
- `str.splitName('นางสาว สมหญิง ใจดี')` → `{ title: 'นางสาว', first: 'สมหญิง', last: 'ใจดี' }`; `('Mr. John Paul Smith')` → `{ title: 'Mr.', first: 'John', last: 'Paul Smith' }`; `('')` → `{ title: '', first: '', last: '' }`
- `num.parse` = `normalizeDigits` + strip all whitespace (`\s`, `\u00A0`, `\u202F`, `\u2009`), `฿`/`THB`, parentheses-negative, then `parseNumberText`; `Infinity` → `null`. Examples: `num.parse('(1,200)')` → `-1200`; `('฿ 1,234.50')` → `1234.5`; `('๑,๒๐๐')` → `1200`; `('1\u00A0200')` → `1200` (NBSP thousands separator); `('')` → `null`; `('abc')` → `null`
- `num.round(1.005, 2)` → `1.01`; `num.round(-2.5)` → `-3`; `num.round('x')` → `null`
- `num.isNumeric('1,000')` → `true`
- `to.string({a:1})` → `'{"a":1}'`; `to.string(null)` → `''`
- `to.number('1,000')` → `1000`; `to.number('')` → `null`; `to.number('฿5')` → `null` (no currency handling)
- `to.bool('ใช่')` → `true`; `to.bool('off')` → `false`
- `to.array('[1,2]')` → `[1,2]`; `to.array('a, b,,c')` → `['a','b','c']`; `to.array('')` → `[]`
- `to.json('{"a":1}')` → `{a:1}`; `to.json('{bad')` → `null`
- `obj.get({a:{b:[1]}}, 'a.b[0]')` → `1`; `obj.get({}, 'x', 'd')` → `'d'`; `obj.get({}, 'x')` → `null`
- `obj.set({a:1}, 'b.c', 2)` → `{a:1,b:{c:2}}`
- `obj.pick({a:1,b:2}, ['a'])` → `{a:1}`; `obj.omit({a:1,b:2}, ['a'])` → `{b:2}`; `obj.rename({a:1}, {a:'x'})` → `{x:1}`; `obj.compact({a:null,b:'',c:0})` → `{c:0}`

`num.round` algorithm: `Math.sign(n) * Number(Math.round(Number(Math.abs(n) + 'e' + d)) + 'e-' + d)`. `obj.set` clones with `structuredClone` then calls `setBySegments(clone, splitPathSegments(path), value)`.

Add one non-example test: `obj.set` leaves its input untouched (`const o = {a:{b:1}}; sdk.obj.set(o,'a.b',2); expect(o.a.b).toBe(1)`).

- [ ] **Step 3: Run — expect FAIL first, then implement until PASS**

Run: `npm run test --workspace=@api-ops/shared -- codeSdk`

- [ ] **Step 4: Build and verify the subpath resolves from the backend workspace**

Run: `npm run build --workspace=@api-ops/shared` then from `apps/backend`: `node --input-type=module -e "const m = await import(import.meta.resolve('@api-ops/shared/code-sdk')); console.log(Object.keys(m.createSdk()))"`
Expected: `[ 'str', 'num', 'to', 'date', 'arr', 'obj', 'version' ]` and the isolation test now runs (not skipped).

- [ ] **Step 5: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): Code SDK framework with str/num/to/obj namespaces and examples-as-tests"
```

---

### Task 4: `sdk.date` namespace

**Files:**
- Create/replace: `packages/shared/src/codeSdk/date.ts` (exports `DATE_DEFS`), `packages/shared/src/codeSdk/date.test.ts`

**Interfaces:**
- Consumes: `formatDatePattern`, `getZonedParts`, `normalizeDigits`, `parseNumberText` from `core/`.
- Produces: `date.parse(v, opts?: { tz?: string; dayFirst?: boolean; twoDigitYear?: 'BE'|'CE' })`, `date.parseDateTime(v, opts?)`, `date.format(v, pattern = 'YYYY-MM-DD', tz = 'UTC')`, `date.fromExcel(serial, tz?)`, `date.now(tz?)`, `date.add(v, amount, unit)`, `date.diff(a, b, unit)`, `date.isValid(v)`; exported constant `SDK_DEFAULT_TZ = 'UTC'`. Offsets are rendered `±HH:MM` (UTC → `+00:00`).
- Internal (not exported from `index.ts`): `toZonedInstant(v, opts): { y, m, d, hh, mi, ss, hasTime, instantMs } | null` — the single parser both `parse` and `parseDateTime` use.

- [ ] **Step 1: Examples in `DATE_DEFS` (run by Task 3's harness)**

- `parse('01/12/2568')` → `'2025-12-01'`; `parse(45992)` → `'2025-12-01'`; `parse('45992')` → `'2025-12-01'`; `parse('2568')` → `null`; `parse('1 ธ.ค. 2568')` → `'2025-12-01'`; `parse('1 December 2025')` → `'2025-12-01'`; `parse('1/12/68')` → `null`; `parse('1/12/68', { twoDigitYear: 'BE' })` → `'2025-12-01'`; `parse('1/12/68', { twoDigitYear: 'CE' })` → `'1968-12-01'`; `parse('31/02/2025')` → `null`; `parse(null)` → `null`
- `parseDateTime('01/12/2568 09:30', { tz: 'Asia/Bangkok' })` → `'2025-12-01T09:30:00+07:00'`; `parseDateTime('2025-12-01T02:30:00Z', { tz: 'Asia/Bangkok' })` → `'2025-12-01T09:30:00+07:00'`; `parseDateTime(45992.75)` → `'2025-12-01T18:00:00+00:00'`
- `format('2025-12-01', 'DD/MM/BBBB')` → `'01/12/2568'`; `format('abc')` → `null`
- `fromExcel(45992.5)` → `'2025-12-01T12:00:00+00:00'`
- `now()` → `returnsMatch: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\+00:00$'`
- `add('2025-01-31', 1, 'months')` → `'2025-02-28'`; `add('2024-01-31', 1, 'months')` → `'2024-02-29'`; `add('2025-12-01T09:00:00+07:00', 2, 'hours')` → `'2025-12-01T04:00:00+00:00'` (datetime output in UTC default)
- `diff('2025-12-01', '2025-12-31', 'days')` → `30`; `diff('x', '2025-12-31', 'days')` → `null`
- `isValid('2025-02-29')` → `false`

- [ ] **Step 2: Focused tests in `date.test.ts`** (beyond examples)

Excel's fake leap day: `parse(60)` → `null`; `parse(59)` → `'1900-02-28'`; `parse(61)` → `'1900-03-01'`. Plus `dayFirst: false` (`'12/01/2025'` → `'2025-12-01'`), Thai digits `'๑/๑๒/๒๕๖๘'` → `'2025-12-01'`, ISO instant near midnight (Review Focus 3), `parse(45992.75)` → `'2025-12-01'` (Review Focus 4), year `2399` treated as CE, `2400` as BE (→ `1857`).

Excel conversion: `serial < 60 ? serial : serial - 1` days after `1899-12-31`, fraction × 86 400 000 ms; serial `60` → `null`.

- [ ] **Step 3: Implement until `npm run test --workspace=@api-ops/shared` passes**

- [ ] **Step 4: Commit**

```bash
git add packages/shared/src/codeSdk
git commit -m "feat(shared): sdk.date with Buddhist era, Excel serials, mixed formats and timezones"
```

---

### Task 5: `sdk.arr` namespace

**Files:**
- Create/replace: `packages/shared/src/codeSdk/arr.ts` (exports `ARR_DEFS`), `packages/shared/src/codeSdk/arr.test.ts`

**Interfaces:**
- Consumes: `splitPathSegments`, `getBySegments`, `normalizeJoinKey`, `compareConditionValues`, `parseNumberText`.
- Produces: `arr.groupBy(list, key)`, `keyBy`, `chunk(list, size)`, `uniqBy`, `sortBy(list, key, dir = 'asc')`, `sum(list, key?)`, `compact(list)`, `diffBy(prev, next, key)` → `{ added, removed, same: Array<{ prev, next }> }`, `where(list, rules: Array<{ field: string; operator: ConditionOperator; value: unknown }>, combinator: 'AND'|'OR' = 'AND')`. `key` = path string or `(item, index) => unknown`; anything else throws `TypeError('arr.<fn>: key must be a path string or function')`. Non-array `list` → treated as `[]`.

- [ ] **Step 1: Examples in `ARR_DEFS`**

- `groupBy([{t:'a'},{t:'b'},{t:'a'}], 't')` → `{a:[{t:'a'},{t:'a'}], b:[{t:'b'}]}`; `groupBy(null, 't')` → `{}`
- `keyBy([{id:'001'},{id:'002'}], 'id')` → `{'001':{id:'001'}, '002':{id:'002'}}`
- `chunk([1,2,3], 2)` → `[[1,2],[3]]`; `chunk([1,2], 0)` → `[[1,2]]`
- `uniqBy([{id:1},{id:1},{id:2}], 'id')` → `[{id:1},{id:2}]`
- `sortBy([{n:2},{n:null},{n:1}], 'n')` → `[{n:1},{n:2},{n:null}]`; with `'desc'` → `[{n:2},{n:1},{n:null}]`
- `sum([{v:'1,000'},{v:'x'},{v:2}], 'v')` → `1002`; `sum([])` → `0`
- `compact([0,'',null,'a'])` → `[0,'a']`
- `diffBy([{id:'01'},{id:'02'}], [{id:'02'},{id:'03'}], 'id')` → `{ added:[{id:'03'}], removed:[{id:'01'}], same:[{prev:{id:'02'},next:{id:'02'}}] }`
- `where([{s:'active',n:5},{s:'x',n:50}], [{field:'s',operator:'eq',value:'active'}])` → `[{s:'active',n:5}]`; `where(rows, [{field:'n',operator:'in_range',value:'1..10'}])` → first row only

- [ ] **Step 2: Focused tests in `arr.test.ts`**

`sortBy` stability (equal keys keep input order), Thai strings sort with `localeCompare(…, 'th')`, function keys (`groupBy(list, (x) => x.t)`), `TypeError` on `groupBy(list, 42)`, `where` with `combinator: 'OR'`.

- [ ] **Step 3: Implement until shared tests pass; build shared**

Run: `npm run test --workspace=@api-ops/shared && npm run build --workspace=@api-ops/shared`

- [ ] **Step 4: Commit**

```bash
git add packages/shared/src/codeSdk
git commit -m "feat(shared): sdk.arr helpers incl. diffBy and If-operator where()"
```

---

### Task 6: Load `sdk` inside the Code node sandbox

**Files:**
- Modify: `apps/backend/src/services/codeRunner.ts` (top-level constants; `JS_RUNNER_SCRIPT` ~lines 47–200; `PYTHON_RUNNER_SCRIPT` `main()` ~line 264; `runUserCode` payload ~line 505–525)
- Test: `apps/backend/src/codeSdk.test.ts`

**Interfaces:**
- Consumes: `@api-ops/shared/code-sdk` → `createSdk()`.
- Produces: `export const CODE_SDK_MODULE_URL: string | null` (resolved once: `import.meta.resolve`, fallback `pathToFileURL(createRequire(import.meta.url).resolve('@api-ops/shared/code-sdk')).href`, else `null` + one `console.warn`). `runUserCode` gains optional `sdkModuleUrl?: string | null` in `CodeRunInput` (test override; default `CODE_SDK_MODULE_URL`) and sends it as `payload.sdkModuleUrl`.

- [ ] **Step 1: Write failing backend tests**

```ts
it('JS all_items can use sdk', async () => {
  const r = await runUserCode({ language: 'javascript', mode: 'all_items', code: "return { d: sdk.date.parse('01/12/2568') };" });
  expect(r.result).toEqual({ d: '2025-12-01' });
});
it('JS per_item can use sdk', /* items ['01/12/2568','45992'], code "return sdk.date.parse(item);" → ['2025-12-01','2025-12-01'] */);
it('user code may declare its own sdk', /* "const sdk = 1; return sdk;" → 1 */);
it('code without sdk still runs when SDK fails to load', /* sdkModuleUrl: 'file:///nope/x.js', code "return 2;" → 2 */);
it('code touching sdk gets a clear error when SDK fails to load', /* rejects toThrow(/Code SDK unavailable/) */);
it('Python touching sdk gets the JS-only error', /* skip if !detectPythonBinary(); rejects /sdk is JavaScript-only/ */);
it('preview route exposes sdk', /* POST /api/code/test like codeNodeInputs.test.ts, code using sdk.num.parse('1,200') → 1200 */);
it('SDK load overhead is reported', async () => {
  // 20 sequential runs "return 1;" with sdkModuleUrl default vs null; console.log both medians and the delta.
  // Assert delta <= 15 ms only when process.env.SDK_BENCH_ASSERT === '1' (Windows spawn timing is noisy).
});
```

- [ ] **Step 2: Run — expect FAIL**

Run: `npm run build --workspace=@api-ops/shared && npm run test --workspace=@api-ops/backend -- codeSdk`

- [ ] **Step 3: Implement**

JS runner, before `new vm.Script(...)`:

```js
function unavailableSdk(reason) {
  return new Proxy({}, { get() { throw new Error('Code SDK unavailable: ' + reason); } });
}
let sdk;
try { sdk = payload.sdkModuleUrl ? (await import(payload.sdkModuleUrl)).createSdk() : unavailableSdk('module not resolved'); }
catch (e) { sdk = unavailableSdk(String((e && e.message) || e)); }
globalThis.sdk = sdk;
```

Python `main()`: add the `_SdkUnavailable` class from spec §6.2 and `ns["sdk"] = _SdkUnavailable()` right after `ns = {...}`.

- [ ] **Step 4: Run backend tests; record benchmark medians**

Run: `npm run test --workspace=@api-ops/backend`
Expected: PASS. Then run once with `SDK_BENCH_ASSERT=1` and note the medians for the ADR in Task 11. If the 15 ms budget fails, stop and report — do not switch to esbuild without the user (spec §6.1 fallback is a separate decision).

- [ ] **Step 5: Also verify under the dev runner**

Run from `apps/backend`: `node --import tsx --input-type=module -e "const m = await import('./src/services/codeRunner.ts'); console.log(m.CODE_SDK_MODULE_URL)"` (plain `npx tsx` fails in this Windows shell)
Expected: a `file:///…/packages/shared/dist/codeSdk/index.js` URL, not `null`.

- [ ] **Step 6: Commit**

```bash
git add apps/backend/src/services/codeRunner.ts apps/backend/src/codeSdk.test.ts
git commit -m "feat(backend): expose sdk global in JS Code node sandbox; Python JS-only stub"
```

---

### Task 7: Built-in Handbook service, routes and content

**Files:**
- Create: `apps/backend/handbook/_index.json`, `apps/backend/handbook/code-node/getting-started.md`, `apps/backend/handbook/code-node/sdk-recipes.md`, `apps/backend/src/services/handbookService.ts`, `apps/backend/src/routes/handbook.ts`, `apps/backend/src/handbook.test.ts`
- Modify: `packages/shared/src/types.ts` (Handbook Zod schemas), `apps/backend/src/server.ts` (import + `registerHandbookRoutes(app)` after `registerWikiRoutes`), `Dockerfile` (runtime stage, after line 39: `COPY --from=builder /app/apps/backend/handbook ./apps/backend/handbook`)

**Interfaces:**
- Produces (shared `types.ts`):
  - `HandbookPageSummarySchema = z.object({ id: z.string(), group: z.string(), title: z.string(), tags: z.array(z.string()).default([]), order: z.number(), generated: z.boolean() })`
  - `HandbookPageSchema = HandbookPageSummarySchema.extend({ markdown: z.string() })`; types `HandbookPageSummary`, `HandbookPage`.
- Produces (backend):
  - `listHandbookPages(): HandbookPageSummary[]` (groups ordered: `Code SDK` first, then `Code Node`; pages by `order`)
  - `getHandbookPage(id: string): HandbookPage | null`
  - `HANDBOOK_DIR_URL = new URL('../../handbook/', import.meta.url)`; cache on first call; `resetHandbookCache()` for tests.
  - `renderSdkDirective(id: string): string | null` — `<!-- sdk:date.parse -->` → Markdown block (`### sdk.date.parse` + signature code span + description + examples as `sdk.date.parse('01/12/2568') // → '2025-12-01'`).
  - Generated ids: `sdk/overview`, `sdk/str`, `sdk/num`, `sdk/to`, `sdk/date`, `sdk/arr`, `sdk/obj` (group `Code SDK`, `generated: true`).
  - Routes: `GET /api/handbook` → `{ items: HandbookPageSummary[] }`; `GET /api/handbook/:id` (id may contain `/` — register as `/api/handbook/*` and read `req.params['*']`) → `{ page }` or 404 `{ error: 'Handbook page not found' }`.
- `_index.json` shape: `{ "groups": [{ "name": "Code Node", "pages": [{ "id": "code-node/getting-started", "file": "code-node/getting-started.md", "order": 1, "tags": ["code","inputs"] }, …] }] }`.

- [ ] **Step 1: Write failing tests (`handbook.test.ts`, using `buildApp` like `codeNodeInputs.test.ts`)**

- list contains `sdk/overview`, `sdk/date`, `code-node/getting-started`, `code-node/sdk-recipes`; first item's group is `Code SDK`.
- `GET /api/handbook/sdk/date` → markdown contains `sdk.date.parse` and `'2025-12-01'`.
- `sdk/overview` markdown mentions `JavaScript-only`, `UTC` and `twoDigitYear`.
- `code-node/sdk-recipes` markdown contains no raw `<!-- sdk:` text (directives expanded).
- unknown id → 404.
- unit: `renderSdkDirective('nope.x')` → `null`, and a loader test that a Markdown file with an unknown directive throws in a strict test helper `loadHandbook({ strict: true })` (runtime path uses `strict: false`, logs a warning, leaves text).

- [ ] **Step 2: Run — expect FAIL**

Run: `npm run build --workspace=@api-ops/shared && npm run test --workspace=@api-ops/backend -- handbook`

- [ ] **Step 3: Implement service, routes, types; write the two Markdown pages**

Content requirements:
- `getting-started.md`: `# Code Node: Getting Started`; sections: Inputs (`inputs.<name>` JS / `inputs.get("<name>")` Python), Returning values (plain object/array, no `{ json }` wrappers), All items vs per item, The `sdk` global (JS-only, link `sdk/overview`), Sandbox limits (timeout ≤ 60 s, no secrets in env).
- `sdk-recipes.md`: `# Code SDK Recipes`; recipes with directives: mixed-format/BE/Excel dates (`<!-- sdk:date.parse -->`, show `twoDigitYear`), Bangkok output (`<!-- sdk:date.format -->` with `'Asia/Bangkok'`), Thai phone cleanup (`<!-- sdk:str.normalizePhoneTH -->`), diffing two sheets (`<!-- sdk:arr.diffBy -->`), filtering (`<!-- sdk:arr.where -->`).

- [ ] **Step 4: Run backend tests → PASS; typecheck all**

Run: `npm run typecheck && npm run test --workspace=@api-ops/backend`

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts apps/backend/handbook apps/backend/src/services/handbookService.ts apps/backend/src/routes/handbook.ts apps/backend/src/server.ts apps/backend/src/handbook.test.ts Dockerfile
git commit -m "feat(backend): built-in read-only Handbook with generated SDK reference"
```

---

### Task 8: MCP Handbook tools and Code-node guidance

**Files:**
- Modify: `apps/backend/src/routes/mcp.ts` (tool table near `get_wiki_page` ~line 797; `executeMcpTool` switch near `case 'get_wiki_page'` ~line 2567; Code-node paragraph in `create_or_update_workflow_draft` description ~line 361; descriptions of `create_custom_node_draft` ~190 and `update_custom_node_draft` ~246; server `instructions` ~line 2829)
- Test: `apps/backend/src/mcpHandbook.test.ts`

**Interfaces:**
- Consumes: `listHandbookPages`, `getHandbookPage` (Task 7).
- Produces MCP tools:
  - `list_handbook_pages` — input `{ group?: string }` → `{ items: HandbookPageSummary[] }`.
  - `get_handbook_page` — input `{ id: string }` (required) → `{ id, title, markdown }`; unknown id → throws `Error('Handbook page "<id>" not found. Valid ids: <comma-separated ids>')`.
- Guidance sentence (exact, appended to the four places listed above): `JavaScript Code nodes have a built-in \`sdk\` global (dates incl. Buddhist era/Excel serials, numbers, strings, arrays, objects); call get_handbook_page('sdk/overview') before writing Code nodes and prefer sdk.* over hand-written helpers. Python Code nodes do not have sdk yet.`

- [ ] **Step 1: Write failing tests (harness copied from `mcpContextOptimization.test.ts` `callMcp`)**

- `tools/list` includes `list_handbook_pages` and `get_handbook_page`.
- `get_handbook_page({ id: 'sdk/date' })` → markdown contains `parse(`.
- `get_handbook_page({ id: 'nope' })` → error text contains `Valid ids:` and `sdk/overview` (Review Focus 5).
- `list_handbook_pages({ group: 'Code SDK' })` → every item `group === 'Code SDK'`.
- `tools/list` description of `create_or_update_workflow_draft` contains `get_handbook_page('sdk/overview')`.

- [ ] **Step 2: Run — FAIL; implement; run — PASS**

Run: `npm run test --workspace=@api-ops/backend -- mcpHandbook`

- [ ] **Step 3: Commit**

```bash
git add apps/backend/src/routes/mcp.ts apps/backend/src/mcpHandbook.test.ts
git commit -m "feat(mcp): list/get Handbook pages and point Code-node authors to sdk"
```

---

### Task 9: Wiki page Built-in group + Handbook peek modal

**Files:**
- Modify: `apps/frontend/src/api/client.ts`, `apps/frontend/src/pages/WikiPage.tsx` (props ~line 121, `initialTarget` effect ~223, sidebar render, detail render ~1646), `apps/frontend/src/App.tsx` (`wikiInitialTarget` type ~793, peek modal state near `wikiPeekPageId` ~790, render near `WikiPeekModal` ~6746)
- Create: `apps/frontend/src/components/HandbookSidebarGroup.tsx`, `apps/frontend/src/components/HandbookPeekModal.tsx`

**Interfaces:**
- Consumes: `GET /api/handbook`, `GET /api/handbook/*`, types `HandbookPageSummary`, `HandbookPage` from `@api-ops/shared`.
- Produces:
  - `api.listHandbookPages(): Promise<HandbookPageSummary[]>`, `api.getHandbookPage(id: string): Promise<HandbookPage>` (follow the existing wiki client functions' fetch/auth style).
  - `<HandbookSidebarGroup pages selectedId searchQuery onSelect(id) />` — collapsible "Built-in" group (state in `localStorage` key `apiops.wiki.builtinCollapsed`), lock badge per item, filters by `searchQuery` on title/tags.
  - `WikiPage` `initialTarget?: { shelfId?: string; pageId?: string; handbookId?: string } | null`; when a Handbook page is selected, the detail pane renders `<MarkdownViewer content={page.markdown} />` with a "Built-in · read-only" header and **no** edit/verify/delete/revision controls; selecting a DB page clears the Handbook selection and vice versa.
  - `<HandbookPeekModal initialId onClose onOpenInWiki(id) />` — tabs for `sdk/overview` + each `sdk/<ns>` (from `listHandbookPages`, group `Code SDK`), body via `MarkdownViewer`, footer button "Open in Wiki".
  - App: `const [handbookPeekId, setHandbookPeekId] = useState<string | null>(null)`; `onOpenInWiki` → `setWikiInitialTarget({ handbookId: id }); setPageTab('wiki'); setHandbookPeekId(null)`.

- [ ] **Step 1: Implement client + components + WikiPage/App wiring**

- [ ] **Step 2: Typecheck and build**

Run: `npm run typecheck --workspace=@api-ops/frontend && npm run build --workspace=@api-ops/frontend`
Expected: 0 errors.

- [ ] **Step 3: Verify in the browser preview**

Start the app (`.claude/launch.json` entry for `npm run dev:all`; create it if missing with backend port 4000 / frontend Vite port). Check: Wiki tab shows "Built-in" above user shelves; `sdk/date` renders examples; search "date" filters it; no edit buttons on Handbook pages; user shelves still editable. Screenshot for the record.

- [ ] **Step 4: Commit**

```bash
git add apps/frontend/src
git commit -m "feat(frontend): Built-in Handbook group in Wiki and Handbook peek modal"
```

---

### Task 10: Code editor SDK autocomplete, hover docs and SDK button

**Files:**
- Create: `apps/frontend/src/lib/sdkCompletions.ts`
- Modify: `apps/frontend/src/components/SyntaxEditor.tsx` (new optional prop `hoverDocs`), `apps/frontend/src/components/CodeEditorModal.tsx` (`editorCompletions` ~line 230, `CODE_SNIPPETS` ~line 48, header buttons, new prop `onOpenHandbook?: (id: string) => void`), `apps/frontend/src/components/CodeNodePanels.tsx` (`completions` ~line 1113), `apps/frontend/src/App.tsx` (pass `onOpenHandbook={setHandbookPeekId}` where `CodeEditorModal` is rendered)

**Interfaces:**
- Consumes: `SDK_MANIFEST`, `SDK_NAMESPACES` from `@api-ops/shared`.
- Produces:
  - `buildSdkCompletions(): Completion[]` — one entry per namespace (`label: 'sdk.date'`, `type: 'namespace'`) and per function (`label: 'sdk.date.parse'`, `type: 'function'`, `detail: signature`, `info: description + '\n' + first example rendered as code`), memoized at module level.
  - `buildSdkHoverDocs(): Record<string, string>` keyed `sdk.<ns>.<fn>` → `signature\n\ndescription\n\nexample`.
  - `SyntaxEditor` prop `hoverDocs?: Record<string, string>`: when set, adds `hoverTooltip` that reads the `[\w.$]+` word under the cursor and shows the doc if the key exists.
  - Both editors append `buildSdkCompletions()` and pass `hoverDocs` **only when language is `javascript`**.
  - New snippet in `CODE_SNIPPETS` (JS): id `sdk-clean-dates`, title `Clean dates with sdk.date.parse`, code:
    ```js
    // แปลงวันที่ปน พ.ศ./Excel serial/dd/MM/yyyy ให้เป็น ISO
    const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
    return rows.map((r) => ({
      ...r,
      date: sdk.date.parse(r.date, { twoDigitYear: 'BE' }),
    }));
    ```
  - Header button "SDK" (JS only) → `onOpenHandbook?.('sdk/overview')`.

- [ ] **Step 1: Implement**

- [ ] **Step 2: Typecheck/build**

Run: `npm run typecheck --workspace=@api-ops/frontend && npm run build --workspace=@api-ops/frontend`

- [ ] **Step 3: Verify in the browser preview**

Open a Code node (JS): typing `sdk.da` suggests `sdk.date` / `sdk.date.parse` with signature; hovering `sdk.date.parse` shows docs; "SDK" button opens the peek modal; "Open in Wiki" lands on the Handbook page; Python node shows no `sdk` completions and no SDK button; run the new snippet with a bound `rows` input and confirm preview output dates are ISO.

- [ ] **Step 4: Commit**

```bash
git add apps/frontend/src
git commit -m "feat(frontend): sdk autocomplete, hover docs and SDK reference button in Code editor"
```

---

### Task 11: Documentation, ADR and full verification

**Files:**
- Create: `docs/wiki/concepts/code-sdk.md`
- Modify: `docs/wiki/index.md`, `docs/wiki/architecture/api-and-mcp-reference.md`, `docs/wiki/architecture/node-catalog.md`, `docs/wiki/decisions/adr-log.md`, `docs/wiki/log.md`, `AGENTS.md`, `llms.txt` (only if it enumerates wiki pages)

**Interfaces:** none (docs).

- [ ] **Step 1: Write docs**

- `code-sdk.md`: concept; authoring rule "add a function only via `defineSdkFn` in `packages/shared/src/codeSdk/`; examples are tests; never hand-edit generated Handbook pages"; loading mechanism (`@api-ops/shared/code-sdk` dynamic import, `globalThis.sdk`, unavailable Proxy); isolation rule; JS-only; date defaults (UTC, `twoDigitYear`).
- `api-and-mcp-reference.md`: `GET /api/handbook`, `GET /api/handbook/*`, MCP `list_handbook_pages`, `get_handbook_page`.
- `node-catalog.md`: Code node gains the `sdk` global (JS).
- `adr-log.md`: ADR "Code SDK loaded by dynamic import of shared dist" with the benchmark medians from Task 6; alternatives (esbuild string bundle, vendoring dayjs/lodash) and why rejected.
- `log.md`: dated 2026-12-06 entry following the file's existing format.
- `AGENTS.md`: under Engineering Conventions add "6. **Code SDK:** add functions only via `defineSdkFn` in `packages/shared/src/codeSdk/`; examples are executed as tests and generate the Handbook/autocomplete/MCP reference." Update the MCP tool count in the overview to the number returned by `tools/list`.

- [ ] **Step 2: Full verification**

Run: `npm run build && npm run typecheck && npm run test`
Expected: 0 errors, all tests pass.

- [ ] **Step 3: Docker smoke test**

Run: `docker compose up -d --build`, then:
- `curl -s http://localhost:4000/api/health` → healthy
- `curl -s http://localhost:4000/api/handbook` → contains `sdk/overview` (proves the `handbook/` COPY)
- `/mcp` `tools/list` (with the configured Bearer token) → includes `get_handbook_page`
- In the UI at `http://localhost:4000`, run a JS Code node returning `sdk.date.parse('01/12/2568')` → `'2025-12-01'` (proves `dist/codeSdk` resolves inside the container)

- [ ] **Step 4: Commit**

```bash
git add docs AGENTS.md llms.txt
git commit -m "docs: Code SDK concept, Handbook routes/MCP tools, ADR and AGENTS rule"
```
