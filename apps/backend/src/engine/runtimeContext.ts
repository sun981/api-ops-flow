import type {
  ExecutionSummary,
  WorkflowGraph,
  WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';

/**
 * Run-level state that top-level node handlers read from a running workflow
 * (Issue #10 PR 5). It replaces variables that `executeGraphAsync()` used to
 * capture by closure. The maps and sets are the orchestrator's own objects, shared
 * by reference: handlers write to them exactly as the inline code did.
 * This module must never import from `executor.ts`.
 */
export interface EngineRunContext {
  ctx: DbContext;
  graph: WorkflowGraph;
  /** Live summary of this run; handlers may set fields such as `exportFileName`. */
  summary: ExecutionSummary;
  executionId: string;
  signal: AbortSignal;
  webhookPayload: unknown;
  /** Top-level node outputs keyed by node id. */
  nodeOutputs: Record<string, unknown>;
  /** Original (pre-transform) rows per node, used to pair loop items with source rows. */
  nodeOriginalRows: Record<string, Record<string, unknown>[]>;
  /**
   * How many item logs this run has written so far (Issue #8 Stage 2). The logs themselves stay
   * in SQLite: `export_excel` reads them page by page in `execution_logs` mode, and `auto` mode
   * uses the count to pick that mode.
   */
  itemLogStats: { count: number };
  nodeById: Map<string, WorkflowNode>;
  topLevelEdges: WorkflowGraph['edges'];
  /** Top-level edges disabled by If/Switch branch pruning. */
  disabledTopEdgeIds: Set<string>;
}

/** An upstream collection (items/rows) carried along an edge, with the node that produced it. */
export interface CollectionCarry {
  output: unknown;
  sourceNodeId: string;
}

/** Per-node inputs the orchestrator resolves before dispatching a top-level node. */
export interface TopLevelNodeInput {
  node: WorkflowNode;
  incomingEdges: WorkflowGraph['edges'];
  primarySourceId: string | undefined;
  primarySourceOutput: unknown;
  primaryCollection: CollectionCarry | undefined;
  flowInput: unknown;
  nodeContext: Record<string, unknown>;
}

export interface TopLevelNodeResult {
  output: unknown;
  itemCount: number;
  nodeLogs: string[] | null;
}
