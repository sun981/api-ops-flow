import type { FastifyInstance } from 'fastify';
import { getHandbookPage, listHandbookPages } from '../services/handbookService.js';

/** Read-only Built-in Handbook (SDK reference + Code node guides). Same /api auth as the wiki. */
export function registerHandbookRoutes(app: FastifyInstance) {
  app.get('/api/handbook', async () => ({ items: listHandbookPages() }));

  // Ids contain slashes (e.g. "sdk/date"), so take the wildcard remainder.
  app.get('/api/handbook/*', async (req, reply) => {
    const id = decodeURIComponent(String((req.params as Record<string, unknown>)['*'] ?? ''));
    const page = getHandbookPage(id);
    if (!page) return reply.code(404).send({ error: 'Handbook page not found' });
    return { page };
  });
}
