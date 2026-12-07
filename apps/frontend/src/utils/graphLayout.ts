import type { Edge, Node } from '@xyflow/react';
import { computeWorkflowAutoLayout } from '@api-ops/shared';
import type { CanvasNodeData } from '../components/WorkflowNodeCard';

/**
 * Waterfall + Nested-Loop-Aware Layered DAG Auto-Layout.
 * Delegates all coordinate math to `@api-ops/shared`'s `computeWorkflowAutoLayout`
 * so Frontend Canvas and Backend MCP auto-layout stay 100% identical.
 */
export function autoLayoutNodes(
  nodes: Node<CanvasNodeData>[],
  edges: Edge[]
): Node<CanvasNodeData>[] {
  if (nodes.length === 0) return nodes;

  const layoutMap = computeWorkflowAutoLayout(
    nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      label: n.data.label,
      position: n.position,
      config: n.data.config,
      measured: n.measured,
    })),
    edges.map((e) => ({
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
    }))
  );

  return nodes.map((n) => {
    const laid = layoutMap.get(n.id);
    if (!laid) return n;
    return {
      ...n,
      position: laid.position,
      ...(laid.resizedSection
        ? {
            data: {
              ...n.data,
              config: {
                ...n.data.config,
                width: laid.resizedSection.width,
                height: laid.resizedSection.height,
              },
            },
          }
        : {}),
    };
  });
}
