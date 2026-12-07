import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type {
  WorkflowGraph,
  WorkflowVersion,
  WorkflowVersionDiff,
  WorkflowVersionSummary,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { workflows, workflowVersions } from '../db/schema.js';

function rowToVersion(row: typeof workflowVersions.$inferSelect): WorkflowVersion {
  return {
    id: row.id,
    workflowId: row.workflowId,
    versionNumber: row.versionNumber,
    name: row.name,
    graph: JSON.parse(row.graphJson) as WorkflowGraph,
    changeSummary: row.changeSummary,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

const DEFAULT_VERSION_KEEP = 50;

/** WORKFLOW_VERSION_KEEP: default 50, 0 = keep all, otherwise floored and clamped to [5, 10000]. Read at call time. */
export function getWorkflowVersionKeep(): number {
  const raw = process.env.WORKFLOW_VERSION_KEEP;
  if (raw === undefined || raw.trim() === '') return DEFAULT_VERSION_KEEP;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_VERSION_KEEP;
  const floored = Math.floor(n);
  if (floored === 0) return 0;
  return Math.min(10000, Math.max(5, floored));
}

function stripPositions(graph: WorkflowGraph): string {
  return JSON.stringify({
    ...graph,
    nodes: graph.nodes.map((n) => {
      const { position: _position, ...rest } = n;
      return rest;
    }),
  });
}

/** True when the graphs differ only in node positions (a canvas drag). */
export function isLayoutOnlyChange(prev: WorkflowGraph, next: WorkflowGraph): boolean {
  return stripPositions(prev) === stripPositions(next);
}

export async function getLatestWorkflowVersionNumber(
  ctx: DbContext,
  workflowId: string
): Promise<number> {
  const row = await ctx.db
    .select({ max: sql<number | null>`max(${workflowVersions.versionNumber})` })
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowId, workflowId))
    .get();
  return row?.max ?? 0;
}

export async function createWorkflowVersion(
  ctx: DbContext,
  params: {
    workflowId: string;
    name: string;
    graph: WorkflowGraph;
    changeSummary?: string;
    createdBy?: string | null;
  }
): Promise<WorkflowVersion> {
  const nextVersion = (await getLatestWorkflowVersionNumber(ctx, params.workflowId)) + 1;
  const id = `wfv_${nanoid(12)}`;
  const now = new Date().toISOString();

  await ctx.db
    .insert(workflowVersions)
    .values({
      id,
      workflowId: params.workflowId,
      versionNumber: nextVersion,
      name: params.name,
      graphJson: JSON.stringify(params.graph),
      nodeCount: params.graph.nodes.length,
      edgeCount: params.graph.edges.length,
      changeSummary: params.changeSummary ?? '',
      createdBy: params.createdBy ?? 'human',
      createdAt: now,
    })
    .run();

  const keep = getWorkflowVersionKeep();
  if (keep > 0) {
    await ctx.db
      .delete(workflowVersions)
      .where(
        and(
          eq(workflowVersions.workflowId, params.workflowId),
          lte(workflowVersions.versionNumber, nextVersion - keep)
        )
      )
      .run();
  }

  return {
    id,
    workflowId: params.workflowId,
    versionNumber: nextVersion,
    name: params.name,
    graph: params.graph,
    changeSummary: params.changeSummary ?? '',
    createdBy: params.createdBy ?? 'human',
    createdAt: now,
  };
}

export function toVersionSummary(version: WorkflowVersion): WorkflowVersionSummary {
  const { graph, ...meta } = version;
  return { ...meta, nodeCount: graph.nodes.length, edgeCount: graph.edges.length };
}

/** Metadata only: never selects graph_json (it can be tens of MB per version). */
export async function listWorkflowVersions(
  ctx: DbContext,
  workflowId: string
): Promise<WorkflowVersionSummary[]> {
  const rows = await ctx.db
    .select({
      id: workflowVersions.id,
      workflowId: workflowVersions.workflowId,
      versionNumber: workflowVersions.versionNumber,
      name: workflowVersions.name,
      nodeCount: workflowVersions.nodeCount,
      edgeCount: workflowVersions.edgeCount,
      changeSummary: workflowVersions.changeSummary,
      createdBy: workflowVersions.createdBy,
      createdAt: workflowVersions.createdAt,
    })
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowId, workflowId))
    .orderBy(desc(workflowVersions.versionNumber))
    .all();
  return rows.map((r) => ({ ...r, nodeCount: r.nodeCount ?? 0, edgeCount: r.edgeCount ?? 0 }));
}

