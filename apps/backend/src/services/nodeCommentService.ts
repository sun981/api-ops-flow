import { and, asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type {
  NodeCommentAuthorType,
  NodeCommentSummary,
  WorkflowNodeComment,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflowNodeComments, workflows } from '../db/schema.js';
import { emitWorkflowEvent, nowIso } from './workflowEvents.js';

function rowToNodeComment(row: typeof workflowNodeComments.$inferSelect): WorkflowNodeComment {
  return {
    id: row.id,
    workflowId: row.workflowId,
    nodeId: row.nodeId,
    author: row.author || 'human',
    authorType: (row.authorType === 'agent' ? 'agent' : 'human') as NodeCommentAuthorType,
    body: row.body,
    pinned: Boolean(row.pinned),
    resolved: Boolean(row.resolved),
    resolvedBy: row.resolvedBy ?? null,
    resolvedAt: row.resolvedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listWorkflowNodeComments(
  ctx: DbContext,
  workflowId: string,
  nodeId?: string
): Promise<WorkflowNodeComment[]> {
  const rows = nodeId
    ? await ctx.db
        .select()
        .from(workflowNodeComments)
        .where(
          and(
            eq(workflowNodeComments.workflowId, workflowId),
            eq(workflowNodeComments.nodeId, nodeId)
          )
        )
        .orderBy(asc(workflowNodeComments.createdAt))
        .all()
    : await ctx.db
        .select()
        .from(workflowNodeComments)
        .where(eq(workflowNodeComments.workflowId, workflowId))
        .orderBy(asc(workflowNodeComments.createdAt))
        .all();

  return rows.map(rowToNodeComment);
}

export function buildNodeCommentSummaryMap(
  comments: WorkflowNodeComment[]
): Record<string, NodeCommentSummary> {
  const byNode: Record<string, WorkflowNodeComment[]> = {};
  for (const c of comments) {
    if (!byNode[c.nodeId]) byNode[c.nodeId] = [];
    byNode[c.nodeId].push(c);
  }

  const summaries: Record<string, NodeCommentSummary> = {};
  for (const [nodeId, list] of Object.entries(byNode)) {
    const unresolvedList = list.filter((c) => !c.resolved);
    const pinnedUnresolved = unresolvedList.filter((c) => c.pinned);
    const latest =
      pinnedUnresolved[pinnedUnresolved.length - 1] ??
      unresolvedList[unresolvedList.length - 1] ??
      list[list.length - 1] ??
      null;

    summaries[nodeId] = {
      total: list.length,
      unresolved: unresolvedList.length,
      pinnedCount: list.filter((c) => c.pinned).length,
      latestComment: latest
        ? {
            author: latest.author,
            authorType: latest.authorType,
            body: latest.body,
            createdAt: latest.createdAt,
            pinned: latest.pinned,
          }
        : null,
    };
  }
  return summaries;
}

export async function createWorkflowNodeComment(
  ctx: DbContext,
  input: {
    workflowId: string;
    nodeId: string;
    body: string;
    author?: string;
    authorType?: NodeCommentAuthorType;
    pinned?: boolean;
  }
): Promise<WorkflowNodeComment> {
  const wf = await ctx.db
    .select({ id: workflows.id })
    .from(workflows)
    .where(eq(workflows.id, input.workflowId))
    .get();
  if (!wf) {
    throw new Error(`Workflow "${input.workflowId}" not found`);
  }

  const body = String(input.body ?? '').trim();
  if (!body) {
    throw new Error('Comment body cannot be empty');
  }

  const now = new Date().toISOString();
  const id = `ncmt_${nanoid(10)}`;
  const authorType: NodeCommentAuthorType = input.authorType ?? 'human';
  const author = (input.author ?? '').trim() || (authorType === 'agent' ? 'AI Agent' : 'human');

  await ctx.db
    .insert(workflowNodeComments)
    .values({
      id,
      workflowId: input.workflowId,
      nodeId: input.nodeId,
      author,
      authorType,
      body,
      pinned: Boolean(input.pinned),
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const row = await ctx.db
    .select()
    .from(workflowNodeComments)
    .where(eq(workflowNodeComments.id, id))
    .get();
  emitWorkflowEvent({
    type: 'comments.changed',
    workflowId: input.workflowId,
    nodeId: input.nodeId,
    at: nowIso(),
    actorType: row?.authorType === 'agent' ? 'agent' : 'human',
  });
  return rowToNodeComment(row!);
}

export async function updateWorkflowNodeComment(
  ctx: DbContext,
  workflowId: string,
  commentId: string,
  input: {
    body?: string;
    pinned?: boolean;
    resolved?: boolean;
    actor?: string;
  }
): Promise<WorkflowNodeComment | null> {
  const existing = await ctx.db
    .select()
    .from(workflowNodeComments)
    .where(
      and(
        eq(workflowNodeComments.id, commentId),
        eq(workflowNodeComments.workflowId, workflowId)
      )
    )
    .get();
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextBody = input.body !== undefined ? input.body.trim() : existing.body;
  if (!nextBody) throw new Error('Comment body cannot be empty');

  const nextResolved = input.resolved !== undefined ? Boolean(input.resolved) : Boolean(existing.resolved);
  let nextResolvedBy = existing.resolvedBy;
  let nextResolvedAt = existing.resolvedAt;
  if (input.resolved !== undefined) {
    if (nextResolved) {
      nextResolvedBy = input.actor ?? 'human';
      nextResolvedAt = now;
    } else {
      nextResolvedBy = null;
      nextResolvedAt = null;
    }
  }

  await ctx.db
    .update(workflowNodeComments)
    .set({
      body: nextBody,
      pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing.pinned),
      resolved: nextResolved,
      resolvedBy: nextResolvedBy,
      resolvedAt: nextResolvedAt,
      updatedAt: now,
    })
    .where(eq(workflowNodeComments.id, commentId))
    .run();

  const updated = await ctx.db
    .select()
    .from(workflowNodeComments)
    .where(eq(workflowNodeComments.id, commentId))
    .get();
  if (updated) {
    emitWorkflowEvent({
      type: 'comments.changed',
      workflowId: updated.workflowId,
      nodeId: updated.nodeId,
      at: nowIso(),
      actorType: 'human',
    });
  }
  return updated ? rowToNodeComment(updated) : null;
}

export async function deleteWorkflowNodeComment(
  ctx: DbContext,
  workflowId: string,
  commentId: string
): Promise<boolean> {
  const existing = await ctx.db
    .select({ id: workflowNodeComments.id, nodeId: workflowNodeComments.nodeId })
    .from(workflowNodeComments)
    .where(
      and(
        eq(workflowNodeComments.id, commentId),
        eq(workflowNodeComments.workflowId, workflowId)
      )
    )
    .get();
  if (!existing) return false;

  await ctx.db.delete(workflowNodeComments).where(eq(workflowNodeComments.id, commentId)).run();
  emitWorkflowEvent({
    type: 'comments.changed',
    workflowId,
    nodeId: existing.nodeId,
    at: nowIso(),
    actorType: 'human',
  });
  return true;
}
