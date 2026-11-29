import { asc, desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  maskWikiHeaderSampleValue,
  sanitizeWikiHeaders,
  WikiPageRevisionSnapshotSchema,
  type ProjectColor,
  type WikiExportBundle,
  type WikiExportShelf,
  type WikiHeaderSpec,
  type WikiHttpMethod,
  type WikiPage,
  type WikiPageRevision,
  type WikiPageRevisionSnapshot,
  type WikiPageSummary,
  type WikiPageType,
  type WikiQueryParamSpec,
  type WikiShelf,
  type WikiSource,
  type WikiVerificationStatus,
  type WikiWorkflowUsage,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { connections, wikiPageRevisions, wikiPages, wikiShelves, workflows } from '../db/schema.js';

function slugifyName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `shelf-${nanoid(6).toLowerCase()}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeQueryParams(params: WikiQueryParamSpec[]): WikiQueryParamSpec[] {
  return params
    .filter((p) => p.key && p.key.trim().length > 0)
    .map((p) => {
      const masked = maskWikiHeaderSampleValue(p.key.trim(), p.sampleValue ?? '');
      return {
        key: p.key.trim(),
        required: Boolean(p.required),
        type: p.type ?? 'string',
        description: String(p.description ?? ''),
        sampleValue: masked.value,
      };
    });
}

function sanitizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = String(t ?? '').trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean.slice(0, 48));
    }
  }
  return out;
}

function normalizePathForMatch(rawPath: string): string {
  const clean = String(rawPath ?? '')
    .trim()
    .split('?')[0]
    .replace(/\/+$/, '');
  if (!clean) return '';
  return clean.startsWith('/') ? clean : `/${clean}`;
}

function buildPageSummaryText(row: typeof wikiPages.$inferSelect): string {
  const plain = String(row.content ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= 160) return plain;
  return `${plain.slice(0, 157)}...`;
}

function rowToWikiPage(
  row: typeof wikiPages.$inferSelect,
  extras?: {
    shelfName?: string;
    revisionCount?: number;
    usages?: WikiWorkflowUsage[];
  }
): WikiPage {
  return {
    id: row.id,
    shelfId: row.shelfId,
    shelfName: extras?.shelfName,
    title: row.title,
    section: row.section || '',
    pageType: (row.pageType || 'endpoint') as WikiPageType,
    source: (row.source || 'official_docs') as WikiSource,
    httpMethod: (row.httpMethod as WikiHttpMethod | null) ?? null,
    path: row.path || '',
    queryParams: safeJsonParse<WikiQueryParamSpec[]>(row.queryParamsJson, []),
    requiredHeaders: safeJsonParse<WikiHeaderSpec[]>(row.requiredHeadersJson, []),
    requestSampleJson: row.requestSampleJson || '',
    responseSampleJson: row.responseSampleJson || '',
    tags: safeJsonParse<string[]>(row.tagsJson, []),
    content: row.content || '',
    verificationStatus: (row.verificationStatus || 'verified') as WikiVerificationStatus,
    lastVerifiedAt: row.lastVerifiedAt ?? null,
    verifiedBy: row.verifiedBy ?? null,
    createdBy: row.createdBy || 'human',
    updatedBy: row.updatedBy || 'human',
    revisionCount: extras?.revisionCount,
    usages: extras?.usages,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowToWikiPageSummary(
  row: typeof wikiPages.$inferSelect,
  shelfName?: string
): WikiPageSummary {
  return {
    id: row.id,
    shelfId: row.shelfId,
    shelfName,
    title: row.title,
    section: row.section || '',
    pageType: (row.pageType || 'endpoint') as WikiPageType,
    source: (row.source || 'official_docs') as WikiSource,
    httpMethod: (row.httpMethod as WikiHttpMethod | null) ?? null,
    path: row.path || '',
    tags: safeJsonParse<string[]>(row.tagsJson, []),
    summary: buildPageSummaryText(row),
    verificationStatus: (row.verificationStatus || 'verified') as WikiVerificationStatus,
    lastVerifiedAt: row.lastVerifiedAt ?? null,
    createdBy: row.createdBy || 'human',
    updatedBy: row.updatedBy || 'human',
    updatedAt: row.updatedAt,
  };
}

function pageToRevisionSnapshot(page: WikiPage): WikiPageRevisionSnapshot {
  return {
    title: page.title,
    section: page.section,
    pageType: page.pageType,
    source: page.source,
    httpMethod: page.httpMethod ?? null,
    path: page.path,
    queryParams: page.queryParams,
    requiredHeaders: page.requiredHeaders,
    requestSampleJson: page.requestSampleJson,
    responseSampleJson: page.responseSampleJson,
    tags: page.tags,
    content: page.content,
  };
}

export async function listWikiShelves(ctx: DbContext): Promise<WikiShelf[]> {
  const [shelfRows, pageRows, connRows] = await Promise.all([
    ctx.db.select().from(wikiShelves).orderBy(asc(wikiShelves.name)).all(),
    ctx.db
      .select({
        shelfId: wikiPages.shelfId,
        verificationStatus: wikiPages.verificationStatus,
      })
      .from(wikiPages)
      .all(),
    ctx.db.select({ id: connections.id, name: connections.name }).from(connections).all(),
  ]);

  const connNameById = new Map(connRows.map((c) => [c.id, c.name]));
  const totalByShelf = new Map<string, number>();
  const unverifiedByShelf = new Map<string, number>();

  for (const p of pageRows) {
    totalByShelf.set(p.shelfId, (totalByShelf.get(p.shelfId) ?? 0) + 1);
    if (p.verificationStatus !== 'verified') {
      unverifiedByShelf.set(p.shelfId, (unverifiedByShelf.get(p.shelfId) ?? 0) + 1);
    }
  }

  return shelfRows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    color: (row.color || 'indigo') as ProjectColor,
    icon: row.icon || 'book',
    connectionId: row.connectionId ?? null,
    connectionName: row.connectionId ? (connNameById.get(row.connectionId) ?? null) : null,
    overviewNotes: row.overviewNotes || '',
    pageCount: totalByShelf.get(row.id) ?? 0,
    unverifiedCount: unverifiedByShelf.get(row.id) ?? 0,
    createdBy: row.createdBy || 'human',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export async function getWikiShelfById(ctx: DbContext, id: string): Promise<WikiShelf | null> {
  const shelves = await listWikiShelves(ctx);
  return shelves.find((s) => s.id === id) ?? null;
}

export interface CreateWikiShelfInput {
  name: string;
  description?: string;
  color?: ProjectColor;
  icon?: string;
  connectionId?: string | null;
  overviewNotes?: string;
  createdBy?: string;
}

export async function createWikiShelf(
  ctx: DbContext,
  input: CreateWikiShelfInput
): Promise<WikiShelf> {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('Shelf name is required');
  }

  const all = await ctx.db.select({ id: wikiShelves.id, name: wikiShelves.name }).from(wikiShelves).all();
  if (all.some((s) => s.name.trim().toLowerCase() === trimmedName.toLowerCase())) {
    throw new Error(`Wiki shelf "${trimmedName}" already exists`);
  }

  let validConnId: string | null = null;
  if (input.connectionId) {
    const conn = await ctx.db
      .select({ id: connections.id })
      .from(connections)
      .where(eq(connections.id, input.connectionId))
      .get();
    if (!conn) {
      throw new Error(`Connection "${input.connectionId}" not found`);
    }
    validConnId = conn.id;
  }

  const now = new Date().toISOString();
  const id = `wshelf_${nanoid(10)}`;
  const slug = slugifyName(trimmedName);

  await ctx.db
    .insert(wikiShelves)
    .values({
      id,
      name: trimmedName,
      slug,
      description: String(input.description ?? '').trim(),
      color: input.color ?? 'indigo',
      icon: input.icon ?? 'book',
      connectionId: validConnId,
      overviewNotes: String(input.overviewNotes ?? ''),
      createdBy: input.createdBy ?? 'human',
      createdAt: now,
      updatedAt: now,
    })
    .run();

  return (await getWikiShelfById(ctx, id))!;
}

export interface UpdateWikiShelfInput {
  name?: string;
  description?: string;
  color?: ProjectColor;
  icon?: string;
  connectionId?: string | null;
  overviewNotes?: string;
}

export async function updateWikiShelf(
  ctx: DbContext,
  id: string,
  input: UpdateWikiShelfInput
): Promise<WikiShelf | null> {
  const existing = await ctx.db.select().from(wikiShelves).where(eq(wikiShelves.id, id)).get();
  if (!existing) return null;

  let nextName = existing.name;
  let nextSlug = existing.slug;
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) throw new Error('Shelf name cannot be empty');
    const all = await ctx.db
      .select({ id: wikiShelves.id, name: wikiShelves.name })
      .from(wikiShelves)
      .all();
    if (all.some((s) => s.id !== id && s.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Wiki shelf "${trimmed}" already exists`);
    }
    nextName = trimmed;
    nextSlug = slugifyName(trimmed);
  }

  let nextConnId = existing.connectionId;
  if (input.connectionId !== undefined) {
    if (!input.connectionId) {
      nextConnId = null;
    } else {
      const conn = await ctx.db
        .select({ id: connections.id })
        .from(connections)
        .where(eq(connections.id, input.connectionId))
        .get();
      if (!conn) throw new Error(`Connection "${input.connectionId}" not found`);
      nextConnId = conn.id;
    }
  }

  const now = new Date().toISOString();
  await ctx.db
    .update(wikiShelves)
    .set({
      name: nextName,
      slug: nextSlug,
      description: input.description !== undefined ? String(input.description).trim() : existing.description,
      color: input.color ?? existing.color,
      icon: input.icon ?? existing.icon,
      connectionId: nextConnId,
      overviewNotes: input.overviewNotes !== undefined ? String(input.overviewNotes) : existing.overviewNotes,
      updatedAt: now,
    })
    .where(eq(wikiShelves.id, id))
    .run();

  return getWikiShelfById(ctx, id);
}

