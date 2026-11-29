import fs from 'node:fs';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import {
  sanitizeWikiHeaders,
  WikiHttpMethodSchema,
  WikiPageTypeSchema,
  WikiSourceSchema,
  ProjectColorSchema,
  type ProjectColor,
  type WikiHeaderSpec,
  type WikiHttpMethod,
  type WikiPage,
  type WikiPageType,
  type WikiQueryParamSpec,
  type WikiShelf,
  type WikiSource,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { appSettings, connections, wikiPages, wikiShelves } from '../db/schema.js';
import { createZipBuffer } from './excelService.js';
import {
  createWikiPage,
  createWikiShelf,
  getWikiPageById,
  listWikiShelves,
  updateWikiPage,
  updateWikiShelf,
} from './wikiService.js';

const SETTING_ENABLED_KEY = 'wiki_md_sync_enabled';
const SETTING_DIR_KEY = 'wiki_md_sync_dir';
const SETTING_LAST_SYNCED_KEY = 'wiki_md_last_synced_at';
const MANIFEST_FILE = '.wiki-sync-manifest.json';

export interface WikiMdSyncSettings {
  enabled: boolean;
  dirPath: string;
  resolvedDir: string;
  exists: boolean;
  fileCount: number;
  lastSyncedAt: string | null;
}

export interface WikiMdPullResult {
  createdShelves: number;
  updatedShelves: number;
  createdPages: number;
  updatedPages: number;
  unchangedPages: number;
  errors: string[];
}

function getWorkspaceRootFromDataDir(dataDir: string): string | null {
  const resolved = path.resolve(dataDir);
  if (path.basename(resolved).toLowerCase() === 'data') {
    const parent = path.dirname(resolved);
    if (fs.existsSync(path.join(parent, 'package.json'))) {
      return parent;
    }
  }
  return null;
}

function getDefaultWikiMdDir(dataDir: string): string {
  const envDir = process.env.WIKI_MD_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  const workspaceRoot = getWorkspaceRootFromDataDir(dataDir);
  if (workspaceRoot) {
    return path.join(workspaceRoot, 'wiki-kb');
  }
  return path.join(path.resolve(dataDir), 'wiki-kb');
}

export function validateWikiMdDirPath(rawInput: string, dataDir: string): string {
  const trimmed = rawInput.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) {
    return getDefaultWikiMdDir(dataDir);
  }
  const base = getWorkspaceRootFromDataDir(dataDir) ?? path.resolve(dataDir);
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(base, trimmed);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error('Cannot use a bare filesystem root as the Wiki Markdown sync directory');
  }
  if (resolved.toLowerCase() === path.resolve(dataDir).toLowerCase()) {
    throw new Error('Wiki Markdown directory must be a dedicated subfolder, not the root data directory');
  }
  const lower = resolved.toLowerCase();
  if (
    lower.startsWith('c:\\windows') ||
    lower === '/etc' ||
    lower.startsWith('/etc/') ||
    lower === '/usr' ||
    lower.startsWith('/usr/')
  ) {
    throw new Error('System directories are not allowed for Wiki Markdown sync');
  }
  return resolved;
}

async function getSetting(ctx: DbContext, key: string): Promise<string | null> {
  const row = await ctx.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  return row ? row.value : null;
}

async function setSetting(ctx: DbContext, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  const existing = await ctx.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  if (existing) {
    await ctx.db
      .update(appSettings)
      .set({ value, updatedAt: now })
      .where(eq(appSettings.key, key))
      .run();
  } else {
    await ctx.db.insert(appSettings).values({ key, value, updatedAt: now }).run();
  }
}

function countMarkdownFiles(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const walk = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) count++;
    }
  };
  try {
    walk(dir);
  } catch {
    return 0;
  }
  return count;
}