export async function getWorkflowVersionById(
  ctx: DbContext,
  workflowId: string,
  versionId: string
): Promise<WorkflowVersion | null> {
  const row = await ctx.db
    .select()
    .from(workflowVersions)
    .where(eq(workflowVersions.id, versionId))
    .get();
  if (!row || row.workflowId !== workflowId) return null;
  return rowToVersion(row);
}

export function diffWorkflowVersions(
  fromVer: WorkflowVersion,
  toVer: WorkflowVersion
): WorkflowVersionDiff {
  const fromNodes = new Map(fromVer.graph.nodes.map((n) => [n.id, n]));
  const toNodes = new Map(toVer.graph.nodes.map((n) => [n.id, n]));

  const addedNodes: WorkflowVersionDiff['addedNodes'] = [];
  const removedNodes: WorkflowVersionDiff['removedNodes'] = [];
  const modifiedNodes: WorkflowVersionDiff['modifiedNodes'] = [];

  for (const [id, n] of toNodes.entries()) {
    const prev = fromNodes.get(id);
    if (!prev) {
      addedNodes.push({ id: n.id, label: n.data.label, type: n.type });
      continue;
    }
    const changes: string[] = [];
    if (prev.data.label !== n.data.label) {
      changes.push(`Label: "${prev.data.label}" → "${n.data.label}"`);
    }
    if (Boolean(prev.data.disabled) !== Boolean(n.data.disabled)) {
      changes.push(n.data.disabled ? 'Node muted (disabled)' : 'Node unmuted (enabled)');
    }
    if (JSON.stringify(prev.data.pinnedOutput) !== JSON.stringify(n.data.pinnedOutput)) {
      changes.push(
        n.data.pinnedOutput !== undefined ? 'Pinned output updated' : 'Pinned output cleared'
      );
    }
    if (JSON.stringify(prev.data.config) !== JSON.stringify(n.data.config)) {
      // List changed top-level config keys
      const allKeys = new Set([
        ...Object.keys(prev.data.config ?? {}),
        ...Object.keys(n.data.config ?? {}),
      ]);
      const diffKeys = Array.from(allKeys).filter(
        (k) => JSON.stringify(prev.data.config?.[k]) !== JSON.stringify(n.data.config?.[k])
      );
      changes.push(`Config changed: ${diffKeys.slice(0, 6).join(', ')}${diffKeys.length > 6 ? '…' : ''}`);
    }
    if (changes.length > 0) {
      modifiedNodes.push({ id: n.id, label: n.data.label, type: n.type, changes });
    }
  }

  for (const [id, prev] of fromNodes.entries()) {
    if (!toNodes.has(id)) {
      removedNodes.push({ id: prev.id, label: prev.data.label, type: prev.type });
    }
  }

  const edgeKey = (e: WorkflowGraph['edges'][number]) =>
    `${e.source}:${e.sourceHandle ?? ''}->${e.target}:${e.targetHandle ?? ''}`;
  const fromEdgeSet = new Set(fromVer.graph.edges.map(edgeKey));
  const toEdgeSet = new Set(toVer.graph.edges.map(edgeKey));

  let edgesAdded = 0;
  let edgesRemoved = 0;
  for (const k of toEdgeSet) {
    if (!fromEdgeSet.has(k)) edgesAdded += 1;
  }
  for (const k of fromEdgeSet) {
    if (!toEdgeSet.has(k)) edgesRemoved += 1;
  }

  return {
    fromVersion: fromVer.versionNumber,
    toVersion: toVer.versionNumber,
    addedNodes,
    removedNodes,
    modifiedNodes,
    edgesAdded,
    edgesRemoved,
  };
}

export async function rollbackWorkflowToVersion(
  ctx: DbContext,
  workflowId: string,
  versionId: string,
  actor?: string | null
): Promise<{ version: WorkflowVersionSummary; restoredGraph: WorkflowGraph } | null> {
  const target = await getWorkflowVersionById(ctx, workflowId, versionId);
  if (!target) return null;

  const existingWf = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, workflowId))
    .get();
  if (!existingWf) return null;

  const now = new Date().toISOString();
  await ctx.db
    .update(workflows)
    .set({
      name: target.name,
      graphJson: JSON.stringify(target.graph),
      revision: sql`${workflows.revision} + 1`,
      updatedAt: now,
    })
    .where(eq(workflows.id, workflowId))
    .run();

  const newVer = await createWorkflowVersion(ctx, {
    workflowId,
    name: target.name,
    graph: target.graph,
    changeSummary: `Rolled back to v${target.versionNumber}`,
    createdBy: actor ?? 'human',
  });

  return { version: toVersionSummary(newVer), restoredGraph: target.graph };
}
