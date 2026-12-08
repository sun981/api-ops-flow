import {
  CustomNodeInstanceConfigSchema,
  DbOperationConfigSchema,
  ExcelInputConfigSchema,
  HttpRequestConfigSchema,
  isMutatingDbOperation,
  type ExecutionMode,
  type WorkflowGraph,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { getCustomNodeById } from '../services/customNodeService.js';
import { getActiveRiskNodeIds } from './graphPlanner.js';

/**
 * PROD guardrails (Issue #10 PR 3): mutating-action risk inspection (including actions
 * hidden inside nested Composite Components) and recursive Custom Node approval checks.
 * This module must never import from `executor.ts`.
 */

export interface ProdRiskAction {
  nodeId: string;
  label: string;
  method: string;
  path: string;
}

export function inspectProdRisk(graph: WorkflowGraph, mode: ExecutionMode, targetNodeId?: string) {
  if (mode === 'dry_run') {
    return {
      hasMutatingRequests: false,
      mutatingActions: [] as ProdRiskAction[],
      estimatedRows: 0,
    };
  }
  const activeIds = getActiveRiskNodeIds(graph, mode, targetNodeId);

  const mutatingActions: ProdRiskAction[] = [];
  for (const n of graph.nodes) {
    if (!activeIds.has(n.id)) continue;
    if (n.type === 'http_request') {
      const cfg = HttpRequestConfigSchema.parse(n.data.config);
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(cfg.method)) {
        mutatingActions.push({
          nodeId: n.id,
          label: n.data.label,
          method: cfg.method,
          path: cfg.path,
        });
      }
    } else if (n.type === 'db_operation') {
      const cfg = DbOperationConfigSchema.parse(n.data.config);
      if (isMutatingDbOperation(cfg)) {
        mutatingActions.push({
          nodeId: n.id,
          label: n.data.label,
          method: `DB ${cfg.operation.toUpperCase()}`,
          path:
            cfg.operation === 'raw_sql'
              ? cfg.rawSql.replace(/\s+/g, ' ').slice(0, 64)
              : cfg.table || '(table)',
        });
      }
    }
  }

  const excelNode = graph.nodes.find((n) => activeIds.has(n.id) && n.type === 'excel_input');
  let estimatedRows = 1;
  if (excelNode) {
    const cfg = ExcelInputConfigSchema.parse(excelNode.data.config);
    estimatedRows = mode === 'test_first_row' ? Math.min(1, cfg.rows.length) : cfg.rows.length;
  }

  return {
    hasMutatingRequests: mutatingActions.length > 0,
    mutatingActions,
    estimatedRows,
  };
}

/**
 * Deep async PROD risk inspector: inspects top-level HTTP & DB mutations AND
 * recursively inspects inside every Composite Component's `subGraph` so mutating
 * actions can never be hidden inside a Component to bypass the PROD 409 guard.
 */
export async function inspectProdRiskDeep(
  ctx: DbContext,
  graph: WorkflowGraph,
  mode: ExecutionMode,
  targetNodeId?: string
): Promise<{
  hasMutatingRequests: boolean;
  mutatingActions: ProdRiskAction[];
  estimatedRows: number;
}> {
  const base = inspectProdRisk(graph, mode, targetNodeId);
  if (mode === 'dry_run') return base;

  const activeIds = getActiveRiskNodeIds(graph, mode, targetNodeId);

  const actions: ProdRiskAction[] = [...base.mutatingActions];

  const scanCompositeGraph = async (
    subGraph: WorkflowGraph,
    labelPrefix: string,
    visitedIds: Set<string>,
    depth: number
  ) => {
    if (depth > 6) return;
    for (const inner of subGraph.nodes) {
      if (inner.type === 'sticky_note' || inner.data.disabled) continue;
      if (inner.type === 'http_request') {
        const cfg = HttpRequestConfigSchema.parse(inner.data.config);
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(cfg.method)) {
          actions.push({
            nodeId: `${labelPrefix}:${inner.id}`,
            label: `${labelPrefix} › ${inner.data.label}`,
            method: cfg.method,
            path: cfg.path,
          });
        }
      } else if (inner.type === 'db_operation') {
        const cfg = DbOperationConfigSchema.parse(inner.data.config);
        if (isMutatingDbOperation(cfg)) {
          actions.push({
            nodeId: `${labelPrefix}:${inner.id}`,
            label: `${labelPrefix} › ${inner.data.label}`,
            method: `DB ${cfg.operation.toUpperCase()}`,
            path:
              cfg.operation === 'raw_sql'
                ? cfg.rawSql.replace(/\s+/g, ' ').slice(0, 64)
                : cfg.table || '(table)',
          });
        }
      } else if (inner.type === 'custom_node') {
        const inst = CustomNodeInstanceConfigSchema.parse(inner.data.config);
        if (inst.customNodeId && !visitedIds.has(inst.customNodeId)) {
          const def = await getCustomNodeById(ctx, inst.customNodeId);
          if (def?.kind === 'composite' && def.subGraph) {
            const nextVisited = new Set(visitedIds);
            nextVisited.add(def.id);
            await scanCompositeGraph(
              def.subGraph,
              `${labelPrefix} › ${inner.data.label}`,
              nextVisited,
              depth + 1
            );
          }
        }
      }
    }
  };

  for (const n of graph.nodes) {
    if (!activeIds.has(n.id) || n.type !== 'custom_node') continue;
    const inst = CustomNodeInstanceConfigSchema.parse(n.data.config);
    if (!inst.customNodeId) continue;
    const def = await getCustomNodeById(ctx, inst.customNodeId);
    if (def?.kind === 'composite' && def.subGraph) {
      await scanCompositeGraph(def.subGraph, n.data.label, new Set([def.id]), 1);
    }
  }

  return {
    hasMutatingRequests: actions.length > 0,
    mutatingActions: actions,
    estimatedRows: base.estimatedRows,
  };
}

export async function assertCustomNodesApprovedRecursive(
  ctx: DbContext,
  graph: WorkflowGraph,
  visited = new Set<string>(),
  depth = 0
): Promise<void> {
  if (depth > 8) return;
  for (const n of graph.nodes) {
    if (n.type !== 'custom_node' || n.data.disabled) continue;
    const cfg = CustomNodeInstanceConfigSchema.parse(n.data.config);
    if (!cfg.customNodeId || visited.has(cfg.customNodeId)) continue;
    visited.add(cfg.customNodeId);
    const def = await getCustomNodeById(ctx, cfg.customNodeId);
    if (!def) {
      throw new Error(`Custom node "${cfg.customNodeId}" not found.`);
    }
    if (def.reviewStatus !== 'approved') {
      throw new Error(
        `Custom node "${def.name}" is "${def.reviewStatus}" and cannot run on PROD until approved by a human.`
      );
    }
    if (def.kind === 'composite' && def.subGraph) {
      await assertCustomNodesApprovedRecursive(ctx, def.subGraph, visited, depth + 1);
    }
  }
}
