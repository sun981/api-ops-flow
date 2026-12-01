import type { FastifyInstance } from 'fastify';
import type { ActiveTasksStreamEvent, WorkflowStreamMessage } from '@api-ops/shared';
import { runRegistry } from '../engine/executor.js';
import { nowIso, subscribeWorkflowEvents } from '../services/workflowEvents.js';

/**
 * Global multiplexed live stream — ONE connection per browser tab (HTTP/1.1 allows ~6
 * connections per host across all tabs). Carries:
 *  - workflow live-sync events (`hello`, `workflow.*`, `draft.updated`, `comments.changed`)
 *  - active-task events (`active:snapshot` / `active:upsert` / `active:removed`)
 * Protected by the `/api/*` session auth hook in server.ts. No replay buffer: clients resync
 * via REST after (re)connect (signalled by `hello`; `active:snapshot` follows it).
 */
export function registerEventRoutes(app: FastifyInstance): void {
  app.get('/api/events/stream', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const write = (msg: WorkflowStreamMessage | ActiveTasksStreamEvent) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(msg)}\n\n`);
    };

    write({ type: 'hello', at: nowIso() });
    const tasks = runRegistry.listTasks();
    write({ type: 'active:snapshot', active: tasks.active, recent: tasks.recent });

    const unsubscribeWorkflow = subscribeWorkflowEvents(write);
    const unsubscribeTasks = runRegistry.subscribeGlobal(write);
    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(': keep-alive\n\n');
    }, 25_000);
    heartbeat.unref?.();

    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribeWorkflow();
      unsubscribeTasks();
    });

    return reply;
  });
}
