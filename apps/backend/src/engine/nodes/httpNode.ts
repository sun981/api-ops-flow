import path from 'node:path';
import {
  HttpRequestConfigSchema,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveTemplateString,
  type EnvType,
  type HttpRequestConfig,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../../db/index.js';
import { buildFullUrl, resolveConnectionForExecution } from '../../services/connectionService.js';
import {
  decodeBase64Payload,
  inferMimeType,
  inspectLocalFilePath,
  MAX_UPLOAD_BYTES,
  readSafeLocalFile,
  readUploadedFile,
} from '../../services/fileStorageService.js';
import { maskHeadersForAudit } from '../../security/crypto.js';
import { sleep } from '../engineUtils.js';

/**
 * `http_request` node handler (Issue #10 PR 3): headers, query params, JSON/mapped/multipart
 * bodies, dry-run preview, audit header masking and transient retry with backoff.
 * This module must never import from `executor.ts`.
 */

export async function executeHttpRequestNode(
  ctx: DbContext,
  node: WorkflowNode,
  env: EnvType,
  runtimeContext: Record<string, unknown>,
  signal: AbortSignal,
  dryRun = false
): Promise<{
  ok: boolean;
  status: number | null;
  body: unknown;
  headers: Record<string, string>;
  durationMs: number;
  method: string;
  url: string;
  maskedHeaders: Record<string, string>;
  requestBody: unknown;
  errorMessage: string | null;
}> {
  const cfg: HttpRequestConfig = HttpRequestConfigSchema.parse(node.data.config);
  const resolvedConn = await resolveConnectionForExecution(ctx, cfg.connectionId, env);

  const resolvedPath = resolveTemplateString(cfg.path, runtimeContext);
  let url = buildFullUrl(resolvedConn.baseUrl, resolvedPath);

  const queryEntries = cfg.queryParams.filter((q) => q.enabled && q.key.trim());
  if (queryEntries.length > 0) {
    const urlObj = new URL(url);
    for (const q of queryEntries) {
      urlObj.searchParams.set(q.key.trim(), resolveTemplateString(q.value, runtimeContext));
    }
    url = urlObj.toString();
  }

  const finalHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...resolvedConn.headers,
  };
  for (const h of cfg.headers) {
    if (!h.enabled || !h.key.trim()) continue;
    finalHeaders[h.key.trim()] = resolveTemplateString(h.value, runtimeContext);
  }

  type ResolvedMultipartPart =
    | { key: string; type: 'text'; text: string }
    | { key: string; type: 'file'; buffer: Buffer; fileName: string; mimeType: string };

  let requestBody: unknown = undefined;
  let multipartParts: ResolvedMultipartPart[] | null = null;

  if (cfg.method !== 'GET' && cfg.bodyMode !== 'none') {
    if (cfg.bodyMode === 'mapped') {
      const expr = cfg.bodyExpression?.trim() || '{{input}}';
      requestBody = resolveExpressionValue(expr, runtimeContext);
      if (requestBody === undefined) {
        const loopObj = runtimeContext.loop as { item?: unknown } | undefined;
        requestBody = runtimeContext.input ?? loopObj?.item;
      }
    } else if (cfg.bodyMode === 'json') {
      requestBody = resolveJsonTemplate(cfg.rawBody, runtimeContext);
    } else if (cfg.bodyMode === 'multipart') {
      // Strip any manual Content-Type so fetch(FormData) emits the exact multipart boundary
      for (const hKey of Object.keys(finalHeaders)) {
        if (hKey.toLowerCase() === 'content-type') {
          delete finalHeaders[hKey];
        }
      }

      const maskedHeadersForError = maskHeadersForAudit(finalHeaders, resolvedConn.secretHeaderKeys);
      const summaryFields: Array<Record<string, unknown>> = [];
      const resolvedParts: ResolvedMultipartPart[] = [];

      try {
        for (const field of cfg.multipartFields ?? []) {
          if (!field.enabled || !field.key.trim()) continue;
          const fieldKey = field.key.trim();

          if (field.type === 'text') {
            const val = resolveTemplateString(field.value ?? '', runtimeContext);
            resolvedParts.push({ key: fieldKey, type: 'text', text: val });
            summaryFields.push({ key: fieldKey, type: 'text', value: val });
            continue;
          }

          // type === 'file'
          const fileNameOverride = field.fileName
            ? resolveTemplateString(field.fileName, runtimeContext).trim()
            : '';
          const mimeOverride = field.mimeType
            ? resolveTemplateString(field.mimeType, runtimeContext).trim()
            : '';
          const source = field.fileSource ?? 'uploaded';

          if (source === 'uploaded') {
            const resolvedFileId = resolveTemplateString(field.fileId ?? '', runtimeContext).trim();
            if (!resolvedFileId) {
              throw new Error(`Multipart file field "${fieldKey}" is missing a fileId`);
            }
            const { meta, buffer } = await readUploadedFile(ctx, resolvedFileId);
            const finalName = fileNameOverride || meta.originalName;
            const finalMime = mimeOverride || meta.mimeType || inferMimeType(finalName);
            resolvedParts.push({
              key: fieldKey,
              type: 'file',
              buffer,
              fileName: finalName,
              mimeType: finalMime,
            });
            summaryFields.push({
              key: fieldKey,
              type: 'file',
              fileSource: 'uploaded',
              fileId: meta.id,
              fileName: finalName,
              mimeType: finalMime,
              sizeBytes: buffer.length,
            });
          } else if (source === 'base64') {
            const resolvedB64 = resolveTemplateString(field.base64Data ?? '', runtimeContext).trim();
            if (!resolvedB64) {
              throw new Error(`Multipart file field "${fieldKey}" has empty base64 data`);
            }
            const { buffer, dataUriMime } = decodeBase64Payload(resolvedB64);
            const finalName = fileNameOverride || 'attachment.bin';
            const finalMime = mimeOverride || dataUriMime || inferMimeType(finalName);
            resolvedParts.push({
              key: fieldKey,
              type: 'file',
              buffer,
              fileName: finalName,
              mimeType: finalMime,
            });
            summaryFields.push({
              key: fieldKey,
              type: 'file',
              fileSource: 'base64',
              fileName: finalName,
              mimeType: finalMime,
              sizeBytes: buffer.length,
            });
          } else if (source === 'local_path') {
            const resolvedLocalPath = resolveTemplateString(
              field.localPath ?? '',
              runtimeContext
            ).trim();
            if (!resolvedLocalPath) {
              throw new Error(`Multipart file field "${fieldKey}" has empty localPath`);
            }
            if (dryRun) {
              const inspected = await inspectLocalFilePath(ctx, resolvedLocalPath);
              const finalName =
                fileNameOverride || inspected.fileName || path.basename(resolvedLocalPath);
              const finalMime = mimeOverride || inspected.mimeType || inferMimeType(finalName);
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'local_path',
                localPath: resolvedLocalPath,
                resolvedPath: inspected.resolvedPath || undefined,
                fileName: finalName,
                mimeType: finalMime,
                sizeBytes: inspected.sizeBytes,
                exists: inspected.exists,
                ...(inspected.error ? { error: inspected.error } : {}),
              });
              if (!inspected.ok || !inspected.exists) {
                throw new Error(
                  inspected.error || `Local file not found: "${resolvedLocalPath}"`
                );
              }
            } else {
              const loaded = await readSafeLocalFile(ctx, resolvedLocalPath);
              const finalName = fileNameOverride || loaded.fileName;
              const finalMime = mimeOverride || loaded.mimeType || inferMimeType(finalName);
              resolvedParts.push({
                key: fieldKey,
                type: 'file',
                buffer: loaded.buffer,
                fileName: finalName,
                mimeType: finalMime,
              });
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'local_path',
                localPath: resolvedLocalPath,
                resolvedPath: loaded.resolvedPath,
                fileName: finalName,
                mimeType: finalMime,
                sizeBytes: loaded.sizeBytes,
              });
            }
          } else {
            // source === 'url'
            const resolvedFileUrl = resolveTemplateString(field.fileUrl ?? '', runtimeContext).trim();
            if (!/^https?:\/\//i.test(resolvedFileUrl)) {
              throw new Error(
                `Multipart file field "${fieldKey}" URL must start with http:// or https:// (got "${resolvedFileUrl}")`
              );
            }
            if (dryRun) {
              let guessedName = fileNameOverride;
              if (!guessedName) {
                try {
                  guessedName = path.basename(new URL(resolvedFileUrl).pathname) || 'attachment.bin';
                } catch {
                  guessedName = 'attachment.bin';
                }
              }
              summaryFields.push({
                key: fieldKey,
                type: 'file',
                fileSource: 'url',
                fileUrl: resolvedFileUrl,
                fileName: guessedName,
                mimeType: mimeOverride || inferMimeType(guessedName),
              });
            } else {
              const dlController = new AbortController();
              const dlTimer = setTimeout(() => dlController.abort(), cfg.timeoutMs);
              const onAbort = () => dlController.abort();
              signal.addEventListener('abort', onAbort, { once: true });
              try {
                const dlRes = await fetch(resolvedFileUrl, { signal: dlController.signal });
                if (!dlRes.ok) {
                  throw new Error(
                    `Failed to download file for field "${fieldKey}" from ${resolvedFileUrl}: HTTP ${dlRes.status}`
                  );
                }
                const arrBuf = await dlRes.arrayBuffer();
                const buffer = Buffer.from(arrBuf);
                if (buffer.length > MAX_UPLOAD_BYTES) {
                  throw new Error(
                    `Downloaded file for "${fieldKey}" exceeds ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit`
                  );
                }
                let inferredName = fileNameOverride;
                if (!inferredName) {
                  const cd = dlRes.headers.get('content-disposition') ?? '';
                  const cdMatch = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i.exec(cd);
                  if (cdMatch?.[1]) {
                    try {
                      inferredName = path.basename(decodeURIComponent(cdMatch[1].replace(/"/g, '')));
                    } catch {
                      inferredName = path.basename(cdMatch[1].replace(/"/g, ''));
                    }
                  }
                }
                if (!inferredName) {
                  try {
                    inferredName = path.basename(new URL(resolvedFileUrl).pathname) || 'attachment.bin';
                  } catch {
                    inferredName = 'attachment.bin';
                  }
                }
                const dlContentType = dlRes.headers.get('content-type')?.split(';')[0]?.trim();
                const finalMime = mimeOverride || inferMimeType(inferredName, dlContentType);
                resolvedParts.push({
                  key: fieldKey,
                  type: 'file',
                  buffer,
                  fileName: inferredName,
                  mimeType: finalMime,
                });
                summaryFields.push({
                  key: fieldKey,
                  type: 'file',
                  fileSource: 'url',
                  fileUrl: resolvedFileUrl,
                  fileName: inferredName,
                  mimeType: finalMime,
                  sizeBytes: buffer.length,
                });
              } finally {
                clearTimeout(dlTimer);
                signal.removeEventListener('abort', onAbort);
              }
            }
          }
        }
      } catch (prepErr) {
        return {
          ok: false,
          status: null,
          body: null,
          headers: {},
          durationMs: 0,
          method: cfg.method,
          url,
          maskedHeaders: maskedHeadersForError,
          requestBody: { _multipart: true, fields: summaryFields },
          errorMessage: prepErr instanceof Error ? prepErr.message : String(prepErr),
        };
      }

      multipartParts = resolvedParts;
      requestBody = {
        _multipart: true,
        fields: summaryFields,
      };
    }

    if (
      cfg.bodyMode !== 'multipart' &&
      requestBody !== undefined &&
      !Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')
    ) {
      finalHeaders['Content-Type'] = 'application/json';
    }
  }

  const maskedHeaders = maskHeadersForAudit(finalHeaders, resolvedConn.secretHeaderKeys);

  // Dry-Run Preview Mode: resolve everything cleanly WITHOUT sending any HTTP request!
  if (dryRun) {
    return {
      ok: true,
      status: 0,
      body: {
        _dryRun: true,
        wouldSend: {
          method: cfg.method,
          url,
          headers: maskedHeaders,
          body: requestBody ?? null,
        },
      },
      headers: {},
      durationMs: 0,
      method: cfg.method,
      url,
      maskedHeaders,
      requestBody,
      errorMessage: null,
    };
  }

  const maxAttempts = 1 + (cfg.retries ?? 0);

  let lastResult = {
    ok: false,
    status: null as number | null,
    body: null as unknown,
    headers: {} as Record<string, string>,
    durationMs: 0,
    method: cfg.method,
    url,
    maskedHeaders,
    requestBody,
    errorMessage: null as string | null,
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal.aborted) {
      lastResult.errorMessage = 'Execution stopped by user';
      return lastResult;
    }

    const started = Date.now();
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), cfg.timeoutMs);
    const onParentAbort = () => timeoutController.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      let fetchBody: FormData | string | undefined;
      if (multipartParts !== null) {
        const fd = new FormData();
        for (const part of multipartParts) {
          if (part.type === 'text') {
            fd.append(part.key, part.text);
          } else {
            fd.append(
              part.key,
              new Blob([new Uint8Array(part.buffer)], { type: part.mimeType }),
              part.fileName
            );
          }
        }
        fetchBody = fd;
      } else if (requestBody !== undefined) {
        fetchBody = JSON.stringify(requestBody);
      }

      const res = await fetch(url, {
        method: cfg.method,
        headers: finalHeaders,
        body: fetchBody,
        signal: timeoutController.signal,
      });

      const durationMs = Date.now() - started;
      const rawText = await res.text();
      let parsedBody: unknown = rawText;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        // leave as raw string
      }

      const responseHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        responseHeaders[k] = v;
      });

      const errorMessage = res.ok
        ? null
        : typeof parsedBody === 'object' && parsedBody !== null && 'message' in parsedBody
          ? String((parsedBody as { message: unknown }).message)
          : `HTTP ${res.status} ${res.statusText}`;

      lastResult = {
        ok: res.ok,
        status: res.status,
        body: parsedBody,
        headers: responseHeaders,
        durationMs,
        method: cfg.method,
        url,
        maskedHeaders,
        requestBody,
        errorMessage,
      };

      if (res.ok) return lastResult;
    } catch (err) {
      const durationMs = Date.now() - started;
      const msg = signal.aborted
        ? 'Execution stopped by user'
        : err instanceof Error
          ? err.message
          : String(err);
      lastResult = {
        ...lastResult,
        ok: false,
        status: null,
        durationMs,
        errorMessage: msg,
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onParentAbort);
    }

    // Smart Retry: only retry on transient network errors, HTTP 429, or 5xx server errors
    const isTransient =
      lastResult.status === null || lastResult.status === 429 || lastResult.status >= 500;
    if (!isTransient) break;

    if (attempt < maxAttempts - 1 && !signal.aborted) {
      let waitMs = Math.min(
        30000,
        (cfg.retryDelayMs ?? 1000) * Math.pow(2, attempt) + Math.floor(Math.random() * 200)
      );
      const retryAfter = lastResult.headers['retry-after'] ?? lastResult.headers['Retry-After'];
      if (retryAfter) {
        const asSec = Number(retryAfter);
        if (!Number.isNaN(asSec) && asSec >= 0) {
          waitMs = Math.min(30000, asSec * 1000);
        } else {
          const parsedDate = Date.parse(retryAfter);
          if (!Number.isNaN(parsedDate)) {
            waitMs = Math.max(0, Math.min(30000, parsedDate - Date.now()));
          }
        }
      }
      await sleep(waitMs, signal);
    }
  }

  return lastResult;
}
