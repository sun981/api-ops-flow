import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { UserAccount, UserRole } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { appSettings, sessions, users } from '../db/schema.js';

declare module 'fastify' {
  interface FastifyRequest {
    currentUser?: UserAccount | null;
  }
}

export const SESSION_COOKIE_NAME = 'api_ops_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:v1:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash.startsWith('scrypt:v1:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 4) return false;
  const [, , salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function rowToUserAccount(row: typeof users.$inferSelect): UserAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role as UserRole,
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (k) {
      try {
        result[k] = decodeURIComponent(v);
      } catch {
        result[k] = v;
      }
    }
  }
  return result;
}

export function extractSessionToken(req: FastifyRequest): string | null {
  const auth = String(req.headers.authorization ?? '');
  if (auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return null;
}

export async function isAuthEnabled(ctx: DbContext): Promise<boolean> {
  const row = await ctx.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'auth_enabled'))
    .get();
  return row?.value === 'true';
}

export async function setAuthEnabled(ctx: DbContext, enabled: boolean): Promise<boolean> {
  const now = new Date().toISOString();
  const existing = await ctx.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'auth_enabled'))
    .get();
  if (existing) {
    await ctx.db
      .update(appSettings)
      .set({ value: enabled ? 'true' : 'false', updatedAt: now })
      .where(eq(appSettings.key, 'auth_enabled'))
      .run();
  } else {
    await ctx.db
      .insert(appSettings)
      .values({ key: 'auth_enabled', value: enabled ? 'true' : 'false', updatedAt: now })
      .run();
  }
  return enabled;
}