export async function deleteWikiShelf(ctx: DbContext, id: string): Promise<boolean> {
  const existing = await ctx.db.select({ id: wikiShelves.id }).from(wikiShelves).where(eq(wikiShelves.id, id)).get();
  if (!existing) return false;
  await ctx.db.delete(wikiShelves).where(eq(wikiShelves.id, id)).run();
  return true;
}

export interface SearchWikiPagesFilter {
  shelfId?: string;
  section?: string;
  pageType?: WikiPageType;
  source?: WikiSource;
  verificationStatus?: WikiVerificationStatus;
  method?: WikiHttpMethod;
  tag?: string;
  query?: string;
  limit?: number;
}

export async function searchWikiPages(
  ctx: DbContext,
  filter: SearchWikiPagesFilter = {}
): Promise<WikiPageSummary[]> {
  const [pageRows, shelfRows] = await Promise.all([
    ctx.db.select().from(wikiPages).orderBy(asc(wikiPages.section), desc(wikiPages.updatedAt)).all(),
    ctx.db.select({ id: wikiShelves.id, name: wikiShelves.name }).from(wikiShelves).all(),
  ]);

  const shelfNameById = new Map(shelfRows.map((s) => [s.id, s.name]));
  const q = filter.query?.trim().toLowerCase() ?? '';
  const tagFilter = filter.tag?.trim().toLowerCase() ?? '';
  const sectionFilter = filter.section?.trim().toLowerCase() ?? '';

  let filtered = pageRows.filter((row) => {
    if (filter.shelfId && row.shelfId !== filter.shelfId) return false;
    if (filter.pageType && row.pageType !== filter.pageType) return false;
    if (filter.source && row.source !== filter.source) return false;
    if (filter.verificationStatus && row.verificationStatus !== filter.verificationStatus) return false;
    if (filter.method && (row.httpMethod ?? '').toUpperCase() !== filter.method.toUpperCase()) return false;
    if (sectionFilter && (row.section ?? '').trim().toLowerCase() !== sectionFilter) return false;

    const tags = safeJsonParse<string[]>(row.tagsJson, []);
    if (tagFilter && !tags.some((t) => t.toLowerCase() === tagFilter)) return false;

    if (q) {
      const haystack = [
        row.title,
        row.section,
        row.path,
        row.httpMethod ?? '',
        tags.join(' '),
        row.content,
        shelfNameById.get(row.shelfId) ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  if (filter.limit && filter.limit > 0) {
    filtered = filtered.slice(0, filter.limit);
  }

  return filtered.map((row) => rowToWikiPageSummary(row, shelfNameById.get(row.shelfId)));
}

export async function findWorkflowUsagesForWikiPage(
  ctx: DbContext,
  pageId: string,
  pageMethod?: string | null,
  pagePath?: string
): Promise<WikiWorkflowUsage[]> {
  const allWorkflows = await ctx.db
    .select({ id: workflows.id, name: workflows.name, graphJson: workflows.graphJson })
    .from(workflows)
    .all();

  const normalizedPagePath = normalizePathForMatch(pagePath ?? '');
  const upperMethod = pageMethod ? pageMethod.toUpperCase() : '';
  const usages: WikiWorkflowUsage[] = [];

  for (const wf of allWorkflows) {
    const graph = safeJsonParse<WorkflowGraph>(wf.graphJson, { nodes: [], edges: [] });
    for (const node of graph.nodes ?? []) {
      if (node.type !== 'http_request') continue;
      const cfg = (node.data?.config ?? {}) as {
        wikiPageId?: string;
        method?: string;
        path?: string;
      };
      if (cfg.wikiPageId === pageId) {
        usages.push({
          workflowId: wf.id,
          workflowName: wf.name,
          nodeId: node.id,
          nodeLabel: node.data?.label || node.id,
          matchType: 'linked',
        });
      } else if (
        normalizedPagePath &&
        normalizePathForMatch(cfg.path ?? '') === normalizedPagePath &&
        (!upperMethod || String(cfg.method ?? '').toUpperCase() === upperMethod)
      ) {
        usages.push({
          workflowId: wf.id,
          workflowName: wf.name,
          nodeId: node.id,
          nodeLabel: node.data?.label || node.id,
          matchType: 'path_match',
        });
      }
    }
  }

  return usages;
}

export async function getWikiPageById(
  ctx: DbContext,
  id: string,
  options?: { includeUsages?: boolean }
): Promise<WikiPage | null> {
  const row = await ctx.db.select().from(wikiPages).where(eq(wikiPages.id, id)).get();
  if (!row) return null;

  const [shelf, revisions] = await Promise.all([
    ctx.db
      .select({ name: wikiShelves.name })
      .from(wikiShelves)
      .where(eq(wikiShelves.id, row.shelfId))
      .get(),
    ctx.db
      .select({ id: wikiPageRevisions.id })
      .from(wikiPageRevisions)
      .where(eq(wikiPageRevisions.pageId, id))
      .all(),
  ]);

  const usages = options?.includeUsages
    ? await findWorkflowUsagesForWikiPage(ctx, row.id, row.httpMethod, row.path)
    : undefined;

  return rowToWikiPage(row, {
    shelfName: shelf?.name,
    revisionCount: revisions.length,
    usages,
  });
}

async function createPageRevisionSnapshot(
  ctx: DbContext,
  page: WikiPage,
  changeSummary: string,
  author: string,
  authorType: 'human' | 'agent'
): Promise<void> {
  const existingRevs = await ctx.db
    .select({ revisionNumber: wikiPageRevisions.revisionNumber })
    .from(wikiPageRevisions)
    .where(eq(wikiPageRevisions.pageId, page.id))
    .orderBy(desc(wikiPageRevisions.revisionNumber))
    .all();
  const nextRev = (existingRevs[0]?.revisionNumber ?? 0) + 1;

  await ctx.db
    .insert(wikiPageRevisions)
    .values({
      id: `wrev_${nanoid(10)}`,
      pageId: page.id,
      revisionNumber: nextRev,
      snapshotJson: JSON.stringify(pageToRevisionSnapshot(page)),
      changeSummary: changeSummary || `Snapshot before update`,
      author: author || (authorType === 'agent' ? 'mcp-agent' : 'human'),
      authorType,
      createdAt: new Date().toISOString(),
    })
    .run();
}

export interface CreateWikiPageInput {
  shelfId: string;
  title: string;
  section?: string;
  pageType?: WikiPageType;
  source?: WikiSource;
  httpMethod?: WikiHttpMethod | null;
  path?: string;
  queryParams?: WikiQueryParamSpec[];
  requiredHeaders?: WikiHeaderSpec[];
  requestSampleJson?: string;
  responseSampleJson?: string;
  tags?: string[];
  content?: string;
  actor?: string;
  actorType?: 'human' | 'agent';
}

export async function createWikiPage(
  ctx: DbContext,
  input: CreateWikiPageInput
): Promise<{ page: WikiPage; redactedHeaders: string[] }> {
  const shelf = await ctx.db
    .select({ id: wikiShelves.id })
    .from(wikiShelves)
    .where(eq(wikiShelves.id, input.shelfId))
    .get();
  if (!shelf) {
    throw new Error(`Wiki shelf "${input.shelfId}" not found`);
  }

  const trimmedTitle = input.title.trim();
  if (!trimmedTitle) {
    throw new Error('Wiki page title is required');
  }

  const actorType = input.actorType ?? 'human';
  const actor = input.actor ?? (actorType === 'agent' ? 'mcp-agent' : 'human');
  const pageType: WikiPageType = input.pageType ?? 'endpoint';
  const source: WikiSource =
    input.source ?? (actorType === 'agent' ? 'agent_discovered' : 'official_docs');

  const sanitizedHdrs = sanitizeWikiHeaders(input.requiredHeaders ?? []);
  const sanitizedParams = sanitizeQueryParams(input.queryParams ?? []);
  const tags = sanitizeTags(input.tags ?? []);

  const now = new Date().toISOString();
  const id = `wpage_${nanoid(10)}`;
  const verificationStatus: WikiVerificationStatus =
    actorType === 'agent' ? 'ai_draft' : 'verified';

  await ctx.db
    .insert(wikiPages)
    .values({
      id,
      shelfId: input.shelfId,
      title: trimmedTitle,
      section: String(input.section ?? '').trim(),
      pageType,
      source,
      httpMethod: pageType === 'endpoint' ? (input.httpMethod ?? 'GET') : null,
      path: pageType === 'endpoint' ? String(input.path ?? '').trim() : '',
      queryParamsJson: JSON.stringify(sanitizedParams),
      requiredHeadersJson: JSON.stringify(sanitizedHdrs.headers),
      requestSampleJson: String(input.requestSampleJson ?? ''),
      responseSampleJson: String(input.responseSampleJson ?? ''),
      tagsJson: JSON.stringify(tags),
      content: String(input.content ?? ''),
      verificationStatus,
      lastVerifiedAt: verificationStatus === 'verified' ? now : null,
      verifiedBy: verificationStatus === 'verified' ? actor : null,
      createdBy: actor,
      updatedBy: actor,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const page = (await getWikiPageById(ctx, id, { includeUsages: true }))!;
  return { page, redactedHeaders: sanitizedHdrs.redactedKeys };
}

export interface UpdateWikiPageInput {
  shelfId?: string;
  title?: string;
  section?: string;
  pageType?: WikiPageType;
  source?: WikiSource;
  httpMethod?: WikiHttpMethod | null;
  path?: string;
  queryParams?: WikiQueryParamSpec[];
  requiredHeaders?: WikiHeaderSpec[];
  requestSampleJson?: string;
  responseSampleJson?: string;
  tags?: string[];
  content?: string;
  changeSummary?: string;
  actor?: string;
  actorType?: 'human' | 'agent';
}

export async function updateWikiPage(
  ctx: DbContext,
  id: string,
  input: UpdateWikiPageInput
): Promise<{ page: WikiPage; redactedHeaders: string[] } | null> {
  const existing = await getWikiPageById(ctx, id);
  if (!existing) return null;

  if (input.shelfId && input.shelfId !== existing.shelfId) {
    const shelf = await ctx.db
      .select({ id: wikiShelves.id })
      .from(wikiShelves)
      .where(eq(wikiShelves.id, input.shelfId))
      .get();
    if (!shelf) throw new Error(`Wiki shelf "${input.shelfId}" not found`);
  }

  const actorType = input.actorType ?? 'human';
  const actor = input.actor ?? (actorType === 'agent' ? 'mcp-agent' : 'human');

  // Always snapshot previous state before overwriting so humans can inspect/revert changes
  await createPageRevisionSnapshot(
    ctx,
    existing,
    input.changeSummary ||
      (actorType === 'agent'
        ? `Previous version before AI Agent update`
        : `Previous version before edit by ${actor}`),
    actor,
    actorType
  );

  const nextPageType = input.pageType ?? existing.pageType;
  const sanitizedHdrs =
    input.requiredHeaders !== undefined
      ? sanitizeWikiHeaders(input.requiredHeaders)
      : { headers: existing.requiredHeaders, redactedKeys: [] };
  const nextParams =
    input.queryParams !== undefined ? sanitizeQueryParams(input.queryParams) : existing.queryParams;
  const nextTags = input.tags !== undefined ? sanitizeTags(input.tags) : existing.tags;

  const now = new Date().toISOString();
  let nextVerificationStatus: WikiVerificationStatus = existing.verificationStatus;
  let nextLastVerifiedAt = existing.lastVerifiedAt ?? null;
  let nextVerifiedBy = existing.verifiedBy ?? null;

  if (actorType === 'agent') {
    nextVerificationStatus =
      existing.verificationStatus === 'ai_draft' ? 'ai_draft' : 'updated_by_ai';
  } else {
    nextVerificationStatus = 'verified';
    nextLastVerifiedAt = now;
    nextVerifiedBy = actor;
  }

  await ctx.db
    .update(wikiPages)
    .set({
      shelfId: input.shelfId ?? existing.shelfId,
      title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
      section: input.section !== undefined ? input.section.trim() : existing.section,
      pageType: nextPageType,
      source: input.source ?? existing.source,
      httpMethod:
        nextPageType === 'guide'
          ? null
          : input.httpMethod !== undefined
            ? input.httpMethod
            : existing.httpMethod ?? 'GET',
      path:
        nextPageType === 'guide'
          ? ''
          : input.path !== undefined
            ? input.path.trim()
            : existing.path,
      queryParamsJson: JSON.stringify(nextParams),
      requiredHeadersJson: JSON.stringify(sanitizedHdrs.headers),
      requestSampleJson:
        input.requestSampleJson !== undefined
          ? String(input.requestSampleJson)
          : existing.requestSampleJson,
      responseSampleJson:
        input.responseSampleJson !== undefined
          ? String(input.responseSampleJson)
          : existing.responseSampleJson,
      tagsJson: JSON.stringify(nextTags),
      content: input.content !== undefined ? String(input.content) : existing.content,
      verificationStatus: nextVerificationStatus,
      lastVerifiedAt: nextLastVerifiedAt,
      verifiedBy: nextVerifiedBy,
      updatedBy: actor,
      updatedAt: now,
    })
    .where(eq(wikiPages.id, id))
    .run();

  const updated = (await getWikiPageById(ctx, id, { includeUsages: true }))!;
  return { page: updated, redactedHeaders: sanitizedHdrs.redactedKeys };
}

export async function verifyWikiPage(
  ctx: DbContext,
  id: string,
  verifiedBy = 'human'
): Promise<WikiPage | null> {
  const existing = await ctx.db.select({ id: wikiPages.id }).from(wikiPages).where(eq(wikiPages.id, id)).get();
  if (!existing) return null;
  const now = new Date().toISOString();
  await ctx.db
    .update(wikiPages)
    .set({
      verificationStatus: 'verified',
      lastVerifiedAt: now,
      verifiedBy,
      updatedAt: now,
    })
    .where(eq(wikiPages.id, id))
    .run();

  return getWikiPageById(ctx, id, { includeUsages: true });
}

export async function deleteWikiPage(ctx: DbContext, id: string): Promise<boolean> {
  const existing = await ctx.db.select({ id: wikiPages.id }).from(wikiPages).where(eq(wikiPages.id, id)).get();
  if (!existing) return false;
  await ctx.db.delete(wikiPages).where(eq(wikiPages.id, id)).run();
  return true;
}

export async function listWikiPageRevisions(
  ctx: DbContext,
  pageId: string
): Promise<WikiPageRevision[]> {
  const rows = await ctx.db
    .select()
    .from(wikiPageRevisions)
    .where(eq(wikiPageRevisions.pageId, pageId))
    .orderBy(desc(wikiPageRevisions.revisionNumber))
    .all();

  return rows.map((r) => ({
    id: r.id,
    pageId: r.pageId,
    revisionNumber: r.revisionNumber,
    snapshot: WikiPageRevisionSnapshotSchema.parse(safeJsonParse(r.snapshotJson, {})),
    changeSummary: r.changeSummary || '',
    author: r.author || 'human',
    authorType: (r.authorType === 'agent' ? 'agent' : 'human') as 'human' | 'agent',
    createdAt: r.createdAt,
  }));
}

export async function revertWikiPageToRevision(
  ctx: DbContext,
  pageId: string,
  revisionId: string,
  actor = 'human'
): Promise<WikiPage | null> {
  const revRow = await ctx.db
    .select()
    .from(wikiPageRevisions)
    .where(eq(wikiPageRevisions.id, revisionId))
    .get();
  if (!revRow || revRow.pageId !== pageId) return null;

  const snap = WikiPageRevisionSnapshotSchema.parse(safeJsonParse(revRow.snapshotJson, {}));
  const res = await updateWikiPage(ctx, pageId, {
    title: snap.title,
    section: snap.section,
    pageType: snap.pageType,
    source: snap.source,
    httpMethod: snap.httpMethod ?? null,
    path: snap.path,
    queryParams: snap.queryParams,
    requiredHeaders: snap.requiredHeaders,
    requestSampleJson: snap.requestSampleJson,
    responseSampleJson: snap.responseSampleJson,
    tags: snap.tags,
    content: snap.content,
    changeSummary: `Reverted to revision #${revRow.revisionNumber}`,
    actor,
    actorType: 'human',
  });

  return res?.page ?? null;
}

export async function exportWikiBundle(
  ctx: DbContext,
  shelfId?: string
): Promise<WikiExportBundle> {
  const allShelves = await listWikiShelves(ctx);
  const targetShelves = shelfId ? allShelves.filter((s) => s.id === shelfId) : allShelves;
  const allPages = await ctx.db
    .select()
    .from(wikiPages)
    .orderBy(asc(wikiPages.section), asc(wikiPages.title))
    .all();

  const exportedShelves: WikiExportShelf[] = targetShelves.map((shelf) => {
    const pages = allPages
      .filter((p) => p.shelfId === shelf.id)
      .map((row) => {
        const parsed = rowToWikiPage(row);
        // Defense-in-depth secret sanitization before export
        const cleanHeaders = sanitizeWikiHeaders(parsed.requiredHeaders).headers;
        const cleanParams = sanitizeQueryParams(parsed.queryParams);
        return {
          title: parsed.title,
          section: parsed.section,
          pageType: parsed.pageType,
          source: parsed.source,
          httpMethod: parsed.httpMethod ?? null,
          path: parsed.path,
          queryParams: cleanParams,
          requiredHeaders: cleanHeaders,
          requestSampleJson: parsed.requestSampleJson,
          responseSampleJson: parsed.responseSampleJson,
          tags: parsed.tags,
          content: parsed.content,
          verificationStatus: parsed.verificationStatus,
          lastVerifiedAt: parsed.lastVerifiedAt ?? null,
        };
      });

    return {
      name: shelf.name,
      slug: shelf.slug,
      description: shelf.description,
      color: shelf.color,
      icon: shelf.icon,
      connectionName: shelf.connectionName ?? null,
      overviewNotes: shelf.overviewNotes,
      pages,
    };
  });

  return {
    schemaVersion: '1.0',
    exportedAt: new Date().toISOString(),
    shelves: exportedShelves,
  };
}

export async function importWikiBundle(
  ctx: DbContext,
  bundle: WikiExportBundle,
  options?: {
    actor?: string;
    overwriteExistingPages?: boolean;
  }
): Promise<{
  createdShelves: number;
  mergedShelves: number;
  createdPages: number;
  updatedPages: number;
  skippedPages: number;
}> {
  const actor = options?.actor ?? 'imported';
  const overwrite = Boolean(options?.overwriteExistingPages);

  const [existingShelves, connRows] = await Promise.all([
    listWikiShelves(ctx),
    ctx.db.select({ id: connections.id, name: connections.name }).from(connections).all(),
  ]);

  let createdShelves = 0;
  let mergedShelves = 0;
  let createdPages = 0;
  let updatedPages = 0;
  let skippedPages = 0;

  for (const s of bundle.shelves) {
    let targetShelf = existingShelves.find(
      (ex) => ex.name.trim().toLowerCase() === s.name.trim().toLowerCase()
    );

    if (!targetShelf) {
      const matchedConn = s.connectionName
        ? connRows.find(
            (c) => c.name.trim().toLowerCase() === s.connectionName!.trim().toLowerCase()
          )
        : undefined;
      targetShelf = await createWikiShelf(ctx, {
        name: s.name,
        description: s.description,
        color: s.color,
        icon: s.icon,
        connectionId: matchedConn?.id ?? null,
        overviewNotes: s.overviewNotes,
        createdBy: actor,
      });
      existingShelves.push(targetShelf);
      createdShelves++;
    } else {
      mergedShelves++;
    }

    const shelfPages = await ctx.db
      .select()
      .from(wikiPages)
      .where(eq(wikiPages.shelfId, targetShelf.id))
      .all();

    for (const p of s.pages) {
      const match = shelfPages.find(
        (ex) =>
          ex.title.trim().toLowerCase() === p.title.trim().toLowerCase() ||
          (p.pageType === 'endpoint' &&
            ex.pageType === 'endpoint' &&
            p.path &&
            normalizePathForMatch(ex.path) === normalizePathForMatch(p.path) &&
            (ex.httpMethod ?? '').toUpperCase() === (p.httpMethod ?? '').toUpperCase())
      );

      if (match) {
        if (overwrite) {
          await updateWikiPage(ctx, match.id, {
            title: p.title,
            section: p.section,
            pageType: p.pageType,
            source: p.source,
            httpMethod: p.httpMethod ?? null,
            path: p.path,
            queryParams: p.queryParams,
            requiredHeaders: p.requiredHeaders,
            requestSampleJson: p.requestSampleJson,
            responseSampleJson: p.responseSampleJson,
            tags: p.tags,
            content: p.content,
            changeSummary: 'Imported from .wiki.json bundle',
            actor,
            actorType: 'human',
          });
          updatedPages++;
        } else {
          skippedPages++;
        }
      } else {
        await createWikiPage(ctx, {
          shelfId: targetShelf.id,
          title: p.title,
          section: p.section,
          pageType: p.pageType,
          source: p.source,
          httpMethod: p.httpMethod ?? null,
          path: p.path,
          queryParams: p.queryParams,
          requiredHeaders: p.requiredHeaders,
          requestSampleJson: p.requestSampleJson,
          responseSampleJson: p.responseSampleJson,
          tags: p.tags,
          content: p.content,
          actor,
          actorType: 'human',
        });
        createdPages++;
      }
    }
  }

  return {
    createdShelves,
    mergedShelves,
    createdPages,
    updatedPages,
    skippedPages,
  };
}