export async function getWikiMdSyncSettings(ctx: DbContext): Promise<WikiMdSyncSettings> {
  const [enabledVal, dirVal, lastSyncedAt] = await Promise.all([
    getSetting(ctx, SETTING_ENABLED_KEY),
    getSetting(ctx, SETTING_DIR_KEY),
    getSetting(ctx, SETTING_LAST_SYNCED_KEY),
  ]);

  const enabled = enabledVal === null ? true : enabledVal === 'true';
  const dirPath = dirVal ?? '';
  const resolvedDir = dirPath
    ? validateWikiMdDirPath(dirPath, ctx.dataDir)
    : getDefaultWikiMdDir(ctx.dataDir);
  const exists = fs.existsSync(resolvedDir);
  const fileCount = exists ? countMarkdownFiles(resolvedDir) : 0;

  return {
    enabled,
    dirPath: dirPath || (getWorkspaceRootFromDataDir(ctx.dataDir) ? 'wiki-kb' : resolvedDir),
    resolvedDir,
    exists,
    fileCount,
    lastSyncedAt,
  };
}

export async function updateWikiMdSyncSettings(
  ctx: DbContext,
  input: { enabled?: boolean; dirPath?: string }
): Promise<WikiMdSyncSettings> {
  if (input.dirPath !== undefined) {
    const trimmed = input.dirPath.trim();
    if (trimmed) {
      validateWikiMdDirPath(trimmed, ctx.dataDir);
    }
    await setSetting(ctx, SETTING_DIR_KEY, trimmed);
  }
  if (input.enabled !== undefined) {
    await setSetting(ctx, SETTING_ENABLED_KEY, input.enabled ? 'true' : 'false');
  }
  const settings = await getWikiMdSyncSettings(ctx);
  if (settings.enabled) {
    await mirrorWikiToDisk(ctx);
    return getWikiMdSyncSettings(ctx);
  }
  return settings;
}

function slugifyFileSegment(input: string, fallback = 'page'): string {
  const clean = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9ก-๙]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

function yamlStr(val: string | null | undefined): string {
  return JSON.stringify(String(val ?? ''));
}

