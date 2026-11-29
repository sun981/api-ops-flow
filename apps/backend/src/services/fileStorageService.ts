import fs from 'node:fs';
import path from 'node:path';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { LocalAllowedRootEntry, LocalFileRootsConfig, UploadedFileMeta } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { appSettings, uploadedFiles } from '../db/schema.js';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB for vault uploads
const LOCAL_ROOTS_SETTING_KEY = 'local_file_allowed_roots';

export function getMaxLocalFileBytes(): number {
  const envMb = Number(process.env.MAX_LOCAL_FILE_MB ?? 100);
  const clampedMb = Number.isFinite(envMb) ? Math.max(1, Math.min(500, Math.floor(envMb))) : 100;
  return clampedMb * 1024 * 1024;
}

const EXT_MIME_MAP: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.eml': 'message/rfc822',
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

// ============================================================
// Sandboxed Local Path / Mounted Disk File Access (Read-Only)
// ============================================================

function stripSurroundingQuotes(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInsideRoot(candidatePath: string, rootPath: string): boolean {
  const normCand = normalizeForComparison(candidatePath);
  const normRoot = normalizeForComparison(rootPath);
  if (normCand === normRoot) return true;
  const rel = path.relative(normRoot, normCand);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isSensitiveAppFile(candidatePath: string): boolean {
  const base = path.basename(candidatePath).toLowerCase();
  if (base === '.secret.key' || base === '.env' || base.startsWith('.env.')) return true;
  if (base === 'api-ops-flow.db' || base.startsWith('api-ops-flow.db-')) return true;
  return false;
}

function parseEnvAllowedRoots(): string[] {
  const raw = [process.env.LOCAL_FILES_ALLOWED_DIRS ?? '', process.env.MOUNTED_FILES_DIR ?? '']
    .filter(Boolean)
    .join(';');
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[;\r\n|]+/)) {
    const cleaned = stripSurroundingQuotes(part);
    if (!cleaned || !path.isAbsolute(cleaned)) continue;
    const resolved = path.resolve(cleaned);
    if (path.parse(resolved).root === resolved) continue;
    const key = normalizeForComparison(resolved);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

export async function getConfiguredLocalRoots(ctx: DbContext): Promise<string[]> {
  const row = await ctx.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, LOCAL_ROOTS_SETTING_KEY))
    .get();
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((s) => (typeof s === 'string' ? stripSurroundingQuotes(s) : ''))
      .filter((s) => Boolean(s) && path.isAbsolute(s))
      .map((s) => path.resolve(s));
  } catch {
    return [];
  }
}

export async function setConfiguredLocalRoots(
  ctx: DbContext,
  rawRoots: string[]
): Promise<LocalFileRootsConfig> {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const raw of rawRoots) {
    const cleaned = stripSurroundingQuotes(String(raw ?? ''));
    if (!cleaned) continue;
    if (cleaned.includes('\0')) {
      throw new Error('Allowed folder path contains invalid null byte');
    }
    if (!path.isAbsolute(cleaned)) {
      throw new Error(
        `Allowed folder must be an absolute path (e.g. D:\\LegalAdviceFiles or /app/mounted_files), got "${cleaned}"`
      );
    }
    const resolved = path.resolve(cleaned);
    if (path.parse(resolved).root === resolved) {
      throw new Error(
        `For security, bare drive or filesystem root ("${resolved}") cannot be allowlisted. Pick a specific subfolder instead.`
      );
    }
    const key = normalizeForComparison(resolved);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(resolved);
    }
  }

  const now = new Date().toISOString();
  const payload = JSON.stringify(normalized);
  const existing = await ctx.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, LOCAL_ROOTS_SETTING_KEY))
    .get();

  if (existing) {
    await ctx.db
      .update(appSettings)
      .set({ value: payload, updatedAt: now })
      .where(eq(appSettings.key, LOCAL_ROOTS_SETTING_KEY))
      .run();
  } else {
    await ctx.db
      .insert(appSettings)
      .values({ key: LOCAL_ROOTS_SETTING_KEY, value: payload, updatedAt: now })
      .run();
  }

  return getLocalFileRootsConfig(ctx);
}

