# Code Node: Getting Started

A Code node runs your JavaScript (Node.js) or Python 3 in an isolated child process and passes what you `return` to the next node.

## Inputs

Declare inputs in the node's **Inputs** panel and bind each one to an expression such as `{{excel_1.rows}}` or `{{loop.item.email}}`. Inside the code they arrive already resolved:

```js
// JavaScript
const rows = Array.isArray(inputs.rows) ? inputs.rows : [];
return { count: rows.length, firstEmail: inputs.email };
```

```python
# Python
rows = inputs.get("rows") or []
return {"count": len(rows), "firstEmail": inputs.get("email")}
```

Values keep their type: text stays text (leading zeros such as `"00127"` are preserved), numbers stay numbers, arrays and objects stay structured.

## Returning values

Return plain JSON-friendly data: an object, an array, a string, a number, a boolean or `null`. There is no `{ json: ... }` wrapper. What you return becomes this node's output, so the next node can reference it as `{{code_1.field}}`.

## All items vs per item

- **All items** (`all_items`) runs your code once. Use it to aggregate, group, diff or reshape a whole list.
- **Per item** (`per_item`) runs your code once per incoming item, with `item`, `index` and `originalRow` available. Returning `null`/`undefined` for an item drops it from the output.

Older scripts may also read the legacy globals `items`, `rows`, `nodes`, `context` and `params`. New code should prefer `inputs`.

## The `sdk` global

JavaScript Code nodes have a built-in `sdk` with tested helpers for messy business data: Thai/Buddhist-era and Excel-serial dates, numbers with commas or `฿`, Thai phone numbers, grouping and diffing lists, and more.

```js
return sdk.date.parse('01/12/2568'); // → '2025-12-01'
```

`sdk` is JavaScript-only for now. Read the Handbook page `sdk/overview` for the rules and `code-node/sdk-recipes` for worked examples. Prefer `sdk.*` over hand-written helpers.

## Sandbox limits

- Timeout: 10 seconds by default, at most 60 seconds. Stopping the run kills the process.
- Output is capped at 15 MB.
- The process gets no host secrets in its environment (no `APP_SECRET_KEY`, no connection headers). Call APIs with an HTTP Request node, not from code.
