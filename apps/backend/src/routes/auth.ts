import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UserRoleSchema } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import {
  authenticateCredentials,
  createUserAccount,
  deleteUserAccount,
  extractSessionToken,
  isAuthEnabled,
  listUsers,
  revokeSession,
  SESSION_COOKIE_NAME,
  setAuthEnabled,
  updateUserAccount,
} from '../services/authService.js';

export function registerAuthRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/auth/status', async (req) => {
    const authEnabled = await isAuthEnabled(ctx);
    return {
      authEnabled,
      user: req.currentUser ?? null,
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = z
      .object({
        username: z.string().min(1),
        password: z.string().min(1),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Username and password are required' });
    }

    const result = await authenticateCredentials(ctx, parsed.data.username, parsed.data.password);
    if (!result) {
      return reply.code(401).send({ error: 'Invalid username or password' });
    }

    const maxAgeSec = 7 * 24 * 60 * 60;
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`
    );

    return {
      user: result.user,
      token: result.token,
      expiresAt: result.expiresAt,
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = extractSessionToken(req);
    if (token) {
      await revokeSession(ctx, token);
    }
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    );
    return { ok: true };
  });

  app.put('/api/auth/settings', async (req, reply) => {
    const parsed = z.object({ authEnabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const enabled = await setAuthEnabled(ctx, parsed.data.authEnabled);
    return { authEnabled: enabled };
  });

  app.get('/api/users', async () => {
    const items = await listUsers(ctx);
    return { items };
  });

  app.post('/api/users', async (req, reply) => {
    const parsed = z
      .object({
        username: z.string().min(2).max(60),
        displayName: z.string().min(1).max(100),
        password: z.string().min(4).max(200),
        role: UserRoleSchema.default('operator'),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    try {
      const user = await createUserAccount(ctx, parsed.data);
      return reply.code(201).send({ item: user });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/users/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        displayName: z.string().min(1).max(100).optional(),
        role: UserRoleSchema.optional(),
        isActive: z.boolean().optional(),
        password: z.string().min(4).max(200).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    try {
      const updated = await updateUserAccount(ctx, id, parsed.data);
      if (!updated) return reply.code(404).send({ error: 'User not found' });
      return { item: updated };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/users/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const deleted = await deleteUserAccount(ctx, id, req.currentUser?.id);
      if (!deleted) return reply.code(404).send({ error: 'User not found' });
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
