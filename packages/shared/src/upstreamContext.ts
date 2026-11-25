import {
  appendPathSegment,
  extractTemplateExpressions,
  flattenObjectPaths,
  formatSamplePreview,
  getByPath,
  parsePathSegments,
  setByPath,
  type VariableSuggestion,
} from './expression.js';
import { analyzeLoopScopes, type LoopScopeInfo } from './loopScope.js';
import type {
  ExcelInputConfig,
  FieldMapperConfig,
  ManualFormConfig,
  MergeConfig,
  NodeType,
} from './types.js';

export interface UpstreamGraphNode {
  id: string;
  type: NodeType;
  label: string;
  config: Record<string, unknown>;
}

export interface UpstreamGraphEdge {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface VariableNodeGroup {
  id: string;
  kind: 'input' | 'loop' | 'parent_loop' | 'upstream_node' | 'other_node';
  title: string;
  subtitle?: string;
  nodeId?: string;
  nodeType: NodeType | 'input_scope';
  badge?: string;
  hasLiveData: boolean;
  distance?: number;
  suggestions: VariableSuggestion[];
}

export interface UpstreamChainNode {
  id: string;
  label: string;
  type: NodeType;
  distance: number;
  hasLiveData: boolean;
}

export interface UpstreamAnalysisResult {
  groups: VariableNodeGroup[];
  flatSuggestions: VariableSuggestion[];
  chainPath: UpstreamChainNode[];
  enclosingLoops: LoopScopeInfo[];
  immediateParent: {
    id: string;
    label: string;
    type: NodeType;
    sourceHandle?: string | null;
  } | null;
  previewContext: Record<string, unknown>;
  nodeLabelById: Record<string, string>;
  nodeTypeById: Record<string, NodeType>;
  upstreamNodeIds: string[];
}

export interface ExpressionRefInfo {
  raw: string;
  rootKey: string;
  sourceNodeId?: string;
  sourceLabel: string;
  sourceType: NodeType | 'input_scope' | 'unknown';
  fieldPath: string;
  resolvedValue: unknown;
  isResolved: boolean;
  isUnknownNode: boolean;
}

/**
 * Shared contract between Backend executor and Frontend live preview:
 * derives the natural "flowing input" (`{{input}}` / `{{$input}}`) passed
 * to the next connected node in a chain `A -> B -> C`.
 */
export function deriveFlowOutput(
  nodeType: NodeType,
  nodeOutput: unknown,
  opts?: { viaHandle?: string | null; insideLoop?: boolean }
): unknown {
  if (nodeOutput === undefined || nodeOutput === null) return nodeOutput;

  if (nodeType === 'loop') {
    if (opts?.viaHandle === 'done') {
      return nodeOutput;
    }
    if (typeof nodeOutput === 'object' && 'item' in (nodeOutput as Record<string, unknown>)) {
      return (nodeOutput as { item: unknown }).item;
    }
    return nodeOutput;
  }

  if (nodeType === 'http_request' || nodeType === 'merge' || nodeType === 'export_excel') {
    return nodeOutput;
  }

  if (typeof nodeOutput === 'object' && !Array.isArray(nodeOutput)) {
    const obj = nodeOutput as Record<string, unknown>;
    if (nodeType === 'manual_form') {
      return obj.item ?? (Array.isArray(obj.rows) ? obj.rows[0] : undefined) ?? nodeOutput;
    }
    if (nodeType === 'excel_input') {
      return (Array.isArray(obj.rows) ? obj.rows[0] : undefined) ??
        (Array.isArray(obj.items) ? obj.items[0] : undefined) ??
        nodeOutput;
    }
    if (nodeType === 'field_mapper') {
      if (opts?.insideLoop) {
        return obj.item ?? (Array.isArray(obj.items) ? obj.items[0] : undefined) ?? nodeOutput;
      }
      return obj.item ?? (Array.isArray(obj.items) ? obj.items[0] : undefined) ?? nodeOutput;
    }
    if (nodeType === 'code' || nodeType === 'custom_node') {
      if (opts?.insideLoop) {
        return obj.item !== undefined ? obj.item : obj.result !== undefined ? obj.result : nodeOutput;
      }
      if (obj.item !== undefined) return obj.item;
      if (Array.isArray(obj.items) && obj.items.length > 0) return obj.items[0];
      if (obj.result !== undefined) return obj.result;
      return nodeOutput;
    }
  }

  return nodeOutput;
}

/**
 * Infers sample data for nodes whose output shape is already known from
 * their static configuration (even before the user clicks Run).
 */
export function inferStaticNodeOutput(node: UpstreamGraphNode): unknown {
  switch (node.type) {
    case 'excel_input': {
      const cfg = node.config as Partial<ExcelInputConfig>;
      const cols = Array.isArray(cfg.columns) ? cfg.columns : [];
      const rows = Array.isArray(cfg.rows) ? cfg.rows : [];
      if (rows.length > 0) {
        return {
          fileName: cfg.fileName ?? 'spreadsheet',
          sheetName: cfg.sheetName ?? '',
          columns: cols,
          rows,
          items: rows,
        };
      }
      if (cols.length > 0) {
        const sampleRow: Record<string, unknown> = {};
        for (const c of cols) sampleRow[c] = `(${c})`;
        return {
          fileName: cfg.fileName ?? 'spreadsheet',
          sheetName: cfg.sheetName ?? '',
          columns: cols,
          rows: [sampleRow],
          items: [sampleRow],
        };
      }
      return undefined;
    }

    case 'manual_form': {
      const cfg = node.config as Partial<ManualFormConfig>;
      let record: Record<string, unknown> = {};
      if (cfg.mode === 'json') {
        try {
          const parsed = JSON.parse(cfg.rawJson ?? '{}');
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            record = parsed as Record<string, unknown>;
          }
        } catch {
          record = {};
        }
      } else {
        for (const f of cfg.fields ?? []) {
          if (!f.name?.trim()) continue;
          if (f.type === 'number') record[f.name] = f.value === '' ? 0 : Number(f.value);
          else if (f.type === 'boolean') record[f.name] = String(f.value).toLowerCase() === 'true';
          else record[f.name] = f.value;
        }
      }
      if (Object.keys(record).length === 0) return undefined;
      return {
        ...record,
        item: record,
        items: [record],
        rows: [record],
      };
    }

    case 'field_mapper': {
      const cfg = node.config as Partial<FieldMapperConfig>;
      const activeFields = (cfg.targetFields ?? []).filter((f) => f.included !== false);
      if (activeFields.length === 0) return undefined;
      const sampleObj: Record<string, unknown> = {};
      for (const f of activeFields) {
        const val =
          f.sampleValue !== undefined
            ? f.sampleValue
            : f.type === 'number'
              ? 0
              : f.type === 'boolean'
                ? true
                : f.type === 'array'
                  ? []
                  : f.type === 'object'
                    ? {}
                    : `(${f.path})`;
        setByPath(sampleObj, f.path, val);
      }
      return {
        ...sampleObj,
        item: sampleObj,
        items: [sampleObj],
        rows: [sampleObj],
      };
    }

    case 'if_condition':
      return { passed: true, branch: 'true' };

    case 'merge': {
      const cfg = node.config as Partial<MergeConfig>;
      const out: Record<string, unknown> = {
        status: 'success',
        httpStatus: 200,
      };
      for (const ef of cfg.extraFields ?? []) {
        if (ef.key?.trim()) {
          out[ef.key.trim()] = ef.expression || '(extracted)';
        }
      }
      return out;
    }

    default:
      return undefined;
  }
}

