import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CodeExecutionModeSchema, CodeLanguageSchema } from '@api-ops/shared';
import { CodeExecutionError, detectPythonBinary, runUserCode } from '../services/codeRunner.js';

const TestCodeBodySchema = z.object({
  language: CodeLanguageSchema.default('javascript'),
  mode: CodeExecutionModeSchema.optional().default('all_items'),
  code: z.string(),
  timeoutMs: z.number().int().min(500).max(60000).optional().default(10000),
  inputs: z.record(z.unknown()).optional().default({}),
  items: z.array(z.unknown()).optional().default([]),
  nodes: z.record(z.unknown()).optional().default({}),
});

export function registerCodeRoutes(app: FastifyInstance) {
  app.get('/api/code/runtimes', async () => {
    const pyBin = detectPythonBinary();
    return {
      javascript: { available: true, version: process.version },
      python: { available: Boolean(pyBin), binary: pyBin },
    };
  });

  app.post('/api/code/test', async (req, reply) => {
    const parsed = TestCodeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const res = await runUserCode({
        language: parsed.data.language,
        mode: parsed.data.mode,
        code: parsed.data.code,
        timeoutMs: parsed.data.timeoutMs,
        inputs: parsed.data.inputs,
        items: parsed.data.items,
        nodes: parsed.data.nodes,
        context: parsed.data.nodes,
      });
      return res;
    } catch (err) {
      if (err instanceof CodeExecutionError) {
        return reply.code(400).send({
          error: err.message,
          errorDetails: err.details,
        });
      }
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
