import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  ArrayFieldMappingRuleSchema,
  FieldMappingRuleSchema,
  TargetFieldSchema,
  type MappingPreset,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { mappingPresets } from '../db/schema.js';

const SavePresetSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional().default(''),
  targetFields: z.array(TargetFieldSchema),
  mappings: z.array(FieldMappingRuleSchema),
  arrayMappings: z.array(ArrayFieldMappingRuleSchema).optional().default([]),
});

function rowToPreset(row: typeof mappingPresets.$inferSelect): MappingPreset {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    targetFields: JSON.parse(row.targetFieldsJson),
    mappings: JSON.parse(row.mappingsJson),
    arrayMappings: row.arrayMappingsJson ? JSON.parse(row.arrayMappingsJson) : [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function registerPresetRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/presets', async () => {
    const rows = await ctx.db
      .select()
      .from(mappingPresets)
      .orderBy(desc(mappingPresets.updatedAt))
      .all();
    return { items: rows.map(rowToPreset) };
  });

  app.post('/api/presets', async (req, reply) => {
    const parsed = SavePresetSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const now = new Date().toISOString();
    const id = `preset_${nanoid(10)}`;
    await ctx.db
      .insert(mappingPresets)
      .values({
        id,
        name: parsed.data.name,
        description: parsed.data.description,
        targetFieldsJson: JSON.stringify(parsed.data.targetFields),
        mappingsJson: JSON.stringify(parsed.data.mappings),
        arrayMappingsJson: JSON.stringify(parsed.data.arrayMappings),
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const created = await ctx.db
      .select()
      .from(mappingPresets)
      .where(eq(mappingPresets.id, id))
      .get();
    return reply.code(201).send({ item: rowToPreset(created!) });
  });

  app.delete('/api/presets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await ctx.db
      .select()
      .from(mappingPresets)
      .where(eq(mappingPresets.id, id))
      .get();
    if (!existing) return reply.code(404).send({ error: 'Preset not found' });
    await ctx.db.delete(mappingPresets).where(eq(mappingPresets.id, id)).run();
    return { ok: true };
  });
}
