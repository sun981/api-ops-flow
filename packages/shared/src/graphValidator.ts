import type {
  CustomNodeInstanceConfig,
  FieldMapperConfig,
  HttpRequestConfig,
  IfConditionConfig,
  LoopConfig,
  MergeConfig,
  SetFieldsConfig,
  SwitchConfig,
} from './types.js';
import {
  analyzeUpstreamContext,
  describeExpressionReferences,
  type UpstreamGraphEdge,
  type UpstreamGraphNode,
} from './upstreamContext.js';

export interface GraphValidationIssue {
  nodeId: string;
  nodeLabel: string;
  severity: 'error' | 'warning';
  code:
    | 'broken_variable'
    | 'missing_connection'
    | 'missing_loop_body'
    | 'unmapped_required'
    | 'unbound_custom_node';
  message: string;
  field?: string;
}

function collectNodeExpressionFields(node: UpstreamGraphNode): Array<{ field: string; value: string }> {
  const cfg = node.config ?? {};
  const list: Array<{ field: string; value: string }> = [];

  switch (node.type) {
    case 'http_request': {
      const c = cfg as Partial<HttpRequestConfig>;
      if (c.path) list.push({ field: 'URL Path', value: c.path });
      if (c.method !== 'GET' && c.bodyMode === 'mapped' && c.bodyExpression) {
        list.push({ field: 'Body Expression', value: c.bodyExpression });
      }
      if (c.method !== 'GET' && c.bodyMode === 'json' && c.rawBody) {
        list.push({ field: 'JSON Body', value: c.rawBody });
      }
      if (c.method !== 'GET' && c.bodyMode === 'multipart') {
        for (const mf of c.multipartFields ?? []) {
          if (mf.enabled === false) continue;
          if (mf.type === 'text' && mf.value) {
            list.push({ field: `Form "${mf.key}"`, value: mf.value });
          } else if (mf.type === 'file') {
            if (mf.fileName) list.push({ field: `File "${mf.key}" Name`, value: mf.fileName });
            if (mf.fileSource === 'uploaded' && mf.fileId) {
              list.push({ field: `File "${mf.key}" ID`, value: mf.fileId });
            } else if (mf.fileSource === 'base64' && mf.base64Data) {
              list.push({ field: `File "${mf.key}" Base64`, value: mf.base64Data });
            } else if (mf.fileSource === 'url' && mf.fileUrl) {
              list.push({ field: `File "${mf.key}" URL`, value: mf.fileUrl });
            }
          }
        }
      }
      for (const q of c.queryParams ?? []) {
        if (q.enabled !== false && q.value) list.push({ field: `Query "${q.key}"`, value: q.value });
      }
      for (const h of c.headers ?? []) {
        if (h.enabled !== false && h.value) list.push({ field: `Header "${h.key}"`, value: h.value });
      }
      break;
    }
    case 'if_condition': {
      const c = cfg as Partial<IfConditionConfig>;
      (c.conditions ?? []).forEach((cond, idx) => {
        if (cond.left) list.push({ field: `Rule #${idx + 1} Left`, value: cond.left });
        if (cond.right) list.push({ field: `Rule #${idx + 1} Right`, value: cond.right });
      });
      break;
    }
    case 'switch': {
      const c = cfg as Partial<SwitchConfig>;
      if (c.valueExpression) list.push({ field: 'Switch Value', value: c.valueExpression });
      (c.cases ?? []).forEach((cs) => {
        if (cs.value) list.push({ field: `Case "${cs.label || cs.id}"`, value: cs.value });
      });
      break;
    }
    case 'set_fields': {
      const c = cfg as Partial<SetFieldsConfig>;
      for (const f of c.fields ?? []) {
        if (f.value) list.push({ field: `Field "${f.key}"`, value: f.value });
      }
      break;
    }
    case 'merge': {
      const c = cfg as Partial<MergeConfig>;
      for (const ef of c.extraFields ?? []) {
        if (ef.expression) list.push({ field: `Extra "${ef.key}"`, value: ef.expression });
      }
      break;
    }
    case 'loop': {
      const c = cfg as Partial<LoopConfig>;
      if (c.sourceExpression) list.push({ field: 'Source Array', value: c.sourceExpression });
      break;
    }
    case 'custom_node': {
      const c = cfg as Partial<CustomNodeInstanceConfig>;
      for (const [k, v] of Object.entries(c.params ?? {})) {
        if (typeof v === 'string' && v.includes('{{')) {
          list.push({ field: `Param "${k}"`, value: v });
        }
      }
      break;
    }
    default:
      break;
  }

  return list;
}

