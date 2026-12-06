# Code SDK Recipes

Worked examples for common clean-up jobs in JavaScript Code nodes. Each block under a recipe is the live SDK reference for the function it uses.

## Dates that arrive in mixed formats

Sheets exported from different systems often mix `01/12/2568` (Buddhist era), Excel serial numbers like `45992`, and ISO text. `sdk.date.parse` reads all of them and returns `YYYY-MM-DD`, or `null` when it cannot be sure.

```js
const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
return rows.map((r) => ({
  ...r,
  // '1/12/68' is ambiguous; say that two-digit years are Buddhist era
  date: sdk.date.parse(r.date, { twoDigitYear: 'BE' }),
}));
```

Two-digit years return `null` unless you pass `twoDigitYear: 'BE'` or `'CE'`. Guessing wrong would silently shift dates by decades.

<!-- sdk:date.parse -->

## Showing Bangkok local time

Dates default to UTC. Pass the timezone when you need Thai local time, and use `BBBB` for a Buddhist-era year.

```js
return { printed: sdk.date.format(inputs.createdAt, 'DD/MM/BBBB HH:mm', 'Asia/Bangkok') };
```

<!-- sdk:date.format -->

## Cleaning Thai phone numbers

```js
const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
return rows
  .map((r) => ({ ...r, phone: sdk.str.normalizePhoneTH(r.phone) }))
  .filter((r) => r.phone !== null);
```

<!-- sdk:str.normalizePhoneTH -->

## Diffing two sheets

Compare yesterday's export with today's by a key. Keys are compared as trimmed text, so `"007"` and `"007 "` match and leading zeros are kept.

```js
const { added, removed, same } = sdk.arr.diffBy(inputs.yesterday, inputs.today, 'customerId');
const changed = same.filter(({ prev, next }) => prev.status !== next.status);
return { added, removed, changed: changed.map((p) => p.next) };
```

<!-- sdk:arr.diffBy -->

## Filtering with If-node rules

`sdk.arr.where` uses the same operators and comparison rules as the If node, so a rule you tested there behaves the same in code.

```js
return sdk.arr.where(inputs.rows, [
  { field: 'status', operator: 'eq', value: 'active' },
  { field: 'amount', operator: 'in_range', value: '1..10,000' },
]);
```

<!-- sdk:arr.where -->