export async function getLocalFileRootsConfig(ctx: DbContext): Promise<LocalFileRootsConfig> {
  const envRoots = parseEnvAllowedRoots();
  const configuredRoots = await getConfiguredLocalRoots(ctx);
  const seen = new Set<string>();
  const effectiveRoots: LocalAllowedRootEntry[] = [];

  const pushEntry = (dirPath: string, source: 'env' | 'settings') => {
    const key = normalizeForComparison(dirPath);
    if (seen.has(key)) return;
    seen.add(key);
    let exists = false;
    try {
      exists = fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
    } catch {
      exists = false;
    }
    effectiveRoots.push({ path: dirPath, exists, source });
  };

  for (const r of envRoots) pushEntry(r, 'env');
  for (const r of configuredRoots) pushEntry(r, 'settings');

  return {
    configuredRoots,
    envRoots,
    effectiveRoots,
    maxFileMb: Math.round(getMaxLocalFileBytes() / (1024 * 1024)),
  };
}

export interface LocalFileInspectionResult {
  ok: boolean;
  exists: boolean;
  resolvedPath: string;
  matchedRoot: string | null;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  error?: string;
}

export async function inspectLocalFilePath(
  ctx: DbContext,
  rawInputPath: string
): Promise<LocalFileInspectionResult> {
  const cleaned = stripSurroundingQuotes(rawInputPath || '');
  if (!cleaned) {
    return {
      ok: false,
      exists: false,
      resolvedPath: '',
      matchedRoot: null,
      fileName: '',
      sizeBytes: 0,
      mimeType: 'application/octet-stream',
      error: 'Local file path is empty',
    };
  }
  if (cleaned.includes('\0')) {
    return {
      ok: false,
      exists: false,
      resolvedPath: '',
      matchedRoot: null,
      fileName: '',
      sizeBytes: 0,
      mimeType: 'application/octet-stream',
      error: 'Local file path contains invalid characters',
    };
  }

  const rootsCfg = await getLocalFileRootsConfig(ctx);
  const roots = rootsCfg.effectiveRoots.map((r) => r.path);
  if (roots.length === 0) {
    return {
      ok: false,
      exists: false,
      resolvedPath: '',
      matchedRoot: null,
      fileName: path.basename(cleaned),
      sizeBytes: 0,
      mimeType: inferMimeType(cleaned),
      error:
        'No Allowed Local Folders configured yet. Add your folder path (e.g. D:\\LegalAdviceFiles) in the Local Path settings box or set LOCAL_FILES_ALLOWED_DIRS.',
    };
  }

  const maxBytes = getMaxLocalFileBytes();
  let candidatePath: string | null = null;
  let matchedRoot: string | null = null;

  if (path.isAbsolute(cleaned)) {
    const resolvedAbs = path.resolve(cleaned);
    for (const root of roots) {
      if (isPathInsideRoot(resolvedAbs, root)) {
        candidatePath = resolvedAbs;
        matchedRoot = root;
        break;
      }
    }
    if (!candidatePath || !matchedRoot) {
      return {
        ok: false,
        exists: false,
        resolvedPath: resolvedAbs,
        matchedRoot: null,
        fileName: path.basename(resolvedAbs),
        sizeBytes: 0,
        mimeType: inferMimeType(resolvedAbs),
        error: `Access denied: "${resolvedAbs}" is outside Allowed Local Folders (${roots.join(', ')})`,
      };
    }
  } else {
    // Relative path: resolve safely against each allowed root in order, picking the first existing file
    let firstValidCandidate: { resolved: string; root: string } | null = null;
    for (const root of roots) {
      const resolvedRel = path.resolve(root, cleaned);
      if (!isPathInsideRoot(resolvedRel, root)) {
        continue; // blocks ../../ traversal escape
      }
      if (!firstValidCandidate) {
        firstValidCandidate = { resolved: resolvedRel, root };
      }
      if (fs.existsSync(resolvedRel)) {
        candidatePath = resolvedRel;
        matchedRoot = root;
        break;
      }
    }
    if (!candidatePath && firstValidCandidate) {
      candidatePath = firstValidCandidate.resolved;
      matchedRoot = firstValidCandidate.root;
    }
    if (!candidatePath || !matchedRoot) {
      return {
        ok: false,
        exists: false,
        resolvedPath: '',
        matchedRoot: null,
        fileName: path.basename(cleaned),
        sizeBytes: 0,
        mimeType: inferMimeType(cleaned),
        error: `Access denied: relative path "${cleaned}" escapes Allowed Local Folders`,
      };
    }
  }

  if (isSensitiveAppFile(candidatePath)) {
    return {
      ok: false,
      exists: false,
      resolvedPath: candidatePath,
      matchedRoot,
      fileName: path.basename(candidatePath),
      sizeBytes: 0,
      mimeType: inferMimeType(candidatePath),
      error: `Access denied: reading protected application file "${path.basename(candidatePath)}" is blocked`,
    };
  }

  if (!fs.existsSync(candidatePath)) {
    return {
      ok: false,
      exists: false,
      resolvedPath: candidatePath,
      matchedRoot,
      fileName: path.basename(candidatePath),
      sizeBytes: 0,
      mimeType: inferMimeType(candidatePath),
      error: `Local file not found on disk: "${candidatePath}"`,
    };
  }

  // Symlink escape protection: verify canonical realpath stays inside canonical realpath of root
  try {
    const realFile = fs.realpathSync(candidatePath);
    const realRoot = fs.existsSync(matchedRoot) ? fs.realpathSync(matchedRoot) : matchedRoot;
    if (!isPathInsideRoot(realFile, realRoot)) {
      return {
        ok: false,
        exists: true,
        resolvedPath: candidatePath,
        matchedRoot,
        fileName: path.basename(candidatePath),
        sizeBytes: 0,
        mimeType: inferMimeType(candidatePath),
        error: `Access denied: symlink "${candidatePath}" resolves outside Allowed Local Folder "${matchedRoot}"`,
      };
    }
    if (isSensitiveAppFile(realFile)) {
      return {
        ok: false,
        exists: true,
        resolvedPath: candidatePath,
        matchedRoot,
        fileName: path.basename(candidatePath),
        sizeBytes: 0,
        mimeType: inferMimeType(candidatePath),
        error: `Access denied: symlink points to protected application file`,
      };
    }
    const stat = fs.statSync(realFile);
    if (!stat.isFile()) {
      return {
        ok: false,
        exists: true,
        resolvedPath: candidatePath,
        matchedRoot,
        fileName: path.basename(candidatePath),
        sizeBytes: 0,
        mimeType: 'application/octet-stream',
        error: `Path "${candidatePath}" is a directory, not a file`,
      };
    }
    if (stat.size > maxBytes) {
      return {
        ok: false,
        exists: true,
        resolvedPath: candidatePath,
        matchedRoot,
        fileName: path.basename(candidatePath),
        sizeBytes: stat.size,
        mimeType: inferMimeType(candidatePath),
        error: `Local file "${path.basename(candidatePath)}" (${(stat.size / (1024 * 1024)).toFixed(2)} MB) exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`,
      };
    }
    return {
      ok: true,
      exists: true,
      resolvedPath: realFile,
      matchedRoot,
      fileName: path.basename(candidatePath),
      sizeBytes: stat.size,
      mimeType: inferMimeType(candidatePath),
    };
  } catch (err) {
    return {
      ok: false,
      exists: false,
      resolvedPath: candidatePath,
      matchedRoot,
      fileName: path.basename(candidatePath),
      sizeBytes: 0,
      mimeType: inferMimeType(candidatePath),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function readSafeLocalFile(
  ctx: DbContext,
  rawInputPath: string
): Promise<{
  resolvedPath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  buffer: Buffer;
}> {
  const inspected = await inspectLocalFilePath(ctx, rawInputPath);
  if (!inspected.ok || !inspected.exists) {
    throw new Error(inspected.error || `Cannot read local file "${rawInputPath}"`);
  }
  const buffer = fs.readFileSync(inspected.resolvedPath);
  return {
    resolvedPath: inspected.resolvedPath,
    fileName: inspected.fileName,
    mimeType: inspected.mimeType,
    sizeBytes: buffer.length,
    buffer,
  };
}