/**
 * Resolves the sample item emitted by a Loop node (by inspecting its upstream
 * source node or `sourceExpression`).
 */
function resolveSampleLoopItem(
  loopNode: UpstreamGraphNode,
  nodesById: Map<string, UpstreamGraphNode>,
  edges: readonly UpstreamGraphEdge[],
  effectiveOutputs: Map<string, unknown>,
  previewCtx: Record<string, unknown>
): { item: unknown; originalRow: Record<string, unknown> | null; hasLiveData: boolean } {
  const sourceExpr = String(loopNode.config?.sourceExpression ?? '').trim();
  if (sourceExpr) {
    const cleaned = sourceExpr.replace(/^\{\{\s*|\s*\}\}$/g, '').trim();
    const resolved = getByPath(previewCtx, cleaned);
    if (Array.isArray(resolved) && resolved.length > 0) {
      const first = resolved[0];
      return {
        item: first,
        originalRow:
          typeof first === 'object' && first !== null && !Array.isArray(first)
            ? (first as Record<string, unknown>)
            : null,
        hasLiveData: true,
      };
    }
  }

  const incoming = edges.filter((e) => e.target === loopNode.id);
  const srcEdge = incoming[0];
  if (!srcEdge) {
    return { item: undefined, originalRow: null, hasLiveData: false };
  }

  const srcNode = nodesById.get(srcEdge.source);
  const srcOut = effectiveOutputs.get(srcEdge.source);
  let item: unknown = undefined;
  let originalRow: Record<string, unknown> | null = null;

  if (Array.isArray(srcOut)) {
    item = srcOut[0];
  } else if (srcOut && typeof srcOut === 'object') {
    const o = srcOut as Record<string, unknown>;
    if (Array.isArray(o.items) && o.items.length > 0) item = o.items[0];
    else if (Array.isArray(o.rows) && o.rows.length > 0) item = o.rows[0];
    else if (o.item !== undefined) item = o.item;
    else if (o.body && typeof o.body === 'object') {
      const body = o.body as Record<string, unknown>;
      if (Array.isArray(body)) item = body[0];
      else if (Array.isArray(body.items)) item = body.items[0];
      else if (body.data && typeof body.data === 'object' && Array.isArray((body.data as Record<string, unknown>).items)) {
        item = (body.data as { items: unknown[] }).items[0];
      }
    }

    if (Array.isArray(o.originalRows) && o.originalRows.length > 0) {
      const r0 = o.originalRows[0];
      if (r0 && typeof r0 === 'object' && !Array.isArray(r0)) {
        originalRow = r0 as Record<string, unknown>;
      }
    }
  }

  // Walk upstream of loop's source to find original Excel/Form row if Field Mapper/Code sits before Loop
  if (!originalRow) {
    const visited = new Set<string>([loopNode.id]);
    const queue = [srcEdge.source];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      if (visited.has(curId)) continue;
      visited.add(curId);
      const curNode = nodesById.get(curId);
      if (curNode?.type === 'excel_input') {
        const cfg = curNode.config as Partial<ExcelInputConfig>;
        if (Array.isArray(cfg.rows) && cfg.rows.length > 0) {
          originalRow = cfg.rows[0];
          break;
        }
        if (Array.isArray(cfg.columns) && cfg.columns.length > 0) {
          const stub: Record<string, unknown> = {};
          for (const c of cfg.columns) stub[c] = '';
          originalRow = stub;
          break;
        }
      } else if (curNode?.type === 'manual_form') {
        const staticOut = inferStaticNodeOutput(curNode) as { item?: Record<string, unknown> } | undefined;
        if (staticOut?.item) {
          originalRow = staticOut.item;
          break;
        }
      }
      for (const e of edges) {
        if (e.target === curId && !visited.has(e.source)) {
          queue.push(e.source);
        }
      }
    }
  }

  if (!originalRow && item && typeof item === 'object' && !Array.isArray(item)) {
    originalRow = item as Record<string, unknown>;
  }

  const hasLiveData = Boolean(
    srcNode &&
      (effectiveOutputs.has(srcNode.id) &&
        (srcNode.type === 'excel_input'
          ? ((srcNode.config as Partial<ExcelInputConfig>).rows?.length ?? 0) > 0
          : true))
  );

  return { item, originalRow, hasLiveData };
}

