import { existsSync, readFileSync } from 'node:fs';
import {
  SDK_DEFAULT_TZ,
  SDK_MANIFEST,
  SDK_NAMESPACES,
  SDK_VERSION,
  type HandbookPage,
  type HandbookPageSummary,
  type SdkManifestEntry,
  type SdkNamespace,
} from '@api-ops/shared';

/**
 * Built-in, read-only Handbook: Markdown guides in `apps/backend/handbook/` plus SDK reference
 * pages generated from `SDK_MANIFEST`. Never stored in SQLite, never part of wiki sync/export.
 * Resolved relative to this module so both `tsx src/` and `node dist/` find the same folder.
 */
export const HANDBOOK_DIR_URL = new URL('../../handbook/', import.meta.url);

export const SDK_GROUP = 'Code SDK';

const NAMESPACE_TITLES: Record<SdkNamespace, string> = {
  str: 'Strings',
  num: 'Numbers',
  to: 'Type casts',
  date: 'Dates & times',
  arr: 'Arrays',
  obj: 'Objects',
};

interface HandbookIndexFile {
  groups: Array<{
    name: string;
    pages: Array<{ id: string; file: string; order?: number; tags?: string[] }>;
  }>;
}

// ---------- JS-literal rendering for examples ----------

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

function jsLiteral(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'string') {
    return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/[\u00A0\u200B\u202F]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)}'`;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(jsLiteral).join(', ')}]`;
  if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    return `{ ${entries.map(([k, val]) => `${IDENT_RE.test(k) ? k : jsLiteral(k)}: ${jsLiteral(val)}`).join(', ')} }`;
  }
  return String(v);
}

function renderExampleLine(entry: SdkManifestEntry, ex: SdkManifestEntry['examples'][number]): string {
  const call = `sdk.${entry.ns}.${entry.name}(${ex.call.map(jsLiteral).join(', ')})`;
  const result = ex.returnsMatch !== undefined ? `matches /${ex.returnsMatch}/` : jsLiteral(ex.returns);
  return `${call} // → ${result}${ex.note ? ` (${ex.note})` : ''}`;
}

function renderFunction(entry: SdkManifestEntry): string {
  const langs = entry.languages.map((l) => (l === 'javascript' ? 'JavaScript' : 'Python')).join(', ');
  return [
    `### sdk.${entry.ns}.${entry.name}`,
    '',
    `\`${entry.signature}\` · ${langs}`,
    '',
    entry.description,
    '',
    '```js',
    ...entry.examples.map((ex) => renderExampleLine(entry, ex)),
    '```',
  ].join('\n');
}

/** Renders `<!-- sdk:date.parse -->` style directives; null for unknown functions. */
export function renderSdkDirective(id: string): string | null {
  const entry = SDK_MANIFEST.find((e) => `${e.ns}.${e.name}` === id.trim());
  return entry ? renderFunction(entry) : null;
}

function oneLineSdkSummary(description: string): string {
  const clean = description.replace(/\s+/g, ' ').trim();
  // Take first sentence (do not split on abbreviations like "incl.", "e.g.", or Thai "น.")
  const sentence = clean.split(/(?<!\bincl)(?<!\be\.g)(?<!น)\.\s+/)[0].replace(/\.$/, '');
  const noParens =
    sentence.length > 48
      ? sentence.replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()
      : sentence;
  const candidate = noParens.length <= 48 ? noParens : noParens.split(/;\s+/)[0];
  if (candidate.length <= 48) return candidate;
  const cut = candidate.slice(0, 47);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 24 ? cut.slice(0, sp) : cut).replace(/[,:(\s-]+$/, '')}…`;
}

// ---------- Generated SDK pages ----------

function generatedSdkPages(): HandbookPage[] {
  const overview: HandbookPage = {
    id: 'sdk/overview',
    group: SDK_GROUP,
    title: 'Code SDK Overview',
    tags: ['sdk', 'code', 'javascript'],
    order: 0,
    generated: true,
    markdown: [
      '# Code SDK Overview',
      '',
      `JavaScript Code nodes have a built-in \`sdk\` global (version ${SDK_VERSION}) with helpers for cleaning strings, parsing numbers, casting values, reading messy dates and reshaping arrays/objects. No import is needed: write \`sdk.date.parse(value)\`. For a single-page summary of all ${SDK_MANIFEST.length} signatures, read \`sdk/cheatsheet\`.`,
      '',
      '## Rules',
      '',
      '- **JavaScript-only** in this version. Python Code nodes raise `RuntimeError: sdk is JavaScript-only` when they touch `sdk`.',
      '- Functions never throw on bad data: anything that cannot be parsed returns `null` (never `undefined`). Only programming mistakes, like passing a number as an `arr.*` key, throw `TypeError`.',
      `- Dates default to the **${SDK_DEFAULT_TZ}** timezone, the same as the \`{{x | date}}\` pipe. Pass \`{ tz: 'Asia/Bangkok' }\` (or \`'+07:00'\`) for Thai local time.`,
      "- Two-digit years (`1/12/68`) return `null` unless you say how to read them: `{ twoDigitYear: 'BE' }` (68 → 2568 → 2025) or `{ twoDigitYear: 'CE' }` (68 → 1968, 25 → 2025).",
      '- Four-digit years ≥ 2400 are read as Buddhist era (2568 → 2025). Excel serials (45992 or "45992") are dates.',
      '- A variable you declare yourself named `sdk` simply hides the global.',
      '',
      '## Namespaces',
      '',
      ...SDK_NAMESPACES.map((ns) => {
        const names = SDK_MANIFEST.filter((e) => e.ns === ns).map((e) => `\`${e.name}\``);
        return `- **sdk.${ns}** (${NAMESPACE_TITLES[ns]}): ${names.join(', ')}. See \`sdk/${ns}\`.`;
      }),
      '',
      '## Example',
      '',
      '```js',
      'const rows = Array.isArray(inputs.rows) ? inputs.rows : [];',
      'return rows.map((r) => ({',
      '  ...r,',
      '  name: sdk.str.clean(r.name),',
      '  phone: sdk.str.normalizePhoneTH(r.phone),',
      '  amount: sdk.num.parse(r.amount),',
      "  date: sdk.date.parse(r.date, { twoDigitYear: 'BE' }),",
      '}));',
      '```',
    ].join('\n'),
  };

  const cheatsheetLines: string[] = [
    '# Code SDK Cheatsheet',
    '',
    `JS-only \`sdk\` (v${SDK_VERSION}, ${SDK_MANIFEST.length} fns); bad data returns \`null\`. Dates default to ${SDK_DEFAULT_TZ}; years ≥2400 = BE (−543); 2-digit years need \`{ twoDigitYear: 'BE'|'CE' }\`; Excel serials & Thai digits/฿/บาท supported. Examples: \`sdk/<ns>\`.`,
  ];
  for (const ns of SDK_NAMESPACES) {
    cheatsheetLines.push('', `## sdk.${ns}`);
    for (const e of SDK_MANIFEST.filter((entry) => entry.ns === ns)) {
      cheatsheetLines.push(`- \`${e.signature}\` — ${oneLineSdkSummary(e.description)}`);
    }
  }

  const cheatsheet: HandbookPage = {
    id: 'sdk/cheatsheet',
    group: SDK_GROUP,
    title: 'Code SDK Cheatsheet',
    tags: ['sdk', 'cheatsheet', 'code', 'javascript'],
    order: 1,
    generated: true,
    markdown: cheatsheetLines.join('\n'),
  };

  const nsPages = SDK_NAMESPACES.map<HandbookPage>((ns, i) => ({
    id: `sdk/${ns}`,
    group: SDK_GROUP,
    title: `sdk.${ns}: ${NAMESPACE_TITLES[ns]}`,
    tags: ['sdk', ns],
    order: i + 2,
    generated: true,
    markdown: [
      `# sdk.${ns}: ${NAMESPACE_TITLES[ns]}`,
      '',
      'Generated from the SDK definitions; every example below runs as a test.',
      '',
      ...SDK_MANIFEST.filter((e) => e.ns === ns).flatMap((e) => [renderFunction(e), '']),
    ].join('\n'),
  }));

  return [overview, cheatsheet, ...nsPages];
}

