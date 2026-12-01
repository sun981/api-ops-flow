import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { ProjectColorSchema, type Project, type ProjectColor } from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { projects, workflows } from '../db/schema.js';
import { emitWorkflowEventById } from '../services/workflowEvents.js';

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required').max(80),
  description: z.string().max(400).optional().default(''),
  color: ProjectColorSchema.optional().default('indigo'),
});

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required').max(80).optional(),
  description: z.string().max(400).optional(),
  color: ProjectColorSchema.optional(),
});

function rowToProject(
  row: typeof projects.$inferSelect,
  workflowCount: number
): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: (row.color || 'indigo') as ProjectColor,
    workflowCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function registerProjectRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/projects', async () => {
    const [projRows, wfRows] = await Promise.all([
      ctx.db.select().from(projects).orderBy(asc(projects.name)).all(),
      ctx.db.select({ projectId: workflows.projectId }).from(workflows).all(),
    ]);

    const countByProject = new Map<string, number>();
    let unassignedCount = 0;
    for (const wf of wfRows) {
      if (wf.projectId) {
        countByProject.set(wf.projectId, (countByProject.get(wf.projectId) ?? 0) + 1);
      } else {
        unassignedCount += 1;
      }
    }

    return {
      items: projRows.map((row) => rowToProject(row, countByProject.get(row.id) ?? 0)),
      unassignedCount,
      totalWorkflowCount: wfRows.length,
    };
  });

  app.post('/api/projects', async (req, reply) => {
    const parsed = CreateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const existingAll = await ctx.db.select().from(projects).all();
    const dup = existingAll.find(
      (p) => p.name.trim().toLowerCase() === parsed.data.name.trim().toLowerCase()
    );
    if (dup) {
      return reply.code(409).send({ error: `Project "${parsed.data.name}" already exists` });
    }

    const now = new Date().toISOString();
    const id = `proj_${nanoid(10)}`;
    await ctx.db
      .insert(projects)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description,
        color: parsed.data.color,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = await ctx.db.select().from(projects).where(eq(projects.id, id)).get();
    return reply.code(201).send({ item: rowToProject(created!, 0) });
  });

  app.put('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(projects).where(eq(projects.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Project not found' });

    const parsed = UpdateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    if (parsed.data.name !== undefined) {
      const existingAll = await ctx.db.select().from(projects).all();
      const dup = existingAll.find(
        (p) =>
          p.id !== id &&
          p.name.trim().toLowerCase() === parsed.data.name!.trim().toLowerCase()
      );
      if (dup) {
        return reply.code(409).send({ error: `Project "${parsed.data.name}" already exists` });
      }
    }

    const now = new Date().toISOString();
    await ctx.db
      .update(projects)
      .set({
        name: parsed.data.name ?? existing.name,
        description: parsed.data.description ?? existing.description,
        color: parsed.data.color ?? existing.color,
        updatedAt: now,
      })
      .where(eq(projects.id, id))
      .run();

    const updated = await ctx.db.select().from(projects).where(eq(projects.id, id)).get();
    const wfRows = await ctx.db
      .select({ id: workflows.id })
      .from(workflows)
      .where(eq(workflows.projectId, id))
      .all();

    return { item: rowToProject(updated!, wfRows.length) };
  });

  app.delete('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db.select().from(projects).where(eq(projects.id, id)).get();
    if (!existing) return reply.code(404).send({ error: 'Project not found' });

    const affected = await ctx.db
      .select({ id: workflows.id })
      .from(workflows)
      .where(eq(workflows.projectId, id))
      .all();

    // Safely move workflows to Unassigned (never delete workflows when deleting a project)
    if (affected.length > 0) {
      await ctx.db
        .update(workflows)
        .set({ projectId: null })
        .where(eq(workflows.projectId, id))
        .run();
    }

    await ctx.db.delete(projects).where(eq(projects.id, id)).run();
    for (const wf of affected) {
      await emitWorkflowEventById(ctx, 'workflow.updated', wf.id, 'human');
    }
    return { ok: true, unassignedWorkflowCount: affected.length };
  });
}