function tagSuggestions(
  list: VariableSuggestion[],
  sourceNodeId: string | undefined,
  sourceNodeLabel: string
): VariableSuggestion[] {
  return list.map((s) => ({
    ...s,
    sourceNodeId,
    sourceNodeLabel,
  }));
}

function buildFallbackSuggestionsForNode(node: UpstreamGraphNode): VariableSuggestion[] {
  const id = node.id;
  const label = node.label;
  switch (node.type) {
    case 'http_request':
      return tagSuggestions(
        [
          {
            path: `${id}.status`,
            fieldPath: 'status',
            expression: `{{${id}.status}}`,
            samplePreview: 'HTTP status code (e.g. 200, 201)',
            valueType: 'number',
          },
          {
            path: `${id}.ok`,
            fieldPath: 'ok',
            expression: `{{${id}.ok}}`,
            samplePreview: 'true when status is 2xx',
            valueType: 'boolean',
          },
          {
            path: `${id}.body`,
            fieldPath: 'body',
            expression: `{{${id}.body}}`,
            samplePreview: 'Full response JSON body (Run node to see exact fields)',
            valueType: 'object',
          },
          {
            path: `${id}.body.data.id`,
            fieldPath: 'body.data.id',
            expression: `{{${id}.body.data.id}}`,
            samplePreview: 'Common response ID path (Run node to discover real keys)',
            valueType: 'string',
          },
          {
            path: `${id}.headers`,
            fieldPath: 'headers',
            expression: `{{${id}.headers}}`,
            samplePreview: 'Response HTTP headers',
            valueType: 'object',
          },
        ],
        id,
        label
      );

    case 'code':
    case 'custom_node':
      return tagSuggestions(
        [
          {
            path: `${id}.result`,
            fieldPath: 'result',
            expression: `{{${id}.result}}`,
            samplePreview: 'Returned value from script (Run node to inspect keys)',
            valueType: 'any',
          },
          {
            path: `${id}.item`,
            fieldPath: 'item',
            expression: `{{${id}.item}}`,
            samplePreview: 'Single transformed item',
            valueType: 'object',
          },
          {
            path: `${id}.items`,
            fieldPath: 'items',
            expression: `{{${id}.items}}`,
            samplePreview: 'Output items array',
            valueType: 'array',
          },
        ],
        id,
        label
      );

    case 'loop':
      return tagSuggestions(
        [
          {
            path: `${id}.items`,
            fieldPath: 'items',
            expression: `{{${id}.items}}`,
            samplePreview: 'All collected loop iteration results',
            valueType: 'array',
          },
          {
            path: `${id}.total`,
            fieldPath: 'total',
            expression: `{{${id}.total}}`,
            samplePreview: 'Total iterations',
            valueType: 'number',
          },
          {
            path: `${id}.successCount`,
            fieldPath: 'successCount',
            expression: `{{${id}.successCount}}`,
            samplePreview: 'Number of successful items',
            valueType: 'number',
          },
          {
            path: `${id}.failedCount`,
            fieldPath: 'failedCount',
            expression: `{{${id}.failedCount}}`,
            samplePreview: 'Number of failed items',
            valueType: 'number',
          },
        ],
        id,
        label
      );

    case 'if_condition':
      return tagSuggestions(
        [
          {
            path: `${id}.passed`,
            fieldPath: 'passed',
            expression: `{{${id}.passed}}`,
            samplePreview: 'true / false',
            valueType: 'boolean',
          },
          {
            path: `${id}.branch`,
            fieldPath: 'branch',
            expression: `{{${id}.branch}}`,
            samplePreview: '"true" or "false"',
            valueType: 'string',
          },
        ],
        id,
        label
      );

    default:
      return [];
  }
}

