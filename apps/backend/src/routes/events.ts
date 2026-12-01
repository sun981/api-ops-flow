import type { FastifyInstance } from 'fastify';
import type { WorkflowStreamMessage } from '@api-ops/shared';
import { nowIso, subscribeWorkflowEvents } from '../services/workflowEvents.js';

/**
 * Global live-sync stream. Protected by the `/api/*` session auth hook in server.ts.
 * No replay buffer: clients resync via REST after (re)connect (signalled by `hello`).
 */
export function registerEventRoutes(app: FastifyInstance): void {
  app.get('/api/events/stream', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const write = (msg: WorkflowStreamMessage) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(msg)}\n\n`);
    };

    write({ type: 'hello', at: nowIso() });

    const unsubscribe = subscribeWorkflowEvents(write);
    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(': keep-alive\n\n');
    }, 25_000);
    heartbeat.unref?.();

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    return reply;
  });
}
