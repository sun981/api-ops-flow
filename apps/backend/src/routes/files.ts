import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbContext } from '../db/index.js';
import {
  decodeBase64Payload,
  deleteUploadedFile,
  getLocalFileRootsConfig,
  inspectLocalFilePath,
  listUploadedFiles,
  readUploadedFile,
  saveUploadedFile,
  setConfiguredLocalRoots,
} from '../services/fileStorageService.js';

const JsonUploadBodySchema = z.object({
  fileName: z.string().min(1),
  contentBase64: z.string(),
  mimeType: z.string().optional(),
});

const LocalRootsUpdateSchema = z.object({
  roots: z.array(z.string()),
});

const LocalCheckSchema = z.object({
  localPath: z.string(),
});

export function registerFileRoutes(app: FastifyInstance, ctx: DbContext) {
  // Local Path Allowed Folders (read-only sandbox allowlist for HTTP multipart local_path)
  app.get('/api/files/local-roots', async () => {
    return getLocalFileRootsConfig(ctx);
  });

  app.put('/api/files/local-roots', async (req, reply) => {
    const parsed = LocalRootsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const updated = await setConfiguredLocalRoots(ctx, parsed.data.roots);
      return updated;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/files/local-check', async (req, reply) => {
    const parsed = LocalCheckSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const result = await inspectLocalFilePath(ctx, parsed.data.localPath);
    return result;
  });

  app.get('/api/files', async (req) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Number(q.limit) : 100;
    const items = await listUploadedFiles(ctx, Number.isFinite(limit) ? limit : 100);
    return { items };
  });

  app.post('/api/files', async (req, reply) => {
    try {
      const uploadedBy = req.currentUser?.username ?? 'human';

      if (req.isMultipart()) {
        const file = await req.file();
        if (!file) {
          return reply.code(400).send({ error: 'No file uploaded' });
        }
        const buffer = await file.toBuffer();
        const saved = await saveUploadedFile(ctx, {
          originalName: file.filename || 'upload.bin',
          buffer,
          mimeType: file.mimetype,
          uploadedBy,
        });
        return reply.code(201).send({ item: saved });
      }

      const parsed = JsonUploadBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const { buffer, dataUriMime } = decodeBase64Payload(parsed.data.contentBase64);
      const saved = await saveUploadedFile(ctx, {
        originalName: parsed.data.fileName,
        buffer,
        mimeType: parsed.data.mimeType || dataUriMime,
        uploadedBy,
      });
      return reply.code(201).send({ item: saved });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/files/:id/download', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const { meta, buffer } = await readUploadedFile(ctx, id);
      reply.header('Content-Type', meta.mimeType || 'application/octet-stream');
      reply.header(
        'Content-Disposition',
        `attachment; filename="${encodeURIComponent(meta.originalName)}"`
      );
      return reply.send(buffer);
    } catch (err) {
      return reply.code(404).send({
        error: err instanceof Error ? err.message : 'File not found',
      });
    }
  });

  app.delete('/api/files/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = await deleteUploadedFile(ctx, id);
    if (!deleted) {
      return reply.code(404).send({ error: 'File not found' });
    }
    return { ok: true };
  });
}