/**
 * Builds rich, n8n-style upstream variable groups, chain breadcrumb, and a
 * runtime-identical `previewContext` for any selected node on the canvas.
 */
export function analyzeUpstreamContext(
  nodes: readonly UpstreamGraphNode[],
  edges: readonly UpstreamGraphEdge[],
  selectedNodeId: string | null,
  liveNodeOutputs: Record<string, unknown>
): UpstreamAnalysisResult {
  const nodesById = new Map<string, UpstreamGraphNode>();
  const nodeLabelById: Record<string, string> = {};
  const nodeTypeById: Record<string, NodeType> = {};

  for (const n of nodes) {
    nodesById.set(n.id, n);
    nodeLabelById[n.id] = n.label || n.id;
    nodeTypeById[n.id] = n.type;
  }

  if (!selectedNodeId || !nodesById.has(selectedNodeId)) {
    return {
      groups: [],
      flatSuggestions: [],
      chainPath: [],
      enclosingLoops: [],
      immediateParent: null,
      previewContext: {},
      nodeLabelById,
      nodeTypeById,
      upstreamNodeIds: [],
    };
  }

  // 1. Reverse BFS to find ALL true upstream ancestors and their shortest hop distance
  const distanceById = new Map<string, number>();
  const queue: Array<{ id: string; dist: number }> = [{ id: selectedNodeId, dist: 0 }];
  while (queue.length > 0) {
    const { id, dist } = queue.shift()!;
    for (const edge of edges) {
      if (edge.target === id && edge.source !== selectedNodeId && nodesById.has(edge.source)) {
        const nextDist = dist + 1;
        const prev = distanceById.get(edge.source);
        if (prev === undefined || nextDist < prev) {
          distanceById.set(edge.source, nextDist);
          queue.push({ id: edge.source, dist: nextDist });
        }
      }
    }
  }

  // 2. Analyze enclosing loops using the shared engine loop scope analyzer
  const loopScopes = analyzeLoopScopes(
    nodes.map((n) => ({ id: n.id, type: n.type, label: n.label, config: n.config })),
    edges
  );
  // Innermost-first enclosing loops containing selectedNodeId
  const enclosingLoops = loopScopes
    .filter((s) => s.bodyNodeIds.includes(selectedNodeId))
    .sort((a, b) => b.depth - a.depth);
  const enclosingLoopIdSet = new Set(enclosingLoops.map((s) => s.loopNodeId));
  const isInsideLoop = enclosingLoops.length > 0;

  // 3. Build effective outputs (live runtime outputs preferred, static config inferred as fallback)
  const effectiveOutputs = new Map<string, unknown>();
  const liveSet = new Set<string>();
  const previewContext: Record<string, unknown> = {};
  const dollarNodeMap: Record<string, unknown> = {};
  previewContext.$node = dollarNodeMap;

  // Populate upstream nodes from farthest to nearest so nested/derived context builds naturally
  const upstreamOrderedFarthestFirst = Array.from(distanceById.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);

  for (const uid of upstreamOrderedFarthestFirst) {
    const uNode = nodesById.get(uid);
    if (!uNode) continue;

    if (liveNodeOutputs[uid] !== undefined) {
      effectiveOutputs.set(uid, liveNodeOutputs[uid]);
      liveSet.add(uid);
    } else {
      const inferred = inferStaticNodeOutput(uNode);
      if (inferred !== undefined) {
        effectiveOutputs.set(uid, inferred);
      }
    }

    const eff = effectiveOutputs.get(uid);
    if (eff !== undefined) {
      previewContext[uid] = eff;
      dollarNodeMap[uid] = eff;
      dollarNodeMap[uNode.label] = eff;
    }
  }

  // 4. Populate enclosing Loop contexts (outermost -> innermost so inner loops can read outer loop!)
  const loopSampleById = new Map<
    string,
    { item: unknown; originalRow: Record<string, unknown> | null; hasLiveData: boolean }
  >();
  const enclosingOutermostFirst = [...enclosingLoops].reverse();
  for (let i = 0; i < enclosingOutermostFirst.length; i++) {
    const scope = enclosingOutermostFirst[i];
    const loopNode = nodesById.get(scope.loopNodeId);
    if (!loopNode) continue;

    const sample = resolveSampleLoopItem(
      loopNode,
      nodesById,
      edges,
      effectiveOutputs,
      previewContext
    );
    loopSampleById.set(scope.loopNodeId, sample);

    const loopState = {
      item: sample.item,
      index: 0,
      rowNumber: 1,
      total: 1,
      originalRow: sample.originalRow,
      depth: scope.depth,
    };

    if (previewContext.loop) {
      previewContext.parentLoop = previewContext.loop;
    }
    previewContext.loop = loopState;
    previewContext[scope.loopNodeId] = loopState;
    dollarNodeMap[scope.loopNodeId] = loopState;
    dollarNodeMap[loopNode.label] = loopState;
    effectiveOutputs.set(scope.loopNodeId, loopState);
  }

  // 5. Resolve immediate parent (and transparent pass-through across If Condition) for `{{input}}`
  const directIncoming = edges.filter((e) => e.target === selectedNodeId && nodesById.has(e.source));
  const primaryEdge = directIncoming[0] ?? null;
  let immediateParent: UpstreamAnalysisResult['immediateParent'] = null;
  let effectiveInputSourceNode: UpstreamGraphNode | null = null;
  let effectiveInputHandle: string | null | undefined = primaryEdge?.sourceHandle;

  if (primaryEdge) {
    const directParentNode = nodesById.get(primaryEdge.source)!;
    immediateParent = {
      id: directParentNode.id,
      label: directParentNode.label,
      type: directParentNode.type,
      sourceHandle: primaryEdge.sourceHandle ?? null,
    };

    // Walk back through If Condition nodes to find the actual data producer for `{{input}}`
    let cursorNode: UpstreamGraphNode | undefined = directParentNode;
    let cursorHandle: string | null | undefined = primaryEdge.sourceHandle;
    const seen = new Set<string>([selectedNodeId]);
    while (cursorNode && cursorNode.type === 'if_condition' && !seen.has(cursorNode.id)) {
      seen.add(cursorNode.id);
      const prevEdge = edges.find((e) => e.target === cursorNode!.id && nodesById.has(e.source));
      if (!prevEdge) break;
      cursorNode = nodesById.get(prevEdge.source);
      cursorHandle = prevEdge.sourceHandle;
    }
    effectiveInputSourceNode = cursorNode ?? directParentNode;
    effectiveInputHandle = cursorHandle;
  }

  // Compute `previewContext.input` & `previewContext.$input`
  let inputPreviewVal: unknown = undefined;
  let inputHasLiveData = false;
  if (effectiveInputSourceNode) {
    if (
      effectiveInputSourceNode.type === 'loop' &&
      effectiveInputHandle !== 'done' &&
      enclosingLoopIdSet.has(effectiveInputSourceNode.id)
    ) {
      const sample = loopSampleById.get(effectiveInputSourceNode.id);
      inputPreviewVal = sample?.item;
      inputHasLiveData = Boolean(sample?.hasLiveData);
    } else {
      const rawOut = effectiveOutputs.get(effectiveInputSourceNode.id);
      inputPreviewVal = deriveFlowOutput(effectiveInputSourceNode.type, rawOut, {
        viaHandle: effectiveInputHandle,
        insideLoop: isInsideLoop,
      });
      inputHasLiveData = liveSet.has(effectiveInputSourceNode.id);
    }
  }
  if (inputPreviewVal !== undefined) {
    previewContext.input = inputPreviewVal;
    previewContext.$input = inputPreviewVal;
  }

  // 6. Assemble grouped Variable Suggestions (n8n style: Input -> Enclosing Loop(s) -> Upstream Nodes nearest-first)
  const groups: VariableNodeGroup[] = [];

  // Group A: Previous Node (`{{input}}`)
  if (effectiveInputSourceNode) {
    const inputSugs: VariableSuggestion[] = [];
    if (inputPreviewVal !== undefined) {
      flattenObjectPaths(inputPreviewVal, 'input', 4, inputSugs, 'input');
    } else if (effectiveInputSourceNode.type === 'http_request') {
      inputSugs.push(
        {
          path: 'input.status',
          fieldPath: 'status',
          expression: '{{input.status}}',
          samplePreview: 'HTTP status from previous node',
          valueType: 'number',
        },
        {
          path: 'input.body',
          fieldPath: 'body',
          expression: '{{input.body}}',
          samplePreview: 'Response body from previous node',
          valueType: 'object',
        },
        {
          path: 'input.body.data.id',
          fieldPath: 'body.data.id',
          expression: '{{input.body.data.id}}',
          samplePreview: 'Response ID field',
          valueType: 'string',
        }
      );
    } else {
      inputSugs.push({
        path: 'input',
        fieldPath: '(whole input)',
        expression: '{{input}}',
        samplePreview: `Output flowing from "${effectiveInputSourceNode.label}"`,
        valueType: 'any',
      });
    }

    groups.push({
      id: 'input',
      kind: 'input',
      title: `Previous Input (${effectiveInputSourceNode.label})`,
      subtitle:
        immediateParent && immediateParent.id !== effectiveInputSourceNode.id
          ? `input · via ${immediateParent.label}`
          : `input · direct from ${effectiveInputSourceNode.id}`,
      nodeId: effectiveInputSourceNode.id,
      nodeType: 'input_scope',
      badge: 'INPUT',
      hasLiveData: inputHasLiveData,
      distance: 1,
      suggestions: tagSuggestions(
        inputSugs,
        effectiveInputSourceNode.id,
        `Input (${effectiveInputSourceNode.label})`
      ),
    });
  }

  // Group B: Enclosing Loop(s) (ONLY when selectedNode is actually inside a Loop!)
  for (let i = 0; i < enclosingLoops.length; i++) {
    const scope = enclosingLoops[i];
    const loopNode = nodesById.get(scope.loopNodeId);
    if (!loopNode) continue;

    const isInnermost = i === 0;
    const isParentLoop = i === 1;
    const prefix = isInnermost ? 'loop' : isParentLoop ? 'parentLoop' : scope.loopNodeId;
    const sample = loopSampleById.get(scope.loopNodeId);
    const loopSugs: VariableSuggestion[] = [];

    if (sample?.item !== undefined) {
      flattenObjectPaths(sample.item, `${prefix}.item`, 4, loopSugs, prefix);
    } else {
      loopSugs.push({
        path: `${prefix}.item`,
        fieldPath: 'item',
        expression: `{{${prefix}.item}}`,
        samplePreview: 'Current item in loop',
        valueType: 'object',
      });
    }

    if (sample?.originalRow && Object.keys(sample.originalRow).length > 0) {
      for (const [col, val] of Object.entries(sample.originalRow)) {
        const fullPath = appendPathSegment(`${prefix}.originalRow`, col);
        loopSugs.push({
          path: fullPath,
          fieldPath: appendPathSegment('originalRow', col),
          expression: `{{${fullPath}}}`,
          samplePreview: formatSamplePreview(val),
          valueType: val === null ? 'null' : typeof val,
        });
      }
    }

    loopSugs.push(
      {
        path: `${prefix}.index`,
        fieldPath: 'index',
        expression: `{{${prefix}.index}}`,
        samplePreview: '0 (0-based index)',
        valueType: 'number',
      },
      {
        path: `${prefix}.rowNumber`,
        fieldPath: 'rowNumber',
        expression: `{{${prefix}.rowNumber}}`,
        samplePreview: '1 (1-based row number)',
        valueType: 'number',
      },
      {
        path: `${prefix}.total`,
        fieldPath: 'total',
        expression: `{{${prefix}.total}}`,
        samplePreview: 'Total items in loop',
        valueType: 'number',
      }
    );

    groups.push({
      id: isInnermost ? 'loop' : isParentLoop ? 'parentLoop' : `loop_${scope.loopNodeId}`,
      kind: isInnermost ? 'loop' : 'parent_loop',
      title: isInnermost
        ? `Current Loop: ${loopNode.label}`
        : `Outer Loop: ${loopNode.label}`,
      subtitle: `${prefix} · ${scope.loopNodeId} (depth ${scope.depth})`,
      nodeId: scope.loopNodeId,
      nodeType: 'loop',
      badge: isInnermost ? 'LOOP' : `OUTER L${scope.depth}`,
      hasLiveData: Boolean(sample?.hasLiveData),
      distance: distanceById.get(scope.loopNodeId),
      suggestions: tagSuggestions(loopSugs, scope.loopNodeId, loopNode.label),
    });
  }

  // Group C: Every Upstream Node Individually (nearest -> farthest: e.g. B, then A!)
  const upstreamNearestFirst = Array.from(distanceById.entries()).sort((a, b) => a[1] - b[1]);

  for (const [uid, dist] of upstreamNearestFirst) {
    const uNode = nodesById.get(uid);
    if (!uNode) continue;
    // Skip enclosing loop node if it was already added as `loop` / `parentLoop`?
    // Actually keep non-enclosing loops (e.g. a completed loop upstream via `done`), and for enclosing loops
    // the user already has `Current Loop` / `Outer Loop` right above.
    if (enclosingLoopIdSet.has(uid)) continue;

    const effOut = effectiveOutputs.get(uid);
    const hasLive = liveSet.has(uid);
    let nodeSugs: VariableSuggestion[] = [];

    if (effOut !== undefined) {
      flattenObjectPaths(effOut, uid, 4, nodeSugs, uid);
      nodeSugs = tagSuggestions(nodeSugs, uid, uNode.label);
    } else {
      nodeSugs = buildFallbackSuggestionsForNode(uNode);
    }

    groups.push({
      id: uid,
      kind: 'upstream_node',
      title: uNode.label || uid,
      subtitle: `${uid} · ${dist === 1 ? '1 step before' : `${dist} steps before`}`,
      nodeId: uid,
      nodeType: uNode.type,
      badge: dist === 1 ? 'PREV NODE' : `STEP -${dist}`,
      hasLiveData: hasLive,
      distance: dist,
      suggestions: nodeSugs,
    });
  }

  // Build chain breadcrumb (earliest -> nearest -> current)
  const chainPath: UpstreamChainNode[] = upstreamOrderedFarthestFirst.map((uid) => {
    const uNode = nodesById.get(uid)!;
    return {
      id: uid,
      label: uNode.label || uid,
      type: uNode.type,
      distance: distanceById.get(uid) ?? 1,
      hasLiveData: liveSet.has(uid),
    };
  });

  // Deduplicated flat suggestions for backward compatibility
  const seenExpr = new Set<string>();
  const flatSuggestions: VariableSuggestion[] = [];
  for (const g of groups) {
    for (const s of g.suggestions) {
      if (!seenExpr.has(s.expression)) {
        seenExpr.add(s.expression);
        flatSuggestions.push(s);
      }
    }
  }

  return {
    groups,
    flatSuggestions,
    chainPath,
    enclosingLoops,
    immediateParent,
    previewContext,
    nodeLabelById,
    nodeTypeById,
    upstreamNodeIds: upstreamNearestFirst.map(([id]) => id),
  };
}

