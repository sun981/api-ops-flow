import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  DbConnectionEnvConfigSchema,
  detectCandidateDataPaths,
  extractFieldsFromSample,
  type Connection,
  type ConnectionEnvConfig,
  type ConnectionKind,
  type DbConnectionEnvConfig,
  type EnvType,
  type HeaderEntry,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { connectionEnvs, connections } from '../db/schema.js';
import { decryptText, encryptText, maskHeadersForAudit, maskSecretValue } from '../security/crypto.js';

const ALL_ENVS: EnvType[] = ['DEV', 'UAT', 'PROD'];

function parseDecryptedHeaders(encrypted: string, dataDir: string): HeaderEntry[] {
  try {
    const raw = decryptText(encrypted, dataDir);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseDecryptedDbConfig(
  encrypted: string | null | undefined,
  dataDir: string
): DbConnectionEnvConfig | undefined {
  if (!encrypted) return undefined;
  try {
    const raw = decryptText(encrypted, dataDir);
    const parsed = JSON.parse(raw);
    return DbConnectionEnvConfigSchema.parse(parsed);
  } catch {
    return undefined;
  }
}

function maskDbConfig(cfg: DbConnectionEnvConfig): DbConnectionEnvConfig {
  return {
    ...cfg,
    password: cfg.password ? maskSecretValue(cfg.password) : '',
    connectionString: cfg.connectionString ? maskSecretValue(cfg.connectionString) : '',
  };
}

export async function listConnections(ctx: DbContext, maskSecrets = false): Promise<Connection[]> {
  const conns = await ctx.db.select().from(connections).all();
  const envRows = await ctx.db.select().from(connectionEnvs).all();

  const envMap = new Map<string, Map<EnvType, ConnectionEnvConfig>>();
  for (const row of envRows) {
    if (!envMap.has(row.connectionId)) envMap.set(row.connectionId, new Map());
    const headers = parseDecryptedHeaders(row.headersEncrypted, ctx.dataDir).map((h) => ({
      ...h,
      value: maskSecrets && h.isSecret ? maskSecretValue(h.value) : h.value,
    }));
    const rawDbCfg = parseDecryptedDbConfig(row.dbConfigEncrypted, ctx.dataDir);
    const dbConfig = rawDbCfg ? (maskSecrets ? maskDbConfig(rawDbCfg) : rawDbCfg) : undefined;
    envMap.get(row.connectionId)!.set(row.env as EnvType, {
      env: row.env as EnvType,
      baseUrl: row.baseUrl,
      headers,
      ...(dbConfig ? { dbConfig } : {}),
    });
  }

  return conns.map((c) => {
    const byEnv = envMap.get(c.id);
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      kind: (c.kind === 'database' ? 'database' : 'http') as ConnectionKind,
      envs: {
        DEV: byEnv?.get('DEV') ?? { env: 'DEV', baseUrl: '', headers: [] },
        UAT: byEnv?.get('UAT') ?? { env: 'UAT', baseUrl: '', headers: [] },
        PROD: byEnv?.get('PROD') ?? { env: 'PROD', baseUrl: '', headers: [] },
      },
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  });
}

export async function getConnectionById(
  ctx: DbContext,
  id: string,
  maskSecrets = false
): Promise<Connection | null> {
  const all = await listConnections(ctx, maskSecrets);
  return all.find((c) => c.id === id) ?? null;
}

export async function saveConnection(
  ctx: DbContext,
  input: {
    id?: string;
    name: string;
    description?: string;
    kind?: ConnectionKind;
    envs: Record<
      EnvType,
      { baseUrl?: string; headers?: HeaderEntry[]; dbConfig?: DbConnectionEnvConfig }
    >;
  }
): Promise<Connection> {
  const now = new Date().toISOString();
  const id = input.id ?? `conn_${nanoid(10)}`;
  const kind: ConnectionKind = input.kind === 'database' ? 'database' : 'http';

  const existing = await ctx.db
    .select()
    .from(connections)
    .where(eq(connections.id, id))
    .get();

  if (existing) {
    await ctx.db
      .update(connections)
      .set({
        name: input.name,
        description: input.description ?? '',
        kind,
        updatedAt: now,
      })
      .where(eq(connections.id, id))
      .run();
  } else {
    await ctx.db
      .insert(connections)
      .values({
        id,
        name: input.name,
        description: input.description ?? '',
        kind,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  for (const env of ALL_ENVS) {
    const envCfg = input.envs[env] ?? { baseUrl: '', headers: [] };
    const envId = `${id}_${env.toLowerCase()}`;
    const encryptedHeaders = encryptText(JSON.stringify(envCfg.headers ?? []), ctx.dataDir);
    const encryptedDbConfig = envCfg.dbConfig
      ? encryptText(JSON.stringify(DbConnectionEnvConfigSchema.parse(envCfg.dbConfig)), ctx.dataDir)
      : null;

    const existingEnv = await ctx.db
      .select()
      .from(connectionEnvs)
      .where(eq(connectionEnvs.id, envId))
      .get();

    if (existingEnv) {
      await ctx.db
        .update(connectionEnvs)
        .set({
          baseUrl: envCfg.baseUrl ?? '',
          headersEncrypted: encryptedHeaders,
          dbConfigEncrypted: encryptedDbConfig,
          updatedAt: now,
        })
        .where(eq(connectionEnvs.id, envId))
        .run();
    } else {
      await ctx.db
        .insert(connectionEnvs)
        .values({
          id: envId,
          connectionId: id,
          env,
          baseUrl: envCfg.baseUrl ?? '',
          headersEncrypted: encryptedHeaders,
          dbConfigEncrypted: encryptedDbConfig,
          updatedAt: now,
        })
        .run();
    }
  }

  return (await getConnectionById(ctx, id, false))!;
}

export async function resolveDbConnectionForExecution(
  ctx: DbContext,
  connectionId: string | undefined,
  env: EnvType
): Promise<{ connectionName: string; dbConfig: DbConnectionEnvConfig }> {
  if (!connectionId) {
    throw new Error('Database Operation node requires a Database Connection');
  }
  const conn = await getConnectionById(ctx, connectionId, false);
  if (!conn) {
    throw new Error(`Database Connection "${connectionId}" not found`);
  }
  if (conn.kind !== 'database') {
    throw new Error(`Connection "${conn.name}" is an HTTP connection, not a Database connection`);
  }
  const dbConfig = conn.envs[env]?.dbConfig;
  if (!dbConfig) {
    throw new Error(`Database Connection "${conn.name}" has no configuration for environment ${env}`);
  }
  return { connectionName: conn.name, dbConfig };
}

export async function deleteConnection(ctx: DbContext, id: string): Promise<boolean> {
  const existing = await ctx.db.select().from(connections).where(eq(connections.id, id)).get();
  if (!existing) return false;
  await ctx.db.delete(connections).where(eq(connections.id, id)).run();
  return true;
}

export async function resolveConnectionForExecution(
  ctx: DbContext,
  connectionId: string | undefined,
  env: EnvType
): Promise<{
  baseUrl: string;
  headers: Record<string, string>;
  secretHeaderKeys: Set<string>;
}> {
  if (!connectionId) {
    return { baseUrl: '', headers: {}, secretHeaderKeys: new Set() };
  }
  const conn = await getConnectionById(ctx, connectionId, false);
  if (!conn) {
    throw new Error(`Connection "${connectionId}" not found`);
  }
  const envCfg = conn.envs[env];
  const headers: Record<string, string> = {};
  const secretHeaderKeys = new Set<string>();
  for (const entry of envCfg.headers) {
    if (!entry.enabled || !entry.key.trim()) continue;
    headers[entry.key.trim()] = entry.value;
    if (entry.isSecret) secretHeaderKeys.add(entry.key.trim());
  }
  return {
    baseUrl: envCfg.baseUrl.replace(/\/+$/, ''),
    headers,
    secretHeaderKeys,
  };
}

export function buildFullUrl(baseUrl: string, pathOrUrl: string): string {
  const trimmed = pathOrUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!baseUrl) return trimmed;
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${baseUrl.replace(/\/+$/, '')}${normalizedPath}`;
}

export async function fetchSchemaSampleViaGet(
  ctx: DbContext,
  params: {
    connectionId?: string;
    env: EnvType;
    path: string;
    dataPath?: string;
  }
) {
  const resolved = await resolveConnectionForExecution(ctx, params.connectionId, params.env);
  const url = buildFullUrl(resolved.baseUrl, params.path);
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`Invalid target URL "${url}". Please set Base URL on the connection or enter a full URL.`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  const started = Date.now();

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...resolved.headers,
      },
      signal: controller.signal,
    });

    const durationMs = Date.now() - started;
    const rawText = await res.text();
    let parsedBody: unknown = rawText;
    try {
      parsedBody = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new Error(`GET ${url} returned HTTP ${res.status} with non-JSON response: ${rawText.slice(0, 200)}`);
    }

    if (!res.ok) {
      throw new Error(
        `GET ${url} failed with HTTP ${res.status}: ${
          typeof parsedBody === 'object' ? JSON.stringify(parsedBody).slice(0, 300) : String(parsedBody)
        }`
      );
    }

    const candidatePaths = detectCandidateDataPaths(parsedBody);
    const chosenPath =
      params.dataPath && candidatePaths.includes(params.dataPath)
        ? params.dataPath
        : candidatePaths[0] ?? '$';
    const targetFields = extractFieldsFromSample(parsedBody, chosenPath);

    return {
      url,
      httpStatus: res.status,
      durationMs,
      maskedHeaders: maskHeadersForAudit(resolved.headers, resolved.secretHeaderKeys),
      sampleResponse: parsedBody,
      candidatePaths,
      dataPath: chosenPath,
      targetFields,
      fetchedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timeout);
  }
}
