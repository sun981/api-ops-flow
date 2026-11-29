import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  parseDevToolsSnippet,
  ProjectColorSchema,
  WikiExportBundleSchema,
  WikiHeaderSpecSchema,
  WikiHttpMethodSchema,
  WikiPageTypeSchema,
  WikiQueryParamSpecSchema,
  WikiSourceSchema,
  WikiVerificationStatusSchema,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  createWikiPage,
  createWikiShelf,
  deleteWikiPage,
  deleteWikiShelf,
  exportWikiBundle,
  getWikiPageById,
  getWikiShelfById,
  importWikiBundle,
  listWikiPageRevisions,
  listWikiShelves,
  revertWikiPageToRevision,
  searchWikiPages,
  updateWikiPage,
  updateWikiShelf,
  verifyWikiPage,
} from '../services/wikiService.js';
import {
  exportWikiMarkdownZip,
  getWikiMdSyncSettings,
  mirrorWikiToDisk,
  pullWikiFromDisk,
  triggerAutoMirrorIfEnabled,
  updateWikiMdSyncSettings,
} from '../services/wikiMarkdownService.js';

const CreateShelfSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).optional().default(''),
  color: ProjectColorSchema.optional().default('indigo'),
  icon: z.string().max(40).optional().default('book'),
  connectionId: z.string().nullable().optional().default(null),
  overviewNotes: z.string().max(10000).optional().default(''),
});

const UpdateShelfSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  color: ProjectColorSchema.optional(),
  icon: z.string().max(40).optional(),
  connectionId: z.string().nullable().optional(),
  overviewNotes: z.string().max(10000).optional(),
});

const CreatePageSchema = z.object({
  shelfId: z.string().min(1),
  title: z.string().trim().min(1).max(160),
  section: z.string().max(80).optional().default(''),
  pageType: WikiPageTypeSchema.optional().default('endpoint'),
  source: WikiSourceSchema.optional().default('official_docs'),
  httpMethod: WikiHttpMethodSchema.nullable().optional(),
  path: z.string().max(1000).optional().default(''),
  queryParams: z.array(WikiQueryParamSpecSchema).optional().default([]),
  requiredHeaders: z.array(WikiHeaderSpecSchema).optional().default([]),
  requestSampleJson: z.string().max(200000).optional().default(''),
  responseSampleJson: z.string().max(200000).optional().default(''),
  tags: z.array(z.string()).optional().default([]),
  content: z.string().max(200000).optional().default(''),
});

const UpdatePageSchema = z.object({
  shelfId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  section: z.string().max(80).optional(),
  pageType: WikiPageTypeSchema.optional(),
  source: WikiSourceSchema.optional(),
  httpMethod: WikiHttpMethodSchema.nullable().optional(),
  path: z.string().max(1000).optional(),
  queryParams: z.array(WikiQueryParamSpecSchema).optional(),
  requiredHeaders: z.array(WikiHeaderSpecSchema).optional(),
  requestSampleJson: z.string().max(200000).optional(),
  responseSampleJson: z.string().max(200000).optional(),
  tags: z.array(z.string()).optional(),
  content: z.string().max(200000).optional(),
  changeSummary: z.string().max(300).optional(),
});

const ParseSnippetSchema = z.object({
  snippet: z.string().min(1).max(200000),
});

const ImportWikiSchema = z.object({
  bundle: WikiExportBundleSchema,
  overwriteExistingPages: z.boolean().optional().default(false),
});