/**
 * Inspects every `{{...}}` expression inside a string and maps each one back
 * to its human-readable source node label + live resolved value.
 */
export function describeExpressionReferences(
  template: string,
  analysis: UpstreamAnalysisResult
): ExpressionRefInfo[] {
  const exprs = extractTemplateExpressions(template);
  if (exprs.length === 0) return [];

  const upstreamSet = new Set(analysis.upstreamNodeIds);
  const enclosingIds = new Set(analysis.enclosingLoops.map((l) => l.loopNodeId));

  return exprs.map((raw) => {
    const segments = parsePathSegments(raw);
    const first = segments[0];
    const rootKey = first !== undefined ? String(first) : raw;
    const resolvedValue = getByPath(analysis.previewContext, raw);
    const isResolved = resolvedValue !== undefined;

    if (rootKey === 'input' || rootKey === '$input') {
      const parentLabel = analysis.immediateParent?.label;
      const fieldPath = segments.length > 1 ? segments.slice(1).join('.') : '(whole input)';
      return {
        raw,
        rootKey,
        sourceNodeId: analysis.immediateParent?.id,
        sourceLabel: parentLabel ? `Previous Input (${parentLabel})` : 'Previous Input',
        sourceType: 'input_scope',
        fieldPath,
        resolvedValue,
        isResolved,
        isUnknownNode: !analysis.immediateParent,
      };
    }

    if (rootKey === 'loop') {
      const inner = analysis.enclosingLoops[0];
      const fieldPath = segments.length > 1 ? segments.slice(1).join('.') : '(loop)';
      return {
        raw,
        rootKey,
        sourceNodeId: inner?.loopNodeId,
        sourceLabel: inner ? `Loop: ${inner.loopLabel}` : 'Current Loop',
        sourceType: 'loop',
        fieldPath,
        resolvedValue,
        isResolved,
        isUnknownNode: !inner && analysis.previewContext.loop === undefined,
      };
    }

    if (rootKey === 'parentLoop') {
      const outer = analysis.enclosingLoops[1];
      const fieldPath = segments.length > 1 ? segments.slice(1).join('.') : '(parentLoop)';
      return {
        raw,
        rootKey,
        sourceNodeId: outer?.loopNodeId,
        sourceLabel: outer ? `Outer Loop: ${outer.loopLabel}` : 'Outer Loop',
        sourceType: 'loop',
        fieldPath,
        resolvedValue,
        isResolved,
        isUnknownNode: !outer,
      };
    }

    if (rootKey === '$node' && segments.length >= 2) {
      const targetName = String(segments[1]);
      const matchedId =
        analysis.nodeLabelById[targetName] !== undefined
          ? targetName
          : Object.entries(analysis.nodeLabelById).find(([, lbl]) => lbl === targetName)?.[0];
      const fieldPath = segments.length > 2 ? segments.slice(2).join('.') : '(output)';
      return {
        raw,
        rootKey: '$node',
        sourceNodeId: matchedId,
        sourceLabel: matchedId ? analysis.nodeLabelById[matchedId] : targetName,
        sourceType: matchedId ? analysis.nodeTypeById[matchedId] : 'unknown',
        fieldPath,
        resolvedValue,
        isResolved,
        isUnknownNode: !matchedId || (!upstreamSet.has(matchedId) && !enclosingIds.has(matchedId)),
      };
    }

    if (analysis.nodeLabelById[rootKey] !== undefined) {
      const fieldPath = segments.length > 1 ? segments.slice(1).join('.') : '(output)';
      const isUpstream = upstreamSet.has(rootKey) || enclosingIds.has(rootKey);
      return {
        raw,
        rootKey,
        sourceNodeId: rootKey,
        sourceLabel: analysis.nodeLabelById[rootKey],
        sourceType: analysis.nodeTypeById[rootKey],
        fieldPath,
        resolvedValue,
        isResolved,
        isUnknownNode: !isUpstream,
      };
    }

    return {
      raw,
      rootKey,
      sourceLabel: rootKey,
      sourceType: 'unknown',
      fieldPath: segments.length > 1 ? segments.slice(1).join('.') : raw,
      resolvedValue,
      isResolved,
      isUnknownNode: true,
    };
  });
}
