import fs from 'node:fs';
import path from 'node:path';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { UploadedFileMeta } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { uploadedFiles } from '../db/schema.js';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

const EXT_MIME_MAP: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html; charset=utf-8',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

export function inferMimeType(fileName: string, provided?: string | null): string {
  const clean = (provided ?? '').trim();
  if (clean && clean !== 'application/octet-stream') {
    return clean;
  }
  const ext = path.extname(fileName || '').toLowerCase();
  return EXT_MIME_MAP[ext] ?? (clean || 'application/octet-stream');
}

export function decodeBase64Payload(input: string): { buffer: Buffer; dataUriMime?: string } {
  const trimmed = input.trim();
  let raw = trimmed;
  let dataUriMime: string | undefined;

  const dataUriMatch = /^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]*)$/i.exec(trimmed);
  if (dataUriMatch) {
    dataUriMime = dataUriMatch[1]?.trim() || undefined;
    raw = dataUriMatch[2];
  }

  const normalized = raw.replace(/\s+/g, '');
  if (!normalized) {
    return { buffer: Buffer.alloc(0), dataUriMime };
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) {
    throw new Error('Invalid base64 file content');
  }
  const buffer = Buffer.from(normalized, 'base64');
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds maximum allowed size of ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`);
  }
  return { buffer, dataUriMime };
}

function getUploadsDir(ctx: DbContext): string {
  const dir = path.resolve(ctx.dataDir, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizeSafeExt(originalName: string): string {
  const rawExt = path.extname(originalName || '').toLowerCase();
  if (/^\.[a-z0-9]{1,12}$/.test(rawExt)) return rawExt;
  return '.bin';
}

function resolveSafeFilePath(ctx: DbContext, storedName: string): string {
  const uploadsDir = getUploadsDir(ctx);
  const candidate = path.resolve(uploadsDir, path.basename(storedName));
  if (!candidate.startsWith(uploadsDir + path.sep) && candidate !== uploadsDir) {
    throw new Error('Invalid uploaded file path');
  }
  return candidate;
}

function rowToMeta(row: typeof uploadedFiles.$inferSelect): UploadedFileMeta {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedBy: row.uploadedBy,
    createdAt: row.createdAt,
  };
}

export async function saveUploadedFile(
  ctx: DbContext,
  input: {
    originalName: string;
    buffer: Buffer;
    mimeType?: string;
    uploadedBy?: string;
  }
): Promise<UploadedFileMeta> {
  if (input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds maximum allowed size of ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`);
  }

  const id = `file_${nanoid(12)}`;
  const cleanOriginalName = path.basename((input.originalName || 'upload.bin').trim()) || 'upload.bin';
  const storedName = `${id}${sanitizeSafeExt(cleanOriginalName)}`;
  const mimeType = inferMimeType(cleanOriginalName, input.mimeType);
  const createdAt = new Date().toISOString();
  const uploadedBy = input.uploadedBy?.trim() || 'human';

  const targetPath = resolveSafeFilePath(ctx, storedName);
  fs.writeFileSync(targetPath, input.buffer);

  await ctx.db
    .insert(uploadedFiles)
    .values({
      id,
      originalName: cleanOriginalName,
      storedName,
      mimeType,
      sizeBytes: input.buffer.length,
      uploadedBy,
      createdAt,
    })
    .run();

  return {
    id,
    originalName: cleanOriginalName,
    mimeType,
    sizeBytes: input.buffer.length,
    uploadedBy,
    createdAt,
  };
}

export async function listUploadedFiles(ctx: DbContext, limit = 100): Promise<UploadedFileMeta[]> {
  const rows = await ctx.db
    .select()
    .from(uploadedFiles)
    .orderBy(desc(uploadedFiles.createdAt))
    .all();
  return rows.slice(0, Math.max(1, Math.min(500, limit))).map(rowToMeta);
}

export async function getUploadedFileMeta(
  ctx: DbContext,
  fileId: string
): Promise<UploadedFileMeta | null> {
  if (!/^file_[a-zA-Z0-9_-]+$/.test(fileId)) return null;
  const row = await ctx.db
    .select()
    .from(uploadedFiles)
    .where(eq(uploadedFiles.id, fileId))
    .get();
  return row ? rowToMeta(row) : null;
}

export async function readUploadedFile(
  ctx: DbContext,
  fileId: string
): Promise<{ meta: UploadedFileMeta; buffer: Buffer }> {
  const trimmed = fileId.trim();
  if (!/^file_[a-zA-Z0-9_-]+$/.test(trimmed)) {
    throw new Error(`Invalid uploaded file ID "${fileId}"`);
  }
  const row = await ctx.db
    .select()
    .from(uploadedFiles)
    .where(eq(uploadedFiles.id, trimmed))
    .get();
  if (!row) {
    throw new Error(`Uploaded file "${trimmed}" not found`);
  }
  const filePath = resolveSafeFilePath(ctx, row.storedName);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Uploaded file "${row.originalName}" (${trimmed}) is missing on disk`);
  }
  return {
    meta: rowToMeta(row),
    buffer: fs.readFileSync(filePath),
  };
}

export async function deleteUploadedFile(ctx: DbContext, fileId: string): Promise<boolean> {
  const trimmed = fileId.trim();
  if (!/^file_[a-zA-Z0-9_-]+$/.test(trimmed)) return false;
  const row = await ctx.db
    .select()
    .from(uploadedFiles)
    .where(eq(uploadedFiles.id, trimmed))
    .get();
  if (!row) return false;

  try {
    const filePath = resolveSafeFilePath(ctx, row.storedName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore unlink error if already removed
  }

  await ctx.db.delete(uploadedFiles).where(eq(uploadedFiles.id, trimmed)).run();
  return true;
}