export function registerWikiRoutes(app: FastifyInstance, ctx: DbContext) {
  // ---- Shelves ----
  app.get('/api/wiki/shelves', async () => {
    const items = await listWikiShelves(ctx);
    return { items };
  });

  app.get('/api/wiki/shelves/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = await getWikiShelfById(ctx, id);
    if (!item) return reply.code(404).send({ error: 'Wiki shelf not found' });
    return { item };
  });

  app.post('/api/wiki/shelves', async (req, reply) => {
    const parsed = CreateShelfSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const item = await createWikiShelf(ctx, {
        ...parsed.data,
        createdBy: req.currentUser?.username ?? 'human',
      });
      await triggerAutoMirrorIfEnabled(ctx);
      return reply.code(201).send({ item });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('already exists') ? 409 : 400;
      return reply.code(status).send({ error: msg });
    }
  });

  app.put('/api/wiki/shelves/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateShelfSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const item = await updateWikiShelf(ctx, id, parsed.data);
      if (!item) return reply.code(404).send({ error: 'Wiki shelf not found' });
      await triggerAutoMirrorIfEnabled(ctx);
      return { item };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('already exists') ? 409 : 400;
      return reply.code(status).send({ error: msg });
    }
  });

  app.delete('/api/wiki/shelves/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await deleteWikiShelf(ctx, id);
    if (!ok) return reply.code(404).send({ error: 'Wiki shelf not found' });
    await triggerAutoMirrorIfEnabled(ctx);
    return { ok: true };
  });

  // ---- Pages ----
  app.get('/api/wiki/pages', async (req) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const pageType = q.pageType ? WikiPageTypeSchema.safeParse(q.pageType) : null;
    const source = q.source ? WikiSourceSchema.safeParse(q.source) : null;
    const verificationStatus = q.verificationStatus
      ? WikiVerificationStatusSchema.safeParse(q.verificationStatus)
      : null;
    const method = q.method ? WikiHttpMethodSchema.safeParse(q.method.toUpperCase()) : null;

    const items = await searchWikiPages(ctx, {
      shelfId: q.shelfId || undefined,
      section: q.section || undefined,
      pageType: pageType?.success ? pageType.data : undefined,
      source: source?.success ? source.data : undefined,
      verificationStatus: verificationStatus?.success ? verificationStatus.data : undefined,
      method: method?.success ? method.data : undefined,
      tag: q.tag || undefined,
      query: q.q || q.query || undefined,
      limit: q.limit ? Math.min(500, Math.max(1, Number(q.limit) || 200)) : undefined,
    });
    return { items };
  });

  app.get('/api/wiki/pages/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = await getWikiPageById(ctx, id, { includeUsages: true });
    if (!item) return reply.code(404).send({ error: 'Wiki page not found' });
    return { item };
  });

  app.post('/api/wiki/pages', async (req, reply) => {
    const parsed = CreatePageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const result = await createWikiPage(ctx, {
        ...parsed.data,
        actor: req.currentUser?.username ?? 'human',
        actorType: 'human',
      });
      await triggerAutoMirrorIfEnabled(ctx);
      return reply.code(201).send({
        item: result.page,
        redactedHeaders: result.redactedHeaders,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/wiki/pages/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdatePageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const result = await updateWikiPage(ctx, id, {
        ...parsed.data,
        actor: req.currentUser?.username ?? 'human',
        actorType: 'human',
      });
      if (!result) return reply.code(404).send({ error: 'Wiki page not found' });
      await triggerAutoMirrorIfEnabled(ctx);
      return {
        item: result.page,
        redactedHeaders: result.redactedHeaders,
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/wiki/pages/:id/verify', async (req, reply) => {
    const { id } = req.params as { id: string };
    const item = await verifyWikiPage(ctx, id, req.currentUser?.username ?? 'human');
    if (!item) return reply.code(404).send({ error: 'Wiki page not found' });
    await triggerAutoMirrorIfEnabled(ctx);
    return { item };
  });

  app.delete('/api/wiki/pages/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await deleteWikiPage(ctx, id);
    if (!ok) return reply.code(404).send({ error: 'Wiki page not found' });
    await triggerAutoMirrorIfEnabled(ctx);
    return { ok: true };
  });

  // ---- Revisions & Revert ----
  app.get('/api/wiki/pages/:id/revisions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const page = await getWikiPageById(ctx, id);
    if (!page) return reply.code(404).send({ error: 'Wiki page not found' });
    const items = await listWikiPageRevisions(ctx, id);
    return { items };
  });

  app.post('/api/wiki/pages/:id/revert/:revisionId', async (req, reply) => {
    const { id, revisionId } = req.params as { id: string; revisionId: string };
    const item = await revertWikiPageToRevision(
      ctx,
      id,
      revisionId,
      req.currentUser?.username ?? 'human'
    );
    if (!item) return reply.code(404).send({ error: 'Wiki page or revision not found' });
    await triggerAutoMirrorIfEnabled(ctx);
    return { item };
  });

  // ---- DevTools cURL / fetch Snippet Parser ----
  app.post('/api/wiki/parse-snippet', async (req, reply) => {
    const parsed = ParseSnippetSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const result = parseDevToolsSnippet(parsed.data.snippet);
    return { parsed: result };
  });

  // ---- Secret-safe Export / Import (.wiki.json) ----
  app.get('/api/wiki/export', async (req) => {
    const q = (req.query ?? {}) as { shelfId?: string };
    return exportWikiBundle(ctx, q.shelfId || undefined);
  });

  app.post('/api/wiki/import', async (req, reply) => {
    const parsed = ImportWikiSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const result = await importWikiBundle(ctx, parsed.data.bundle, {
        actor: req.currentUser?.username ?? 'imported',
        overwriteExistingPages: parsed.data.overwriteExistingPages,
      });
      await triggerAutoMirrorIfEnabled(ctx);
      return reply.code(201).send(result);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Markdown Folder Auto-Mirror, Pull Sync & Markdown ZIP Export ----
  app.get('/api/wiki/md-sync/settings', async () => {
    const settings = await getWikiMdSyncSettings(ctx);
    return { settings };
  });

  app.put('/api/wiki/md-sync/settings', async (req, reply) => {
    const parsed = z
      .object({
        enabled: z.boolean().optional(),
        dirPath: z.string().max(400).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const settings = await updateWikiMdSyncSettings(ctx, parsed.data);
      return { settings };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/wiki/md-sync/push', async (_req, reply) => {
    try {
      const result = await mirrorWikiToDisk(ctx);
      const settings = await getWikiMdSyncSettings(ctx);
      return { ...result, settings };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/wiki/md-sync/pull', async (req, reply) => {
    try {
      const result = await pullWikiFromDisk(ctx, req.currentUser?.username ?? 'markdown-sync');
      const settings = await getWikiMdSyncSettings(ctx);
      return { ...result, settings };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/wiki/export-md', async (req, reply) => {
    const q = (req.query ?? {}) as { shelfId?: string };
    const shelf = q.shelfId ? await getWikiShelfById(ctx, q.shelfId) : null;
    const zipBuf = await exportWikiMarkdownZip(ctx, q.shelfId || undefined);
    const slug = shelf?.slug || 'all-shelves';
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="api-wiki-${slug}-md.zip"`);
    return reply.send(zipBuf);
  });
}
