import type { FastifyInstance } from 'fastify';
import { parseSpreadsheetBuffer } from '../services/excelService.js';

export function registerExcelRoutes(app: FastifyInstance) {
  app.post('/api/excel/parse', async (req, reply) => {
    try {
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: 'No spreadsheet file uploaded' });
      }
      const query = req.query as { sheet?: string };
      const buffer = await file.toBuffer();
      const parsed = await parseSpreadsheetBuffer(buffer, file.filename || 'upload.xlsx', query.sheet);
      return parsed;
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
