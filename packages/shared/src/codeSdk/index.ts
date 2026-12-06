/**
 * Code SDK entry point. Loaded by the Code node sandbox via `@api-ops/shared/code-sdk`,
 * so this folder must only import from inside `codeSdk/` (plus `import type`).
 */
import type { SdkFnDef, SdkManifestEntry, SdkNamespace } from './define.js';
import { STR_DEFS } from './str.js';
import { NUM_DEFS } from './num.js';
import { TO_DEFS } from './to.js';
import { DATE_DEFS } from './date.js';
import { ARR_DEFS } from './arr.js';
import { OBJ_DEFS } from './obj.js';

export type { SdkExample, SdkFnDef, SdkLanguage, SdkManifestEntry, SdkNamespace } from './define.js';
export { SDK_DEFAULT_TZ } from './date.js';

export const SDK_VERSION = '1.0.0';

export const SDK_NAMESPACES: readonly SdkNamespace[] = Object.freeze([
  'str',
  'num',
  'to',
  'date',
  'arr',
  'obj',
] as const);

export const SDK_DEFS: SdkFnDef[] = [
  ...STR_DEFS,
  ...NUM_DEFS,
  ...TO_DEFS,
  ...DATE_DEFS,
  ...ARR_DEFS,
  ...OBJ_DEFS,
];

{
  const seen = new Set<string>();
  for (const def of SDK_DEFS) {
    const id = `${def.ns}.${def.name}`;
    if (seen.has(id)) throw new Error(`Duplicate Code SDK function: ${id}`);
    seen.add(id);
  }
}

export const SDK_MANIFEST: SdkManifestEntry[] = SDK_DEFS.map((def) => ({
  ns: def.ns,
  name: def.name,
  signature: def.signature,
  description: def.description,
  examples: def.examples,
  languages: def.languages ?? ['javascript'],
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SdkFn = (...args: any[]) => any;
export type CodeSdk = Readonly<Record<SdkNamespace, Readonly<Record<string, SdkFn>>>> & {
  readonly version: string;
};

/** Builds a fresh, deep-frozen `sdk` object from the definitions. */
export function createSdk(): CodeSdk {
  const out: Record<string, unknown> = {};
  for (const ns of SDK_NAMESPACES) {
    const fns: Record<string, SdkFn> = {};
    for (const def of SDK_DEFS) {
      if (def.ns === ns) fns[def.name] = def.fn as SdkFn;
    }
    out[ns] = Object.freeze(fns);
  }
  out.version = SDK_VERSION;
  return Object.freeze(out) as CodeSdk;
}
