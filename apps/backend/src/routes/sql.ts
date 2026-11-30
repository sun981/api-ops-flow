import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  SqlQueryDialectSchema,
  SqlQueryInputPortSchema,
  type SqlTableInput,
} from '@api-ops/shared';
import { runSqlQueryPreview } from '../services/sqlQueryRunner.js';

const SqlTableInputSchema = z.object({
  portId: z.string().min(1),
  alias: z.string().min(1),
  label: z.string().default(''),
  columns: z.array(z.string()).default([]),
  rows: z.array(z.record(z.unknown())).default([]),
  joinKeyColumn: z.string().optional(),
});

const PreviewSqlBodySchema = z.object({
  dialect: SqlQueryDialectSchema.default('sqlite'),
  sql: z.string(),
  tables: z.array(SqlTableInputSchema).default([]),
  inputPorts: z.array(SqlQueryInputPortSchema).optional().default([]),
  primaryPortId: z.string().optional(),
  primaryKeyColumn: z.string().optional(),
  outputKeyColumn: z.string().optional(),
  failOnKeyErrors: z.boolean().optional().default(true),
  failOnOrphanChildRows: z.boolean().optional().default(false),
  parseJsonColumns: z.boolean().optional().default(true),
  omitNullFields: z.boolean().optional().default(false),
  timeoutMs: z.number().int().min(500).max(30000).optional().default(5000),
  maxRows: z.number().int().min(1).max(50000).optional().default(10000),
  referenceId: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(200).optional().default(50),
});

export function registerSqlRoutes(app: FastifyInstance) {
  app.post('/api/sql/preview', async (req, reply) => {
    const parsed = PreviewSqlBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const d = parsed.data;
    const tables: SqlTableInput[] = d.tables.map((t) => ({
      portId: t.portId,
      alias: t.alias,
      label: t.label || t.alias,
      columns: t.columns,
      rows: t.rows,
      joinKeyColumn: t.joinKeyColumn,
    }));

    const effectivePorts =
      d.inputPorts.length > 0
        ? d.inputPorts
        : tables.map((t) => ({
            id: t.portId,
            alias: t.alias,
            label: t.label,
            description: '',
            color: 'cyan',
            joinKeyColumn: t.joinKeyColumn,
          }));

    try {
      const result = await runSqlQueryPreview({
        config: {
          dialect: d.dialect,
          sql: d.sql,
          inputPorts: effectivePorts,
          primaryPortId: d.primaryPortId,
          primaryKeyColumn: d.primaryKeyColumn,
          outputKeyColumn: d.outputKeyColumn,
          failOnKeyErrors: d.failOnKeyErrors,
          failOnOrphanChildRows: d.failOnOrphanChildRows,
          parseJsonColumns: d.parseJsonColumns,
          omitNullFields: d.omitNullFields,
          timeoutMs: d.timeoutMs,
          maxRows: d.maxRows,
        },
        tables,
        referenceId: d.referenceId ?? null,
        limit: d.limit,
      });
      return result;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
