import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createSdk, SDK_DEFS, SDK_MANIFEST, SDK_NAMESPACES, SDK_VERSION } from './index.js';

const sdk = createSdk();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (ns: string, name: string, args: unknown[]) => (sdk as any)[ns][name](...args);

describe.each(SDK_DEFS.map((d) => [`${d.ns}.${d.name}`, d] as const))('%s', (_id, def) => {
  it.each(def.examples.map((e, i) => [i, e] as const))('example %i', (_i, ex) => {
    const out = call(def.ns, def.name, structuredClone(ex.call));
    if (ex.returnsMatch !== undefined) expect(String(out)).toMatch(new RegExp(ex.returnsMatch));
    else expect(out).toEqual(ex.returns);
    expect(out).not.toBeUndefined();
  });
});

describe('sdk framework', () => {
  it('every def has ≥1 example and exactly one of returns/returnsMatch', () => {
    for (const def of SDK_DEFS) {
      expect(def.examples.length, `${def.ns}.${def.name}`).toBeGreaterThan(0);
      for (const ex of def.examples) {
        const hasReturns = Object.prototype.hasOwnProperty.call(ex, 'returns');
        const hasMatch = ex.returnsMatch !== undefined;
        expect(hasReturns !== hasMatch, `${def.ns}.${def.name} ${JSON.stringify(ex.call)}`).toBe(true);
      }
    }
  });

  it('manifest keys equal runtime keys', () => {
    const manifestKeys = SDK_MANIFEST.map((e) => `${e.ns}.${e.name}`).sort();
    const runtimeKeys = SDK_NAMESPACES.flatMap((ns) =>
      Object.keys((sdk as unknown as Record<string, Record<string, unknown>>)[ns]).map((n) => `${ns}.${n}`)
    ).sort();
    expect(runtimeKeys).toEqual(manifestKeys);
    expect(SDK_MANIFEST.every((e) => !('fn' in e))).toBe(true);
    expect(SDK_MANIFEST.every((e) => e.languages.length > 0)).toBe(true);
  });

  it('sdk is frozen and versioned', () => {
    expect(Object.isFrozen(sdk)).toBe(true);
    expect(Object.isFrozen(sdk.str)).toBe(true);
    expect(sdk.version).toBe(SDK_VERSION);
    expect(SDK_VERSION).toBe('1.0.0');
    expect([...SDK_NAMESPACES]).toEqual(['str', 'num', 'to', 'date', 'arr', 'obj']);
  });

  it('obj.set leaves its input untouched', () => {
    const o = { a: { b: 1 } };
    expect(sdk.obj.set(o, 'a.b', 2)).toEqual({ a: { b: 2 } });
    expect(o.a.b).toBe(1);
  });

  it('num.parse handles NBSP / narrow NBSP / thin-space thousands separators', () => {
    expect(sdk.num.parse('1 200')).toBe(1200);
    expect(sdk.num.parse('1 200')).toBe(1200);
    expect(sdk.num.parse('1 200')).toBe(1200);
    expect(sdk.num.parse('Infinity')).toBeNull();
  });

  it('codeSdk dist imports stay inside codeSdk', (ctx) => {
    const here = dirname(fileURLToPath(import.meta.url));
    const distDir = resolve(here, '../../dist/codeSdk');
    if (!existsSync(distDir)) {
      ctx.skip('dist/codeSdk missing — run the shared build first');
      return;
    }
    const files: string[] = [];
    const walk = (d: string) => {
      for (const ent of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (p.endsWith('.js')) files.push(p);
      }
    };
    walk(distDir);
    expect(files.length).toBeGreaterThan(0);
    const specRe = /(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(specRe)) {
        const spec = m[1];
        expect(spec.startsWith('./') || spec.startsWith('../'), `${file}: ${spec}`).toBe(true);
        const target = resolve(dirname(file), spec);
        expect(target.startsWith(distDir + sep), `${file}: ${spec}`).toBe(true);
      }
    }
  });
});