function escapeMdCell(val: string): string {
  return String(val ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function unescapeMdCell(val: string): string {
  return val
    .trim()
    .replace(/^`(.*)`$/, '$1')
    .replace(/\\\|/g, '|')
    .replace(/\\\\/g, '\\')
    .trim();
}

export function serializeShelfToMarkdown(shelf: WikiShelf): string {
  const lines = [
    '---',
    `id: ${yamlStr(shelf.id)}`,
    `name: ${yamlStr(shelf.name)}`,
    `slug: ${yamlStr(shelf.slug)}`,
    `color: ${yamlStr(shelf.color)}`,
    `icon: ${yamlStr(shelf.icon)}`,
    `connectionName: ${yamlStr(shelf.connectionName ?? '')}`,
    `description: ${yamlStr(shelf.description)}`,
    `updatedAt: ${yamlStr(shelf.updatedAt)}`,
    '---',
    '',
    `# ${shelf.name}`,
    '',
  ];
  if (shelf.description) {
    lines.push(`> ${shelf.description}`, '');
  }
  if (shelf.overviewNotes) {
    lines.push('## Overview Notes', '', shelf.overviewNotes.trim(), '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function serializePageToMarkdown(page: WikiPage, shelfName: string): string {
  const cleanHeaders = sanitizeWikiHeaders(page.requiredHeaders).headers;
  const lines: string[] = [
    '---',
    `id: ${yamlStr(page.id)}`,
    `shelf: ${yamlStr(shelfName)}`,
    `title: ${yamlStr(page.title)}`,
    `section: ${yamlStr(page.section)}`,
    `pageType: ${yamlStr(page.pageType)}`,
    `source: ${yamlStr(page.source)}`,
    `httpMethod: ${yamlStr(page.httpMethod ?? '')}`,
    `path: ${yamlStr(page.path)}`,
  ];

  if (page.tags.length > 0) {
    lines.push('tags:');
    for (const t of page.tags) {
      lines.push(`  - ${yamlStr(t)}`);
    }
  } else {
    lines.push('tags: []');
  }

  lines.push(
    `verificationStatus: ${yamlStr(page.verificationStatus)}`,
    `lastVerifiedAt: ${yamlStr(page.lastVerifiedAt ?? '')}`,
    `createdBy: ${yamlStr(page.createdBy)}`,
    `updatedBy: ${yamlStr(page.updatedBy)}`,
    `updatedAt: ${yamlStr(page.updatedAt)}`,
    '---',
    '',
    `# ${page.title}`,
    ''
  );

  if (page.pageType === 'endpoint') {
    lines.push(
      `> **\`${page.httpMethod ?? 'GET'}\`** \`${page.path || '/'}\` · Source: \`${page.source}\` · Status: \`${page.verificationStatus}\``,
      ''
    );
  } else {
    lines.push(`> Guide · Source: \`${page.source}\` · Status: \`${page.verificationStatus}\``, '');
  }

  if (page.content.trim()) {
    lines.push('## Notes & Gotchas', '', page.content.trim(), '');
  }

  if (cleanHeaders.length > 0) {
    lines.push(
      '## Headers',
      '',
      '| Key | Required | Sample | Description |',
      '| :--- | :---: | :--- | :--- |'
    );
    for (const h of cleanHeaders) {
      lines.push(
        `| \`${escapeMdCell(h.key)}\` | ${h.required ? 'yes' : 'no'} | \`${escapeMdCell(h.sampleValue)}\` | ${escapeMdCell(h.description)} |`
      );
    }
    lines.push('');
  }

  if (page.queryParams.length > 0) {
    lines.push(
      '## Query Parameters',
      '',
      '| Key | Type | Required | Sample | Description |',
      '| :--- | :--- | :---: | :--- | :--- |'
    );
    for (const q of page.queryParams) {
      lines.push(
        `| \`${escapeMdCell(q.key)}\` | ${escapeMdCell(q.type)} | ${q.required ? 'yes' : 'no'} | \`${escapeMdCell(q.sampleValue)}\` | ${escapeMdCell(q.description)} |`
      );
    }
    lines.push('');
  }

  if (page.requestSampleJson.trim()) {
    lines.push('## Request Sample JSON', '', '```json', page.requestSampleJson.trim(), '```', '');
  }

  if (page.responseSampleJson.trim()) {
    lines.push('## Response Sample JSON', '', '```json', page.responseSampleJson.trim(), '```', '');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export async function buildWikiMarkdownFiles(
  ctx: DbContext,
  shelfId?: string
): Promise<Array<{ relPath: string; content: string }>> {
  const allShelves = await listWikiShelves(ctx);
  const targetShelves = shelfId ? allShelves.filter((s) => s.id === shelfId) : allShelves;
  const pageRows = await ctx.db
    .select()
    .from(wikiPages)
    .orderBy(asc(wikiPages.section), asc(wikiPages.title))
    .all();

  const files: Array<{ relPath: string; content: string }> = [];
  const indexLines: string[] = [
    '# API Wiki — Knowledge Bookshelf Index',
    '',
    '> Auto-generated secret-safe Markdown mirror from **API Ops Flow** (`data/api-ops.db`). Safe to open in VS Code / Obsidian or commit to Git.',
    '',
  ];

  for (const shelf of targetShelves) {
    const shelfDir = slugifyFileSegment(shelf.slug || shelf.name, shelf.id);
    files.push({
      relPath: `${shelfDir}/_shelf.md`,
      content: serializeShelfToMarkdown(shelf),
    });

    const shelfPages = pageRows.filter((p) => p.shelfId === shelf.id);
    indexLines.push(`## ${shelf.name} (${shelfPages.length})`);
    if (shelf.description) indexLines.push(`${shelf.description}`);
    indexLines.push(`- Shelf Overview: [\`${shelfDir}/_shelf.md\`](./${shelfDir}/_shelf.md)`, '');

    if (shelfPages.length > 0) {
      indexLines.push(
        '| Section | Method | Title | Path | Source | Status |',
        '| :--- | :--- | :--- | :--- | :--- | :--- |'
      );
    }

    const usedPaths = new Set<string>();
    for (const row of shelfPages) {
      const full = await getWikiPageById(ctx, row.id);
      if (!full) continue;
      const sectionSlug = full.section.trim() ? slugifyFileSegment(full.section, 'general') : '';
      let baseSlug = slugifyFileSegment(full.title, full.id);
      let relPath = sectionSlug
        ? `${shelfDir}/${sectionSlug}/${baseSlug}.md`
        : `${shelfDir}/${baseSlug}.md`;
      if (usedPaths.has(relPath.toLowerCase())) {
        baseSlug = `${baseSlug}-${full.id.slice(-4).toLowerCase()}`;
        relPath = sectionSlug
          ? `${shelfDir}/${sectionSlug}/${baseSlug}.md`
          : `${shelfDir}/${baseSlug}.md`;
      }
      usedPaths.add(relPath.toLowerCase());

      files.push({
        relPath,
        content: serializePageToMarkdown(full, shelf.name),
      });

      const methodCell = full.pageType === 'guide' ? 'GUIDE' : (full.httpMethod ?? 'GET');
      indexLines.push(
        `| ${escapeMdCell(full.section || 'General')} | \`${methodCell}\` | [${escapeMdCell(full.title)}](./${relPath}) | \`${escapeMdCell(full.path || '-')}\` | \`${full.source}\` | \`${full.verificationStatus}\` |`
      );
    }
    indexLines.push('');
  }

  files.unshift({
    relPath: 'INDEX.md',
    content: `${indexLines.join('\n').trimEnd()}\n`,
  });

  return files;
}

function pruneEmptyDirs(dir: string, stopAt: string): void {
  let cur = path.resolve(dir);
  const root = path.resolve(stopAt);
  while (cur !== root && cur.startsWith(root)) {
    try {
      if (fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

export async function mirrorWikiToDisk(ctx: DbContext): Promise<{
  resolvedDir: string;
  writtenCount: number;
  removedCount: number;
}> {
  const settings = await getWikiMdSyncSettings(ctx);
  const resolvedDir = settings.resolvedDir;
  fs.mkdirSync(resolvedDir, { recursive: true });

  const files = await buildWikiMarkdownFiles(ctx);
  const nextSet = new Set(files.map((f) => f.relPath));

  // Remove previously managed files that no longer exist in DB
  const manifestPath = path.join(resolvedDir, MANIFEST_FILE);
  let prevManaged: string[] = [];
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { files?: string[] };
      if (Array.isArray(parsed.files)) prevManaged = parsed.files;
    } catch {
      // ignore corrupted manifest
    }
  }

  let removedCount = 0;
  for (const oldRel of prevManaged) {
    if (!nextSet.has(oldRel)) {
      const full = path.resolve(resolvedDir, oldRel);
      if (full.startsWith(resolvedDir) && fs.existsSync(full)) {
        try {
          fs.unlinkSync(full);
          pruneEmptyDirs(path.dirname(full), resolvedDir);
          removedCount++;
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  for (const f of files) {
    const full = path.resolve(resolvedDir, f.relPath);
    if (!full.startsWith(resolvedDir)) continue;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, f.content, 'utf8');
  }

  const now = new Date().toISOString();
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ syncedAt: now, files: files.map((f) => f.relPath) }, null, 2),
    'utf8'
  );
  await setSetting(ctx, SETTING_LAST_SYNCED_KEY, now);

  return { resolvedDir, writtenCount: files.length, removedCount };
}

export async function triggerAutoMirrorIfEnabled(ctx: DbContext): Promise<void> {
  try {
    const settings = await getWikiMdSyncSettings(ctx);
    if (!settings.enabled) return;
    await mirrorWikiToDisk(ctx);
  } catch {
    // Never fail a primary SQLite write if disk mirror has a permission issue
  }
}

export async function exportWikiMarkdownZip(
  ctx: DbContext,
  shelfId?: string
): Promise<Buffer> {
  const files = await buildWikiMarkdownFiles(ctx, shelfId);
  return createZipBuffer(
    files.map((f) => ({
      name: f.relPath,
      data: Buffer.from(f.content, 'utf8'),
    }))
  );
}

// ---- Markdown Frontmatter & Structured Sections Parser (for Pull from .md) ----

function parseYamlScalar(raw: string): string {
  const t = raw.trim();
  if (!t || t === 'null' || t === '~') return '';
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    if (t.startsWith('"')) {
      try {
        return String(JSON.parse(t));
      } catch {
        return t.slice(1, -1);
      }
    }
    return t.slice(1, -1);
  }
  return t;
}

export function parseFrontmatter(rawMd: string): {
  meta: Record<string, string | string[]>;
  body: string;
} {
  const normalized = rawMd.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  const altEndIdx = endIdx < 0 && normalized.endsWith('\n---') ? normalized.length - 4 : endIdx;
  if (altEndIdx < 0) {
    return { meta: {}, body: normalized };
  }

  const yamlText = normalized.slice(4, altEndIdx);
  const body = normalized.slice(altEndIdx + 5);
  const meta: Record<string, string | string[]> = {};
  let currentListKey: string | null = null;

  for (const line of yamlText.split('\n')) {
    const listMatch = line.match(/^\s+-\s+(.+)$/);
    if (listMatch && currentListKey) {
      const arr = Array.isArray(meta[currentListKey]) ? (meta[currentListKey] as string[]) : [];
      arr.push(parseYamlScalar(listMatch[1]));
      meta[currentListKey] = arr;
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const valRaw = kvMatch[2].trim();
    if (valRaw === '') {
      meta[key] = [];
      currentListKey = key;
    } else if (valRaw === '[]') {
      meta[key] = [];
      currentListKey = null;
    } else if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
      meta[key] = valRaw
        .slice(1, -1)
        .split(',')
        .map((s) => parseYamlScalar(s))
        .filter(Boolean);
      currentListKey = null;
    } else {
      meta[key] = parseYamlScalar(valRaw);
      currentListKey = null;
    }
  }

  return { meta, body };
}

const RESERVED_MD_SECTIONS = new Set([
  'overview notes',
  'notes & gotchas',
  'headers',
  'query parameters',
  'request sample json',
  'response sample json',
]);

function splitTopLevelSections(body: string): {
  preamble: string;
  sections: Map<string, string>;
} {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const preambleLines: string[] = [];
  const sections = new Map<string, string[]>();
  let currentHeading: string | null = null;
  let inFence = false;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
    }
    const h2 = !inFence ? line.match(/^##\s+(.+)$/) : null;
    if (h2 && RESERVED_MD_SECTIONS.has(h2[1].trim().toLowerCase())) {
      currentHeading = h2[1].trim().toLowerCase();
      if (!sections.has(currentHeading)) sections.set(currentHeading, []);
      continue;
    }
    if (currentHeading === null) {
      preambleLines.push(line);
    } else {
      sections.get(currentHeading)!.push(line);
    }
  }

  const out = new Map<string, string>();
  for (const [k, v] of sections.entries()) {
    out.set(k, v.join('\n').trim());
  }
  return { preamble: preambleLines.join('\n').trim(), sections: out };
}

function parseMdTableRows(sectionBody: string): string[][] {
  const rows: string[][] = [];
  for (const line of sectionBody.split('\n')) {
    const t = line.trim();
    if (!t.includes('|')) continue;
    if (/^\|?[\s:-]+\|[\s|:-]+$/.test(t)) continue;
    const cells = t
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map(unescapeMdCell);
    rows.push(cells);
  }
  // Drop header row if present
  return rows.length > 1 ? rows.slice(1) : [];
}

function extractFirstCodeBlock(sectionBody: string): string {
  const match = sectionBody.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
  return match ? match[1].trim() : sectionBody.trim();
}

export interface ParsedWikiMarkdownPage {
  id?: string;
  shelfName?: string;
  title: string;
  section: string;
  pageType: WikiPageType;
  source: WikiSource;
  httpMethod: WikiHttpMethod | null;
  path: string;
  tags: string[];
  requiredHeaders: WikiHeaderSpec[];
  queryParams: WikiQueryParamSpec[];
  requestSampleJson: string;
  responseSampleJson: string;
  content: string;
}

export function parseWikiPageMarkdown(
  rawMd: string,
  fallback: { title: string; section?: string }
): ParsedWikiMarkdownPage {
  const { meta, body } = parseFrontmatter(rawMd);
  const { preamble, sections } = splitTopLevelSections(body);

  const metaStr = (k: string) => (typeof meta[k] === 'string' ? (meta[k] as string) : '');
  const metaArr = (k: string) =>
    Array.isArray(meta[k])
      ? (meta[k] as string[])
      : typeof meta[k] === 'string' && meta[k]
        ? (meta[k] as string).split(',').map((s) => s.trim()).filter(Boolean)
        : [];

  const h1Match = preamble.match(/^#\s+(.+)$/m);
  const title = metaStr('title') || h1Match?.[1]?.trim() || fallback.title;
  const section = metaStr('section') || fallback.section || '';

  const rawPageType = WikiPageTypeSchema.safeParse(metaStr('pageType'));
  const rawMethodStr = metaStr('httpMethod').toUpperCase();
  const rawMethod = rawMethodStr ? WikiHttpMethodSchema.safeParse(rawMethodStr) : null;
  const rawPath = metaStr('path');

  const pageType: WikiPageType = rawPageType.success
    ? rawPageType.data
    : rawPath || rawMethod?.success
      ? 'endpoint'
      : 'guide';

  const rawSource = WikiSourceSchema.safeParse(metaStr('source'));
  const source: WikiSource = rawSource.success ? rawSource.data : 'official_docs';

  const headersSec = sections.get('headers') ?? '';
  const rawHeaders: WikiHeaderSpec[] = parseMdTableRows(headersSec)
    .filter((r) => r[0])
    .map((r) => ({
      key: r[0],
      required: r[1]?.toLowerCase() === 'yes' || r[1]?.toLowerCase() === 'true',
      description: r[3] ?? '',
      sampleValue: r[2] ?? '',
    }));
  const requiredHeaders = sanitizeWikiHeaders(rawHeaders).headers;

  const querySec = sections.get('query parameters') ?? '';
  const queryParams: WikiQueryParamSpec[] = parseMdTableRows(querySec)
    .filter((r) => r[0])
    .map((r) => {
      const t = (r[1] ?? 'string').toLowerCase();
      const validType: WikiQueryParamSpec['type'] = ['string', 'number', 'boolean', 'array', 'json'].includes(t)
        ? (t as WikiQueryParamSpec['type'])
        : 'string';
      return {
        key: r[0],
        required: r[2]?.toLowerCase() === 'yes' || r[2]?.toLowerCase() === 'true',
        type: validType,
        description: r[4] ?? '',
        sampleValue: r[3] ?? '',
      };
    });

  const reqSec = sections.get('request sample json') ?? '';
  const resSec = sections.get('response sample json') ?? '';
  const requestSampleJson = reqSec ? extractFirstCodeBlock(reqSec) : '';
  const responseSampleJson = resSec ? extractFirstCodeBlock(resSec) : '';

  const knownStructuredKeys = new Set([
    'notes & gotchas',
    'headers',
    'query parameters',
    'request sample json',
    'response sample json',
  ]);
  const hasKnownStructured = Array.from(sections.keys()).some((k) => knownStructuredKeys.has(k));

  let content = '';
  if (sections.has('notes & gotchas')) {
    content = sections.get('notes & gotchas') ?? '';
  } else if (!hasKnownStructured) {
    // Hand-written Markdown file without our structured headings: keep full body (minus leading H1 if same as title)
    content = body.replace(/^#\s+.+\n+/, '').trim();
  }

  return {
    id: metaStr('id') || undefined,
    shelfName: metaStr('shelf') || undefined,
    title,
    section,
    pageType,
    source,
    httpMethod: pageType === 'endpoint' ? (rawMethod?.success ? rawMethod.data : 'GET') : null,
    path: pageType === 'endpoint' ? rawPath : '',
    tags: metaArr('tags'),
    requiredHeaders,
    queryParams,
    requestSampleJson,
    responseSampleJson,
    content,
  };
}

function normalizeHeadersForCompare(list: WikiHeaderSpec[]) {
  return list.map((h) => ({
    key: h.key.trim(),
    required: Boolean(h.required),
    description: String(h.description ?? '').trim(),
    sampleValue: String(h.sampleValue ?? '').trim(),
  }));
}

function normalizeQueryParamsForCompare(list: WikiQueryParamSpec[]) {
  return list.map((q) => ({
    key: q.key.trim(),
    required: Boolean(q.required),
    type: q.type ?? 'string',
    description: String(q.description ?? '').trim(),
    sampleValue: String(q.sampleValue ?? '').trim(),
  }));
}

function pageMatchesParsed(existing: WikiPage, parsed: ParsedWikiMarkdownPage): boolean {
  return (
    existing.title === parsed.title &&
    existing.section === parsed.section &&
    existing.pageType === parsed.pageType &&
    existing.source === parsed.source &&
    (existing.httpMethod ?? null) === (parsed.httpMethod ?? null) &&
    existing.path === parsed.path &&
    existing.content.trim() === parsed.content.trim() &&
    existing.requestSampleJson.trim() === parsed.requestSampleJson.trim() &&
    existing.responseSampleJson.trim() === parsed.responseSampleJson.trim() &&
    JSON.stringify(existing.tags) === JSON.stringify(parsed.tags) &&
    JSON.stringify(normalizeHeadersForCompare(existing.requiredHeaders)) ===
      JSON.stringify(normalizeHeadersForCompare(parsed.requiredHeaders)) &&
    JSON.stringify(normalizeQueryParamsForCompare(existing.queryParams)) ===
      JSON.stringify(normalizeQueryParamsForCompare(parsed.queryParams))
  );
}

export async function pullWikiFromDisk(
  ctx: DbContext,
  actor = 'markdown-sync'
): Promise<WikiMdPullResult> {
  const settings = await getWikiMdSyncSettings(ctx);
  const rootDir = settings.resolvedDir;
  if (!fs.existsSync(rootDir)) {
    throw new Error(`Wiki Markdown folder does not exist: ${rootDir}`);
  }

  const result: WikiMdPullResult = {
    createdShelves: 0,
    updatedShelves: 0,
    createdPages: 0,
    updatedPages: 0,
    unchangedPages: 0,
    errors: [],
  };

  const [existingShelves, connRows] = await Promise.all([
    listWikiShelves(ctx),
    ctx.db.select({ id: connections.id, name: connections.name }).from(connections).all(),
  ]);

  const shelfDirs = fs
    .readdirSync(rootDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'));

  for (const dirEntry of shelfDirs) {
    const shelfFolder = path.join(rootDir, dirEntry.name);
    const shelfMetaFile = path.join(shelfFolder, '_shelf.md');

    let shelfIdMeta = '';
    let shelfName = dirEntry.name
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    let shelfDesc = '';
    let shelfColor: ProjectColor = 'indigo';
    let shelfConnName = '';
    let shelfOverview = '';

    if (fs.existsSync(shelfMetaFile)) {
      try {
        const raw = fs.readFileSync(shelfMetaFile, 'utf8');
        const { meta, body } = parseFrontmatter(raw);
        const { sections } = splitTopLevelSections(body);
        if (typeof meta.id === 'string' && meta.id) shelfIdMeta = meta.id;
        if (typeof meta.name === 'string' && meta.name.trim()) shelfName = meta.name.trim();
        if (typeof meta.description === 'string') shelfDesc = meta.description;
        if (typeof meta.color === 'string') {
          const parsedCol = ProjectColorSchema.safeParse(meta.color);
          if (parsedCol.success) shelfColor = parsedCol.data;
        }
        if (typeof meta.connectionName === 'string') shelfConnName = meta.connectionName.trim();
        if (sections.has('overview notes')) {
          shelfOverview = sections.get('overview notes') ?? '';
        }
      } catch (err) {
        result.errors.push(`${dirEntry.name}/_shelf.md: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let targetShelf =
      (shelfIdMeta ? existingShelves.find((s) => s.id === shelfIdMeta) : undefined) ??
      existingShelves.find(
        (s) =>
          s.name.trim().toLowerCase() === shelfName.trim().toLowerCase() ||
          s.slug.toLowerCase() === dirEntry.name.toLowerCase()
      );

    const matchedConn = shelfConnName
      ? connRows.find((c) => c.name.trim().toLowerCase() === shelfConnName.toLowerCase())
      : undefined;

    if (!targetShelf) {
      targetShelf = await createWikiShelf(ctx, {
        name: shelfName,
        description: shelfDesc,
        color: shelfColor,
        connectionId: matchedConn?.id ?? null,
        overviewNotes: shelfOverview,
        createdBy: actor,
      });
      existingShelves.push(targetShelf);
      result.createdShelves++;
    } else if (
      fs.existsSync(shelfMetaFile) &&
      (targetShelf.description !== shelfDesc ||
        targetShelf.overviewNotes.trim() !== shelfOverview.trim() ||
        targetShelf.color !== shelfColor)
    ) {
      const updated = await updateWikiShelf(ctx, targetShelf.id, {
        description: shelfDesc,
        color: shelfColor,
        overviewNotes: shelfOverview,
      });
      if (updated) targetShelf = updated;
      result.updatedShelves++;
    }

    // Walk all .md files inside shelf folder (excluding _shelf.md)
    const mdFiles: Array<{ fullPath: string; relInShelf: string; inferredSection: string }> = [];
    const walkShelf = (cur: string, relPrefix: string) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          walkShelf(full, relPrefix ? `${relPrefix}/${entry.name}` : entry.name);
        } else if (
          entry.isFile() &&
          entry.name.toLowerCase().endsWith('.md') &&
          entry.name.toLowerCase() !== '_shelf.md'
        ) {
          mdFiles.push({
            fullPath: full,
            relInShelf: relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
            inferredSection: relPrefix
              ? relPrefix
                  .split('/')[0]
                  .replace(/[-_]+/g, ' ')
                  .replace(/\b\w/g, (c) => c.toUpperCase())
              : '',
          });
        }
      }
    };
    walkShelf(shelfFolder, '');

    const existingShelfPageRows = await ctx.db
      .select()
      .from(wikiPages)
      .where(eq(wikiPages.shelfId, targetShelf.id))
      .all();

    for (const fileInfo of mdFiles) {
      try {
        const raw = fs.readFileSync(fileInfo.fullPath, 'utf8');
        const fallbackTitle = path
          .basename(fileInfo.fullPath, '.md')
          .replace(/[-_]+/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
        const parsed = parseWikiPageMarkdown(raw, {
          title: fallbackTitle,
          section: fileInfo.inferredSection,
        });

        const matchedRow =
          (parsed.id ? existingShelfPageRows.find((r) => r.id === parsed.id) : undefined) ??
          existingShelfPageRows.find(
            (r) => r.title.trim().toLowerCase() === parsed.title.trim().toLowerCase()
          );

        if (matchedRow) {
          const fullExisting = await getWikiPageById(ctx, matchedRow.id);
          if (fullExisting && pageMatchesParsed(fullExisting, parsed)) {
            result.unchangedPages++;
          } else {
            await updateWikiPage(ctx, matchedRow.id, {
              title: parsed.title,
              section: parsed.section,
              pageType: parsed.pageType,
              source: parsed.source,
              httpMethod: parsed.httpMethod,
              path: parsed.path,
              queryParams: parsed.queryParams,
              requiredHeaders: parsed.requiredHeaders,
              requestSampleJson: parsed.requestSampleJson,
              responseSampleJson: parsed.responseSampleJson,
              tags: parsed.tags,
              content: parsed.content,
              changeSummary: `Synced from Markdown file (${dirEntry.name}/${fileInfo.relInShelf})`,
              actor,
              actorType: 'human',
            });
            result.updatedPages++;
          }
        } else {
          await createWikiPage(ctx, {
            shelfId: targetShelf.id,
            title: parsed.title,
            section: parsed.section,
            pageType: parsed.pageType,
            source: parsed.source,
            httpMethod: parsed.httpMethod,
            path: parsed.path,
            queryParams: parsed.queryParams,
            requiredHeaders: parsed.requiredHeaders,
            requestSampleJson: parsed.requestSampleJson,
            responseSampleJson: parsed.responseSampleJson,
            tags: parsed.tags,
            content: parsed.content,
            actor,
            actorType: 'human',
          });
          result.createdPages++;
        }
      } catch (err) {
        result.errors.push(
          `${dirEntry.name}/${fileInfo.relInShelf}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // Re-mirror so newly created pages get their canonical IDs in frontmatter & INDEX.md updates
  if (settings.enabled && (result.createdPages > 0 || result.createdShelves > 0 || result.updatedPages > 0)) {
    await mirrorWikiToDisk(ctx);
  }

  return result;
}