// ---------- Markdown pages ----------

const DIRECTIVE_RE = /<!--\s*sdk:([\w.]+)\s*-->/g;

function expandDirectives(markdown: string, pageId: string, strict: boolean): string {
  return markdown.replace(DIRECTIVE_RE, (whole, id: string) => {
    const rendered = renderSdkDirective(id);
    if (rendered !== null) return rendered;
    const msg = `Handbook page "${pageId}" references unknown SDK function "${id}"`;
    if (strict) throw new Error(msg);
    console.warn(`[handbook] ${msg}; leaving the directive as text.`);
    return whole;
  });
}

function titleFromMarkdown(markdown: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(markdown);
  return m ? m[1].trim() : fallback;
}

function markdownPages(dir: URL, strict: boolean): HandbookPage[] {
  const indexUrl = new URL('_index.json', dir);
  let index: HandbookIndexFile;
  try {
    index = JSON.parse(readFileSync(indexUrl, 'utf8')) as HandbookIndexFile;
    if (!index || !Array.isArray(index.groups)) throw new Error('missing "groups" array');
  } catch (err) {
    const msg = `Could not read ${indexUrl.href}: ${err instanceof Error ? err.message : String(err)}`;
    if (strict) throw new Error(msg);
    console.error(`[handbook] ${msg}; serving generated SDK pages only.`);
    return [];
  }

  const pages: HandbookPage[] = [];
  for (const group of index.groups) {
    for (const entry of group.pages ?? []) {
      const fileUrl = new URL(entry.file, dir);
      if (!existsSync(fileUrl)) {
        const msg = `Handbook file missing: ${entry.file}`;
        if (strict) throw new Error(msg);
        console.error(`[handbook] ${msg}`);
        continue;
      }
      const raw = readFileSync(fileUrl, 'utf8').replace(/\r\n/g, '\n');
      pages.push({
        id: entry.id,
        group: group.name,
        title: titleFromMarkdown(raw, entry.id),
        tags: entry.tags ?? [],
        order: entry.order ?? 0,
        generated: false,
        markdown: expandDirectives(raw, entry.id, strict),
      });
    }
  }
  return pages;
}

/** Loads all pages (generated + Markdown). `strict` turns warnings into errors (tests). */
export function loadHandbook(opts: { strict?: boolean; dir?: URL } = {}): HandbookPage[] {
  const strict = opts.strict ?? false;
  const md = markdownPages(opts.dir ?? HANDBOOK_DIR_URL, strict);
  const all = [...generatedSdkPages(), ...md];
  const groupOrder = [SDK_GROUP, ...new Set(md.map((p) => p.group))];
  return all.sort(
    (a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || a.order - b.order || a.id.localeCompare(b.id)
  );
}

let cache: HandbookPage[] | null = null;

function pages(): HandbookPage[] {
  if (!cache) cache = loadHandbook({ strict: false });
  return cache;
}

export function resetHandbookCache(): void {
  cache = null;
}

export function listHandbookPages(): HandbookPageSummary[] {
  return pages().map(({ markdown: _markdown, ...summary }) => summary);
}

export function getHandbookPage(id: string): HandbookPage | null {
  return pages().find((p) => p.id === id) ?? null;
}