export async function ensureDefaultAdmin(ctx: DbContext): Promise<void> {
  const existingUsers = await ctx.db.select().from(users).all();
  const now = new Date().toISOString();

  if (existingUsers.length === 0) {
    const defaultPassword = process.env.DEFAULT_ADMIN_PASSWORD || 'admin1234';
    await ctx.db
      .insert(users)
      .values({
        id: 'user_admin',
        username: 'admin',
        displayName: 'Administrator',
        passwordHash: hashPassword(defaultPassword),
        role: 'admin',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  const setting = await ctx.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'auth_enabled'))
    .get();
  if (!setting) {
    const defaultEnabled = process.env.AUTH_ENABLED === 'true' ? 'true' : 'false';
    await ctx.db
      .insert(appSettings)
      .values({ key: 'auth_enabled', value: defaultEnabled, updatedAt: now })
      .run();
  }
}

export async function authenticateCredentials(
  ctx: DbContext,
  username: string,
  password: string
): Promise<{ user: UserAccount; token: string; expiresAt: string } | null> {
  const normalized = username.trim().toLowerCase();
  const userRow = await ctx.db
    .select()
    .from(users)
    .where(eq(users.username, normalized))
    .get();
  if (!userRow || !userRow.isActive) return null;
  if (!verifyPassword(password, userRow.passwordHash)) return null;

  const rawToken = `sess_${crypto.randomBytes(32).toString('hex')}`;
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();

  await ctx.db
    .insert(sessions)
    .values({
      id: `sid_${nanoid(12)}`,
      userId: userRow.id,
      tokenHash: hashSessionToken(rawToken),
      expiresAt,
      createdAt,
    })
    .run();

  return {
    user: rowToUserAccount(userRow),
    token: rawToken,
    expiresAt,
  };
}

export async function resolveSessionUser(
  ctx: DbContext,
  req: FastifyRequest
): Promise<UserAccount | null> {
  const token = extractSessionToken(req);
  if (!token) return null;
  const tokenHash = hashSessionToken(token);

  const sess = await ctx.db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .get();
  if (!sess) return null;
  if (new Date(sess.expiresAt).getTime() <= Date.now()) {
    await ctx.db.delete(sessions).where(eq(sessions.id, sess.id)).run();
    return null;
  }

  const userRow = await ctx.db.select().from(users).where(eq(users.id, sess.userId)).get();
  if (!userRow || !userRow.isActive) return null;
  return rowToUserAccount(userRow);
}

export async function revokeSession(ctx: DbContext, token: string): Promise<void> {
  const tokenHash = hashSessionToken(token);
  await ctx.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
}

export async function listUsers(ctx: DbContext): Promise<UserAccount[]> {
  const rows = await ctx.db.select().from(users).all();
  return rows.map(rowToUserAccount).sort((a, b) => a.username.localeCompare(b.username));
}

export async function createUserAccount(
  ctx: DbContext,
  input: { username: string; displayName: string; password: string; role: UserRole }
): Promise<UserAccount> {
  const normalized = input.username.trim().toLowerCase();
  if (!normalized || normalized.length < 2) {
    throw new Error('Username must be at least 2 characters');
  }
  const existing = await ctx.db
    .select()
    .from(users)
    .where(eq(users.username, normalized))
    .get();
  if (existing) {
    throw new Error(`Username "${normalized}" already exists`);
  }
  const now = new Date().toISOString();
  const id = `user_${nanoid(10)}`;
  await ctx.db
    .insert(users)
    .values({
      id,
      username: normalized,
      displayName: input.displayName.trim() || normalized,
      passwordHash: hashPassword(input.password),
      role: input.role,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const created = await ctx.db.select().from(users).where(eq(users.id, id)).get();
  return rowToUserAccount(created!);
}

export async function updateUserAccount(
  ctx: DbContext,
  id: string,
  input: { displayName?: string; role?: UserRole; isActive?: boolean; password?: string }
): Promise<UserAccount | null> {
  const existing = await ctx.db.select().from(users).where(eq(users.id, id)).get();
  if (!existing) return null;

  // Prevent demoting or disabling the last active admin
  const nextRole = input.role ?? (existing.role as UserRole);
  const nextActive = input.isActive !== undefined ? input.isActive : Boolean(existing.isActive);
  if (existing.role === 'admin' && (nextRole !== 'admin' || !nextActive)) {
    const allUsers = await ctx.db.select().from(users).all();
    const otherActiveAdmins = allUsers.filter(
      (u) => u.id !== id && u.role === 'admin' && Boolean(u.isActive)
    );
    if (otherActiveAdmins.length === 0) {
      throw new Error('Cannot demote or disable the last active admin user');
    }
  }

  const now = new Date().toISOString();
  await ctx.db
    .update(users)
    .set({
      displayName: input.displayName !== undefined ? input.displayName.trim() : existing.displayName,
      role: nextRole,
      isActive: nextActive,
      passwordHash:
        input.password && input.password.trim().length > 0
          ? hashPassword(input.password)
          : existing.passwordHash,
      updatedAt: now,
    })
    .where(eq(users.id, id))
    .run();

  const updated = await ctx.db.select().from(users).where(eq(users.id, id)).get();
  return updated ? rowToUserAccount(updated) : null;
}

export async function deleteUserAccount(
  ctx: DbContext,
  id: string,
  actingUserId?: string
): Promise<boolean> {
  const existing = await ctx.db.select().from(users).where(eq(users.id, id)).get();
  if (!existing) return false;
  if (actingUserId && actingUserId === id) {
    throw new Error('You cannot delete your own account');
  }
  if (existing.role === 'admin') {
    const allUsers = await ctx.db.select().from(users).all();
    const otherActiveAdmins = allUsers.filter(
      (u) => u.id !== id && u.role === 'admin' && Boolean(u.isActive)
    );
    if (otherActiveAdmins.length === 0) {
      throw new Error('Cannot delete the last active admin user');
    }
  }
  await ctx.db.delete(users).where(eq(users.id, id)).run();
  return true;
}

/**
 * RBAC policy evaluator when auth_enabled === true.
 * Returns null if allowed, or an error message if forbidden (403).
 */
export function checkRbacPermission(
  role: UserRole,
  method: string,
  urlPath: string
): string | null {
  if (role === 'admin') return null;

  const cleanPath = urlPath.split('?')[0];
  const m = method.toUpperCase();

  // Admin-only routes
  if (
    cleanPath.startsWith('/api/users') ||
    cleanPath === '/api/auth/settings' ||
    cleanPath.startsWith('/api/mcp/settings') ||
    (m === 'DELETE' && cleanPath.startsWith('/api/mcp/audit'))
  ) {
    return 'Admin role required for user, auth, or MCP settings management';
  }

  // Approval/review routes are Admin-only
  if (
    ((cleanPath.endsWith('/review') || cleanPath.endsWith('/decision')) && m === 'POST') &&
    (cleanPath.startsWith('/api/workflows/') || cleanPath.startsWith('/api/custom-nodes/'))
  ) {
    return 'Admin role required to approve or reject workflows and custom nodes';
  }

  if (role === 'builder') {
    // Builders can do everything except Admin-only routes above and deleting connections
    if (m === 'DELETE' && cleanPath.startsWith('/api/connections/')) {
      return 'Admin role required to delete connections';
    }
    return null;
  }

  // role === 'operator'
  // Operators can READ workflows/connections/presets/custom-nodes/executions,
  // upload/parse Excel, run/stop/export/patch executions, and inspect risk.
  if (m === 'GET') {
    return null;
  }
  if (
    cleanPath.startsWith('/api/executions') ||
    cleanPath.startsWith('/api/excel') ||
    (m === 'POST' && cleanPath === '/api/sql/preview') ||
    (m === 'POST' && /^\/api\/workflows\/[^/]+\/drafts\/[^/]+\/preview$/.test(cleanPath)) ||
    (m === 'POST' && cleanPath === '/api/files') ||
    ((m === 'POST' || m === 'PATCH') && /^\/api\/workflows\/[^/]+\/comments(\/[^/]+)?$/.test(cleanPath))
  ) {
    return null;
  }

  return `Operator role is read-and-execute only and cannot perform ${m} ${cleanPath}`;
}