/**
 * Shared real-time Pre-Flight Graph Validator:
 * Detects broken/deleted variable references, missing HTTP connections,
 * empty Loops, unmapped required Field Mapper fields, and unbound Custom Nodes.
 */
export function validateWorkflowGraph(
  nodes: readonly UpstreamGraphNode[],
  edges: readonly UpstreamGraphEdge[],
  options?: { connectionIds?: Set<string>; liveNodeOutputs?: Record<string, unknown> }
): GraphValidationIssue[] {
  const issues: GraphValidationIssue[] = [];
  const liveOutputs = options?.liveNodeOutputs ?? {};

  for (const node of nodes) {
    if (node.type === 'sticky_note' || node.disabled) continue;

    // 1. Check broken/deleted/downstream variable expressions
    const exprFields = collectNodeExpressionFields(node);
    const hasTemplates = exprFields.some((f) => f.value.includes('{{'));
    if (hasTemplates) {
      const analysis = analyzeUpstreamContext(nodes, edges, node.id, liveOutputs);
      const seenRaw = new Set<string>();
      for (const ef of exprFields) {
        if (!ef.value.includes('{{')) continue;
        const refs = describeExpressionReferences(ef.value, analysis);
        for (const r of refs) {
          if (r.isUnknownNode && !seenRaw.has(`${ef.field}:${r.raw}`)) {
            seenRaw.add(`${ef.field}:${r.raw}`);
            issues.push({
              nodeId: node.id,
              nodeLabel: node.label,
              severity: 'error',
              code: 'broken_variable',
              field: ef.field,
              message: `${ef.field}: ตัวแปร "{{${r.raw}}}" อ้างถึงโหนดที่ถูกลบหรือไม่ได้อยู่ต้นน้ำ`,
            });
          }
        }
      }
    }

    // 2. HTTP Request connection/URL check
    if (node.type === 'http_request') {
      const cfg = node.config as Partial<HttpRequestConfig>;
      const pathStr = String(cfg.path ?? '').trim();
      const isAbsoluteUrl = /^https?:\/\//i.test(pathStr);
      if (!isAbsoluteUrl && !cfg.connectionId) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'error',
          code: 'missing_connection',
          field: 'Connection',
          message: 'ยังไม่ได้เลือก Connection และ URL ไม่ใช่ Full URL (http/https)',
        });
      } else if (
        cfg.connectionId &&
        options?.connectionIds &&
        options.connectionIds.size > 0 &&
        !options.connectionIds.has(cfg.connectionId)
      ) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'warning',
          code: 'missing_connection',
          field: 'Connection',
          message: `Connection "${cfg.connectionId}" ไม่พบในระบบ`,
        });
      }
    }

    // 3. Loop must have at least one outgoing `item` edge
    if (node.type === 'loop') {
      const hasItemEdge = edges.some(
        (e) => e.source === node.id && e.sourceHandle !== 'done'
      );
      if (!hasItemEdge) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'warning',
          code: 'missing_loop_body',
          message: 'ยังไม่ได้ต่อสายออกจากขา Item ของ Loop',
        });
      }
    }

    // 4. Field Mapper required target fields check
    if (node.type === 'field_mapper') {
      const cfg = node.config as Partial<FieldMapperConfig>;
      const mappings = cfg.mappings ?? [];
      for (const tf of cfg.targetFields ?? []) {
        if (!tf.included || !tf.required) continue;
        const rule = mappings.find((m) => m.targetPath === tf.path);
        const mapped =
          rule &&
          (rule.sourceColumn ||
            (rule.staticValue !== undefined && rule.staticValue !== '') ||
            rule.splitColumn ||
            (rule.concatColumns?.length ?? 0) > 0 ||
            (rule.defaultValue !== undefined && rule.defaultValue !== ''));
        if (!mapped) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'warning',
            code: 'unmapped_required',
            field: tf.path,
            message: `Required field "${tf.path}" ยังไม่ได้ map ค่า`,
          });
        }
      }
    }

    // 5. Custom Node bound definition check
    if (node.type === 'custom_node') {
      const cfg = node.config as Partial<CustomNodeInstanceConfig>;
      if (!cfg.customNodeId) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'error',
          code: 'unbound_custom_node',
          message: 'ยังไม่ได้เลือก Custom Node ที่ต้องการใช้งาน',
        });
      }
    }
  }

  return issues;
}
