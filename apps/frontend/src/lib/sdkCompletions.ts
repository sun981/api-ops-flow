import type { Completion } from '@codemirror/autocomplete';
import { SDK_MANIFEST, SDK_NAMESPACES, type SdkManifestEntry } from '@api-ops/shared';

const NAMESPACE_INFO: Record<string, string> = {
  str: 'Strings: clean, isBlank, normalizePhoneTH, normalizeEmail, splitName',
  num: 'Numbers: parse (Thai digits, commas, ฿), round, isNumeric',
  to: 'Type casts: string, number, bool, array, json',
  date: 'Dates: Buddhist era, Excel serials, mixed formats, timezones (default UTC)',
  arr: 'Arrays: groupBy, keyBy, chunk, uniqBy, sortBy, sum, compact, diffBy, where',
  obj: 'Objects: get, set, pick, omit, rename, compact',
};

function literal(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return JSON.stringify(v);
}

function firstExample(e: SdkManifestEntry): string {
  const ex = e.examples[0];
  if (!ex) return '';
  const call = `sdk.${e.ns}.${e.name}(${ex.call.map(literal).join(', ')})`;
  const result = ex.returnsMatch !== undefined ? `matches /${ex.returnsMatch}/` : literal(ex.returns);
  return `${call} // → ${result}`;
}

let completionsCache: Completion[] | null = null;
let hoverCache: Record<string, string> | null = null;

/** `sdk.*` completions for JavaScript Code editors, built once from the shared SDK manifest. */
export function buildSdkCompletions(): Completion[] {
  if (completionsCache) return completionsCache;
  const out: Completion[] = [
    { label: 'sdk', type: 'namespace', detail: 'Built-in Code SDK', info: 'Helpers for strings, numbers, dates, arrays and objects. JavaScript only.' },
  ];
  for (const ns of SDK_NAMESPACES) {
    out.push({ label: `sdk.${ns}`, type: 'namespace', detail: 'Code SDK', info: NAMESPACE_INFO[ns] });
  }
  for (const e of SDK_MANIFEST) {
    if (!e.languages.includes('javascript')) continue;
    out.push({
      label: `sdk.${e.ns}.${e.name}`,
      type: 'function',
      detail: e.signature,
      info: `${e.description}\n${firstExample(e)}`,
    });
  }
  completionsCache = out;
  return out;
}

/** Hover docs keyed `sdk.<ns>.<fn>` (and `sdk.<ns>`). */
export function buildSdkHoverDocs(): Record<string, string> {
  if (hoverCache) return hoverCache;
  const out: Record<string, string> = {};
  for (const ns of SDK_NAMESPACES) out[`sdk.${ns}`] = `sdk.${ns}\n\n${NAMESPACE_INFO[ns] ?? ''}`;
  for (const e of SDK_MANIFEST) {
    out[`sdk.${e.ns}.${e.name}`] = `${e.signature}\n\n${e.description}\n\n${firstExample(e)}`;
  }
  hoverCache = out;
  return out;
}
