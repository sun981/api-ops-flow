import type {
  ComponentOutputConfig,
  ComponentPort,
  CustomNodeInstanceConfig,
  CustomNodeParam,
  DbOperationConfig,
  FieldMapperConfig,
  HttpRequestConfig,
  IfConditionConfig,
  LoopConfig,
  MergeConfig,
  NodeType,
  SetFieldsConfig,
  SqlQueryConfig,
  SwitchConfig,
} from './types.js';
import { analyzeLoopScopes } from './loopScope.js';
import { isValidSqlAlias, validateReadOnlySqlQuery } from './sqlQueryUtils.js';
import {
  analyzeUpstreamContext,
  describeExpressionReferences,
  type UpstreamGraphEdge,
  type UpstreamGraphNode,
} from './upstreamContext.js';

/** Node types that cannot run inside a Loop body. */
export const UNSUPPORTED_LOOP_BODY_NODE_TYPES = new Set<NodeType>([
  'export_excel',
  'excel_input',
  'component_input',
  'component_output',
]);

/** Node types that cannot run inside a Composite Component subgraph. */
export const UNSUPPORTED_COMPOSITE_NODE_TYPES = new Set<NodeType>([
  'loop',
  'export_excel',
  'excel_input',
]);

export interface GraphValidationIssue {
  nodeId: string;
  nodeLabel: string;
  severity: 'error' | 'warning';
  code:
    | 'broken_variable'
    | 'missing_connection'
    | 'missing_loop_body'
    | 'unmapped_required'
    | 'unbound_custom_node'
    | 'missing_table'
    | 'unsafe_bulk_db'
    | 'invalid_sql'
    | 'duplicate_sql_alias'
    | 'duplicate_label'
    | 'unsupported_node_context';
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
            } else if (mf.fileSource === 'local_path' && mf.localPath) {
              list.push({ field: `File "${mf.key}" Local Path`, value: mf.localPath });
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
    case 'db_operation': {
      const c = cfg as Partial<DbOperationConfig>;
      if (c.table && c.table.includes('{{')) {
        list.push({ field: 'Table', value: c.table });
      }
      for (const col of c.columns ?? []) {
        if (col.value && col.value.includes('{{')) {
          list.push({ field: `Column "${col.column}"`, value: col.value });
        }
      }
      for (const w of c.where ?? []) {
        if (w.value && w.value.includes('{{')) {
          list.push({ field: `WHERE "${w.column}"`, value: w.value });
        }
      }
      if (c.operation === 'raw_sql') {
        if (c.rawSql && c.rawSql.includes('{{')) {
          list.push({ field: 'SQL Query', value: c.rawSql });
        }
        for (const p of c.rawParams ?? []) {
          if (p.value && p.value.includes('{{')) {
            list.push({ field: `SQL Param "${p.name}"`, value: p.value });
          }
        }
      }
      break;
    }
    case 'component_output': {
      const c = cfg as Partial<ComponentOutputConfig>;
      if (c.outputExpression && c.outputExpression.includes('{{')) {
        list.push({ field: 'Output Expression', value: c.outputExpression });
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
  options?: {
    connectionIds?: Set<string>;
    liveNodeOutputs?: Record<string, unknown>;
    componentParamsSchema?: CustomNodeParam[];
    componentInputPorts?: ComponentPort[];
  }
): GraphValidationIssue[] {
  const issues: GraphValidationIssue[] = [];
  const liveOutputs = options?.liveNodeOutputs ?? {};

  // Precompute loop body membership, composite-subgraph mode, and duplicate labels
  const loopScopes = analyzeLoopScopes(
    nodes.map((n) => ({ id: n.id, type: n.type, label: n.label, config: n.config })),
    edges
  );
  const allLoopBodyNodeIds = new Set<string>();
  for (const s of loopScopes) {
    for (const bid of s.bodyNodeIds) allLoopBodyNodeIds.add(bid);
  }
  const isCompositeSubgraph =
    options?.componentInputPorts !== undefined ||
    options?.componentParamsSchema !== undefined ||
    nodes.some((n) => n.type === 'component_input' || n.type === 'component_output');

  const labelCounts = new Map<string, number>();
  for (const n of nodes) {
    if (n.type === 'sticky_note') continue;
    const lbl = n.label.trim();
    if (!lbl) continue;
    labelCounts.set(lbl, (labelCounts.get(lbl) ?? 0) + 1);
  }

  for (const node of nodes) {
    if (node.type === 'sticky_note' || node.disabled) continue;

    // 0a. Warn on duplicate node labels (makes `$("Label")` ambiguous)
    const trimmedLabel = node.label.trim();
    if (trimmedLabel && (labelCounts.get(trimmedLabel) ?? 0) > 1) {
      issues.push({
        nodeId: node.id,
        nodeLabel: node.label,
        severity: 'warning',
        code: 'duplicate_label',
        message: `ชื่อโหนด "${trimmedLabel}" ซ้ำกับโหนดอื่น ควรตั้งชื่อให้ไม่ซ้ำเพื่อไม่ให้การอ้างถึง $("${trimmedLabel}") สับสน`,
      });
    }

    // 0b. Reject unsupported node types inside Loop body or Composite Component subgraph
    if (allLoopBodyNodeIds.has(node.id) && UNSUPPORTED_LOOP_BODY_NODE_TYPES.has(node.type)) {
      issues.push({
        nodeId: node.id,
        nodeLabel: node.label,
        severity: 'error',
        code: 'unsupported_node_context',
        message: `โหนดชนิด "${node.type}" ไม่รองรับการวางไว้ภายใน Loop body กรุณาย้ายออกนอก Loop (เช่น ต่อออกจากขา Done)`,
      });
    }
    if (isCompositeSubgraph && UNSUPPORTED_COMPOSITE_NODE_TYPES.has(node.type)) {
      issues.push({
        nodeId: node.id,
        nodeLabel: node.label,
        severity: 'error',
        code: 'unsupported_node_context',
        message: `โหนดชนิด "${node.type}" ไม่รองรับการวางไว้ภายใน Composite Component`,
      });
    }

    // 1. Check broken/deleted/downstream variable expressions
    const exprFields = collectNodeExpressionFields(node);
    const hasTemplates = exprFields.some((f) => f.value.includes('{{'));
    if (hasTemplates) {
      const analysis = analyzeUpstreamContext(nodes, edges, node.id, liveOutputs, {
        componentParamsSchema: options?.componentParamsSchema,
        componentInputPorts: options?.componentInputPorts,
      });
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

    // 4. Field Mapper required target fields & multi-table array join check
    if (node.type === 'field_mapper') {
      const cfg = node.config as Partial<FieldMapperConfig>;
      const mappings = cfg.mappings ?? [];
      const arrayMappings = cfg.arrayMappings ?? [];
      const arrayByTarget = new Map(arrayMappings.map((a) => [a.targetPath, a]));

      for (const tf of cfg.targetFields ?? []) {
        if (!tf.included || !tf.required) continue;
        const arrRule = arrayByTarget.get(tf.path);
        const mappedByArray = Boolean(arrRule && arrRule.childPortId && arrRule.childKeyColumn);
        const rule = mappings.find((m) => m.targetPath === tf.path);
        const mapped =
          mappedByArray ||
          Boolean(
            rule &&
              (rule.sourceColumn ||
                (rule.staticValue !== undefined && rule.staticValue !== '') ||
                rule.splitColumn ||
                (rule.concatColumns?.length ?? 0) > 0 ||
                (rule.defaultValue !== undefined && rule.defaultValue !== ''))
          );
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

      for (const arrRule of arrayMappings) {
        const tf = (cfg.targetFields ?? []).find((f) => f.path === arrRule.targetPath);
        if (tf && !tf.included) continue;
        if (!arrRule.childPortId) continue;
        const parentKey = (arrRule.parentKeyColumn || cfg.primaryKeyColumn || '').trim();
        const childKey = (arrRule.childKeyColumn || '').trim();
        if (!parentKey || !childKey) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'warning',
            code: 'unmapped_required',
            field: arrRule.targetPath,
            message: `Array "${arrRule.targetPath}[]" ยังไม่ได้ระบุคอลัมน์คีย์เชื่อม (Primary Key / Child Key)`,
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
          message: 'ยังไม่ได้เลือก Custom Node / Component ที่ต้องการใช้งาน',
        });
      }
    }

    // 6. Database Operation checks
    if (node.type === 'db_operation') {
      const cfg = node.config as Partial<DbOperationConfig>;
      const op = cfg.operation ?? 'select';
      if (!cfg.connectionId) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'error',
          code: 'missing_connection',
          field: 'Database Connection',
          message: 'ยังไม่ได้เลือก Database Connection',
        });
      } else if (
        options?.connectionIds &&
        options.connectionIds.size > 0 &&
        !options.connectionIds.has(cfg.connectionId)
      ) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'warning',
          code: 'missing_connection',
          field: 'Database Connection',
          message: `Database Connection "${cfg.connectionId}" ไม่พบในระบบ`,
        });
      }

      if (op === 'raw_sql') {
        if (!String(cfg.rawSql ?? '').trim()) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'error',
            code: 'missing_table',
            field: 'SQL Query',
            message: 'กรุณาระบุคำสั่ง SQL Query',
          });
        }
      } else {
        if (!String(cfg.table ?? '').trim()) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'error',
            code: 'missing_table',
            field: 'Table',
            message: 'กรุณาระบุชื่อตาราง (Table Name)',
          });
        }
        if ((op === 'insert' || op === 'update') && (cfg.columns ?? []).filter((c) => c.column.trim()).length === 0) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'warning',
            code: 'unmapped_required',
            field: 'Columns',
            message: `โหมด ${op.toUpperCase()} ยังไม่ได้กำหนดคอลัมน์และค่าที่จะบันทึก`,
          });
        }
        if (
          (op === 'update' || op === 'delete') &&
          !cfg.allowBulkWithoutWhere &&
          (cfg.where ?? []).filter((w) => w.column.trim()).length === 0
        ) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'error',
            code: 'unsafe_bulk_db',
            field: 'WHERE',
            message: `เพื่อความปลอดภัย ${op.toUpperCase()} ต้องมีเงื่อนไข WHERE อย่างน้อย 1 ข้อ (หรือเปิด Allow Bulk)`,
          });
        }
      }
    }

    // 7. SQL Query (in-memory multi-CSV read-only sandbox) checks
    if (node.type === 'sql_query') {
      const cfg = node.config as Partial<SqlQueryConfig>;
      const sqlCheck = validateReadOnlySqlQuery(cfg.sql ?? '');
      if (!sqlCheck.valid) {
        issues.push({
          nodeId: node.id,
          nodeLabel: node.label,
          severity: 'error',
          code: 'invalid_sql',
          field: 'SQL Query',
          message: sqlCheck.error || 'คำสั่ง SQL ไม่ถูกต้องหรือไม่อนุญาตในโหมด read-only',
        });
      }

      const seenAliases = new Set<string>();
      for (const port of cfg.inputPorts ?? []) {
        const aliasCheck = isValidSqlAlias(port.alias ?? '');
        if (!aliasCheck.valid) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'error',
            code: 'invalid_sql',
            field: `Port "${port.label || port.id}"`,
            message: `Table alias "${port.alias}": ${aliasCheck.reason}`,
          });
          continue;
        }
        const key = port.alias.trim().toLowerCase();
        if (seenAliases.has(key)) {
          issues.push({
            nodeId: node.id,
            nodeLabel: node.label,
            severity: 'error',
            code: 'duplicate_sql_alias',
            field: `Port "${port.alias}"`,
            message: `Table alias "${port.alias}" ซ้ำกัน กรุณาตั้งชื่อ alias ไม่ให้ซ้ำ`,
          });
        } else {
          seenAliases.add(key);
        }
      }
    }
  }

  return issues;
}
