export type SdkNamespace = 'str' | 'num' | 'to' | 'date' | 'arr' | 'obj';
export type SdkLanguage = 'javascript' | 'python';

export interface SdkExample {
  /** Arguments, JSON-serializable (doubles as a Python parity vector). */
  call: unknown[];
  /** Expected result, compared with deep equality. Exactly one of returns / returnsMatch. */
  returns?: unknown;
  /** Regex source for non-deterministic results (e.g. date.now). */
  returnsMatch?: string;
  /** Shown in docs, e.g. "Buddhist-era year". */
  note?: string;
}

export interface SdkFnDef {
  ns: SdkNamespace;
  name: string;
  /** Human/agent-readable, e.g. "parse(value, opts?) → string | null". */
  signature: string;
  description: string;
  examples: SdkExample[];
  /** Default ['javascript']. */
  languages?: SdkLanguage[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fn: (...args: any[]) => unknown;
}

export type SdkManifestEntry = Omit<SdkFnDef, 'fn' | 'languages'> & { languages: SdkLanguage[] };

/** Declares one SDK function. Runtime, docs, autocomplete, MCP and tests all derive from it. */
export function defineSdkFn<T extends SdkFnDef>(def: T): T {
  return def;
}
