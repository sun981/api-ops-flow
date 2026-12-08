import path from 'node:path';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  applyFieldMappings,
  applyMultiTableFieldMappings,
  buildExecutionFailureSummary,
  buildExportTablesFromItems,
  CodeNodeConfigSchema,
  compactLoopOutputForStorage,
  ComponentInputConfigSchema,
  ComponentOutputConfigSchema,
  computeSqlQueryDiagnostics,
  CustomNodeInstanceConfigSchema,
  deriveFlowOutput,
  evaluateIfCondition,
  evaluateSwitchNode,
  ExcelInputConfigSchema,
  ExportExcelConfigSchema,
  FieldMapperConfigSchema,
  IfConditionConfigSchema,
  isExternalizedLoopOutput,
  isLegacyPerItemCodeConfig,
  LoopConfigSchema,
  ManualFormConfigSchema,
  MergeConfigSchema,
  resolveCodeInputs,
  resolveExpressionValue,
  resolveTemplatePreservingType,
  sanitizeSqlAlias,
  SetFieldsConfigSchema,
  SqlQueryConfigSchema,
  SwitchConfigSchema,
  WaitConfigSchema,
  type ActiveExecutionSnapshot,
  type CustomNodeDefinition,
  type EnvType,
  type ExecutionDetail,
  type ExecutionFailureSummary,
  type ExecutionItemLog,
  type ExecutionMode,
  type ExecutionStepLog,
  type ExecutionStreamEvent,
  type ExecutionSummary,
  type ItemStatus,
  type MapperTableInput,
  type SqlTableInput,
  type TriggerType,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { customNodes as customNodesTable, workflows } from '../db/schema.js';
import { runUserCode } from '../services/codeRunner.js';
import { runSandboxedSqlQuery } from '../services/sqlQueryRunner.js';
import { verifyApprovalFingerprintForExecution } from '../services/draftReviewService.js';
import { getCustomNodeById, resolveCustomNodeParams } from '../services/customNodeService.js';
import { generateDataExport, generateExportReport } from '../services/excelService.js';
import { sendExecutionNotification } from '../services/schedulerService.js';
import { getPatchedItemLogIds } from '../services/executionPatchService.js';
import { runRegistry } from './runRegistry.js';
import {
  partitionIncomingEdges,
  planCompositeSubGraph,
  planLoopBodyGraph,
  planWorkflowExecutionGraph,
} from './graphPlanner.js';
import {
  collectAncestorExecutionIds,
  getExecutionDetail,
  getExecutionItemLogRowById,
  getExecutionNodeOutput,
  getExecutionRow,
  hydrateLoopOutputIfExternalized,
  insertExecutionRecord,
  insertItemLog,
  insertNodeRun,
  listExecutionItemLogRowsByExecutionIds,
  loadResumeAncestorContext,
  loadRetryParentContext,
  updateExecutionRecord,
  updateNodeRun,
  type SavedLoopSourceRef,
} from './executionStore.js';
import {
  applySetFields,
  buildNodeCompletedSseOutput,
  getLoopCompactionOptionsFromEnv,
  makePreview,
  sleep,
  summarizeDataPreview,
} from './engineUtils.js';
import {
  assertCustomNodesApprovedRecursive,
  inspectProdRiskDeep,
} from './prodGuardrails.js';
import { executeHttpRequestNode } from './nodes/httpNode.js';
import { dbOutToStepLog, executeDbOperationNode } from './nodes/dbNode.js';

export {
  EVENTS_RELEASE_AFTER_FINISH_MS,
  FINISHED_TASK_RETENTION_MS,
  RunRegistry,
  runRegistry,
  type ActiveRunHandle,
  type PauseResumeDecision,
  type RunRegistryOptions,
} from './runRegistry.js';
export {
  buildDuplicateLabelHelper,
  extractExecutableGraph,
  getActiveRiskNodeIds,
  getUpstreamAncestors,
  partitionIncomingEdges,
  planCompositeSubGraph,
  planLoopBodyGraph,
  planWorkflowExecutionGraph,
  topologicalOrder,
  type CompositeSubGraphPlan,
  type DuplicateLabelHelper,
  type LoopBodyPlan,
  type WorkflowExecutionPlan,
} from './graphPlanner.js';
export {
  buildReconstructedLoopItemsFromRows,
  CAPPED_SQL_INLINE_THRESHOLD_BYTES,
  collectAncestorExecutionIds,
  getExecutionDetail,
  getExecutionFailureSummary,
  getExecutionItemLogRowById,
  getExecutionNodeOutput,
  getExecutionRow,
  getExecutionSummary,
  hydrateLoopOutputIfExternalized,
  insertExecutionRecord,
  insertItemLog,
  insertNodeRun,
  ITEM_LOG_PAGE_DEFAULT_LIMIT,
  ITEM_LOG_PAGE_MAX_LIMIT,
  listExecutionItemLogRowsByExecutionIds,
  listExecutionItemLogs,
  listExecutionNodeRunRows,
  listExecutions,
  loadResumeAncestorContext,
  loadRetryParentContext,
  reconstructLoopItemsFromItemLogs,
  rowToExecutionItemLog,
  rowToExecutionNodeRun,
  rowToExecutionSummary,
  safeJsonStringify,
  updateExecutionRecord,
  updateNodeRun,
  type ExecutionItemLogRow,
  type ExecutionNodeOutputResult,
  type ExecutionNodeRunRow,
  type ExecutionNodeRunRowWithBytes,
  type ExecutionRow,
  type InsertNodeRunInput,
  type ListExecutionsQuery,
  type ReconstructedLoopItem,
  type SavedLoopSourceRef,
  type UpdateExecutionPatch,
  type UpdateNodeRunPatch,
} from './executionStore.js';
export { getLoopCompactionOptionsFromEnv } from './engineUtils.js';
export { inspectProdRisk, inspectProdRiskDeep, type ProdRiskAction } from './prodGuardrails.js';

export interface StartExecutionParams {
  workflowId: string;
  env: EnvType;
  mode: ExecutionMode;
  targetNodeId?: string;
  parentExecutionId?: string;
  confirmProd?: boolean;
  graphOverride?: WorkflowGraph;
  draftId?: string;
  requireApprovedDraft?: boolean;
  triggeredBy?: string | null;
  triggerType?: TriggerType;
  webhookPayload?: unknown;
  pauseOnError?: boolean;
  pauseAfterFailures?: number;
  pauseTimeoutMs?: number;
}

interface ItemInputEntry {
  itemIndex: number;
  item: unknown;
  originalRow: Record<string, unknown> | null;
  priorSteps?: ExecutionStepLog[];
}

export async function startWorkflowExecution(
  ctx: DbContext,
  params: StartExecutionParams
): Promise<ExecutionSummary> {
  const wfRow = await ctx.db
    .select()
    .from(workflows)
    .where(eq(workflows.id, params.workflowId))
    .get();

  if (!wfRow) {
    throw new Error(`Workflow "${params.workflowId}" not found`);
  }

  // Validate parentExecutionId for retry_failed and resume_incomplete
  let parentExecutionMode: ExecutionMode | null = null;
  if (params.mode === 'retry_failed' || params.mode === 'resume_incomplete') {
    const parentId = params.parentExecutionId?.trim();
    if (!parentId) {
      throw new Error(`parentExecutionId is required when mode is "${params.mode}"`);
    }
    const parentExec = await getExecutionRow(ctx, parentId);
    if (!parentExec) {
      throw new Error(`Parent execution "${parentId}" not found`);
    }
    if (parentExec.workflowId !== params.workflowId) {
      throw new Error(
        `Parent execution "${parentId}" belongs to workflow "${parentExec.workflowId}", not "${params.workflowId}"`
      );
    }
    parentExecutionMode = parentExec.mode as ExecutionMode;
  }

  let graph: WorkflowGraph = params.graphOverride ?? (JSON.parse(wfRow.graphJson) as WorkflowGraph);

  // Guardrail: Verify draft / workflow approval fingerprint (blocks reusing stale approvals after changes!)
  const approvalCheck = await verifyApprovalFingerprintForExecution(ctx, {
    wfRow,
    graph,
    env: params.env,
    draftId: params.draftId,
    requireApprovedDraft: params.requireApprovedDraft,
  });
  if (approvalCheck.draftSnapshot && !params.graphOverride) {
    graph = approvalCheck.draftSnapshot.graph;
  }

  // Guardrail: Unapproved AI Draft workflows or unapproved Custom Nodes (including nested Composites) cannot run on PROD!
  if (params.env === 'PROD') {
    if (!params.draftId && wfRow.reviewStatus !== 'approved') {
      throw new Error(
        `Workflow "${wfRow.name}" is currently "${wfRow.reviewStatus}" and cannot run on PROD until approved by a human.`
      );
    }
    await assertCustomNodesApprovedRecursive(ctx, graph);
  }

  // Enforce PROD confirmation on backend as well (skip for dry_run since no HTTP/DB requests are sent)
  if (params.env === 'PROD' && !params.confirmProd && params.mode !== 'dry_run') {
    const risk = await inspectProdRiskDeep(ctx, graph, params.mode, params.targetNodeId);
    if (risk.hasMutatingRequests) {
      const err = new Error('Production execution requires explicit confirmation') as Error & {
        statusCode?: number;
        prodRisk?: unknown;
      };
      err.statusCode = 409;
      err.prodRisk = risk;
      throw err;
    }
  }

  const executionId = `exec_${nanoid(12)}`;
  const startedAt = new Date().toISOString();
  const triggeredBy = params.triggeredBy ?? 'human';
  const triggerType: TriggerType = params.triggerType ?? 'manual';

  const summary: ExecutionSummary = {
    id: executionId,
    workflowId: wfRow.id,
    workflowName: wfRow.name,
    env: params.env,
    mode: params.mode,
    targetNodeId: params.targetNodeId ?? null,
    parentExecutionId: params.parentExecutionId ?? null,
    triggeredBy,
    triggerType,
    status: 'running',
    totalItems: 0,
    successCount: 0,
    failedCount: 0,
    skippedCount: 0,
    exportFileName: null,
    error: null,
    startedAt,
    finishedAt: null,
  };

  await insertExecutionRecord(ctx, summary);

  const handle = runRegistry.create(summary);
  runRegistry.emit(executionId, { type: 'execution:started', execution: summary });

  // Fire async execution loop in background while immediately returning executionId for SSE subscription
  void executeGraphAsync(
    ctx,
    graph,
    summary,
    handle.abortController,
    params.webhookPayload,
    Boolean(params.confirmProd),
    {
      pauseOnError: Boolean(params.pauseOnError),
      pauseAfterFailures: params.pauseAfterFailures,
      pauseTimeoutMs: params.pauseTimeoutMs,
      parentExecutionMode,
    }
  );

  return summary;
}

const MAX_COMPONENT_DEPTH = 6;

export interface CompositeComponentExecResult {
  ok: boolean;
  aborted?: boolean;
  componentId: string;
  componentName: string;
  activePorts: string[];
  portOutputs: Record<string, unknown>;
  primaryOutput: unknown;
  item: unknown;
  result: unknown;
  items: unknown[];
  rows: unknown[];
  steps: ExecutionStepLog[];
  stepsCount: number;
  innerNodeOutputs: Record<string, unknown>;
  durationMs: number;
  error: string | null;
}

async function executeCompositeComponentNode(
  ctx: DbContext,
  def: CustomNodeDefinition,
  options: {
    env: EnvType;
    dryRun: boolean;
    confirmProd?: boolean;
    signal: AbortSignal;
    inputValue: unknown;
    portInputs: Record<string, unknown>;
    resolvedParams: Record<string, unknown>;
    originalRow: Record<string, unknown> | null;
    componentPath: string;
    visitedComponentIds: Set<string>;
    depth: number;
  }
): Promise<CompositeComponentExecResult> {
  const started = Date.now();
  if (options.depth > MAX_COMPONENT_DEPTH) {
    throw new Error(
      `Maximum composite component nesting depth (${MAX_COMPONENT_DEPTH}) exceeded at "${def.name}"`
    );
  }
  if (options.visitedComponentIds.has(def.id)) {
    throw new Error(
      `Circular composite component reference detected: "${def.name}" (${def.id}) references itself`
    );
  }

  const subGraph = def.subGraph;
  if (!subGraph || subGraph.nodes.length === 0) {
    const defaultPort = def.outputPorts[0]?.id ?? 'out';
    return {
      ok: true,
      componentId: def.id,
      componentName: def.name,
      activePorts: [defaultPort],
      portOutputs: { [defaultPort]: options.inputValue },
      primaryOutput: options.inputValue,
      item: options.inputValue,
      result: options.inputValue,
      items: options.inputValue !== undefined ? [options.inputValue] : [],
      rows: options.inputValue !== undefined ? [options.inputValue] : [],
      steps: [],
      stepsCount: 0,
      innerNodeOutputs: {},
      durationMs: Date.now() - started,
      error: null,
    };
  }

  const nextVisited = new Set(options.visitedComponentIds);
  nextVisited.add(def.id);

  const {
    subNodes,
    subEdges,
    dupHelper: subDupHelper,
    nodeNumberById: subNumMap,
    orderedNodes: orderedSubNodes,
  } = planCompositeSubGraph(subGraph);

  const subOutputs: Record<string, unknown> = {};
  const subDollarNode: Record<string, unknown> = {};
  const subFlowOutputs = new Map<string, unknown>();
  const subSkipped = new Set<string>();
  const subDisabledEdges = new Set<string>();
  const localSteps: ExecutionStepLog[] = [];
  const portOutputs: Record<string, unknown> = {};
  const activePorts: string[] = [];

  let lastExecutedOutput: unknown = options.inputValue;
  let lastError: string | null = null;
  let hadStepFailure = false;
  let aborted = false;

  const getSubEdgeFlow = (edge: WorkflowGraph['edges'][number]): unknown => {
    if (edge.sourceHandle && subFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
      return subFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
    }
    return subFlowOutputs.get(edge.source);
  };

  const recordSubOut = (sNode: WorkflowNode, outVal: unknown, flowVal: unknown) => {
    subOutputs[sNode.id] = outVal;
    subDollarNode[sNode.id] = outVal;
    subDollarNode[sNode.data.label] = outVal;
    subDollarNode[`#${subNumMap[sNode.id]}`] = outVal;
    subFlowOutputs.set(sNode.id, flowVal);
    lastExecutedOutput = outVal;
  };

  const buildSubContext = (flowInput: unknown, targetNodeId: string): Record<string, unknown> => ({
    ...subOutputs,
    $node: subDupHelper.scopeDollarNode(targetNodeId, subDollarNode, subOutputs),
    params: options.resolvedParams,
    ports: options.portInputs,
    input: flowInput,
    $input: flowInput,
    loop: {
      item: options.inputValue,
      index: 0,
      rowNumber: 1,
      total: 1,
      originalRow: options.originalRow ?? options.inputValue,
    },
  });

  for (const sNode of orderedSubNodes) {
    if (options.signal.aborted) {
      aborted = true;
      break;
    }
    if (subSkipped.has(sNode.id)) continue;

    const { incoming, activeIncoming } = partitionIncomingEdges(
      subEdges,
      sNode.id,
      subSkipped,
      subDisabledEdges
    );
    if (incoming.length > 0 && activeIncoming.length === 0) {
      subSkipped.add(sNode.id);
      continue;
    }

    const primaryEdge = activeIncoming[0];
    const stepInput = primaryEdge ? getSubEdgeFlow(primaryEdge) : options.inputValue;
    const subCtx = buildSubContext(stepInput, sNode.id);

    if (sNode.data.disabled) {
      recordSubOut(sNode, stepInput ?? { muted: true }, stepInput);
      continue;
    }

    if (sNode.data.pinnedOutput !== undefined && options.env !== 'PROD') {
      const pinned = sNode.data.pinnedOutput;
      recordSubOut(sNode, pinned, deriveFlowOutput(sNode.type, pinned, { insideLoop: true }));
      continue;
    }

    switch (sNode.type) {
      case 'component_input': {
        const baseObj =
          options.inputValue &&
          typeof options.inputValue === 'object' &&
          !Array.isArray(options.inputValue)
            ? (options.inputValue as Record<string, unknown>)
            : {};
        const cinOut = {
          ...baseObj,
          input: options.inputValue,
          item: options.inputValue,
          ports: options.portInputs,
          params: options.resolvedParams,
        };
        recordSubOut(sNode, cinOut, options.inputValue);
        for (const p of def.inputPorts) {
          const pVal =
            p.id in options.portInputs ? options.portInputs[p.id] : options.inputValue;
          subFlowOutputs.set(`${sNode.id}::${p.id}`, pVal);
        }
        break;
      }

      case 'component_output': {
        const outCfg = ComponentOutputConfigSchema.parse(sNode.data.config);
        const expr = outCfg.outputExpression?.trim() || '{{input}}';
        let outVal = resolveTemplatePreservingType(expr, subCtx);
        if (outVal === undefined) outVal = stepInput;
        const pId = outCfg.portId?.trim() || def.outputPorts[0]?.id || 'out';
        portOutputs[pId] = outVal;
        if (!activePorts.includes(pId)) activePorts.push(pId);
        recordSubOut(sNode, { portId: pId, output: outVal }, outVal);
        break;
      }

      case 'manual_form': {
        const cfg = ManualFormConfigSchema.parse(sNode.data.config);
        let record: Record<string, unknown> = {};
        if (cfg.mode === 'json') {
          record = JSON.parse(cfg.rawJson || '{}') as Record<string, unknown>;
        } else {
          for (const f of cfg.fields) {
            if (!f.name.trim()) continue;
            if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
            else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
            else record[f.name] = f.value;
          }
        }
        const mfOut = { ...record, item: record, items: [record], rows: [record] };
        recordSubOut(sNode, mfOut, record);
        break;
      }

      case 'set_fields': {
        const sfCfg = SetFieldsConfigSchema.parse(sNode.data.config);
        const sfOut = applySetFields(sfCfg, stepInput, subCtx);
        recordSubOut(sNode, sfOut, sfOut);
        break;
      }

      case 'field_mapper': {
        const fmCfg = FieldMapperConfigSchema.parse(sNode.data.config);
        const srcRow: Record<string, unknown> =
          stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
            ? (stepInput as Record<string, unknown>)
            : { value: stepInput };
        const mapped = applyFieldMappings([srcRow], fmCfg);
        const firstMapped = mapped.items[0] ?? {};
        const fmOut = { ...firstMapped, item: firstMapped, items: mapped.items };
        recordSubOut(sNode, fmOut, firstMapped);
        break;
      }

      case 'sql_query': {
        const sqlCfg = SqlQueryConfigSchema.parse(sNode.data.config);
        const rowsArr: unknown[] = Array.isArray(stepInput)
          ? stepInput
          : stepInput && typeof stepInput === 'object' && Array.isArray((stepInput as { items?: unknown }).items)
            ? ((stepInput as { items: unknown[] }).items)
            : stepInput && typeof stepInput === 'object' && Array.isArray((stepInput as { rows?: unknown }).rows)
              ? ((stepInput as { rows: unknown[] }).rows)
              : [];
        const srcRows: Record<string, unknown>[] =
          rowsArr.length > 0
            ? rowsArr.map((r: unknown) =>
                r && typeof r === 'object' && !Array.isArray(r)
                  ? (r as Record<string, unknown>)
                  : { value: r }
              )
            : stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
              ? [stepInput as Record<string, unknown>]
              : [];
        const firstPort = sqlCfg.inputPorts[0];
        const alias = firstPort?.alias || 'requests';
        const cols = Array.from(new Set(srcRows.slice(0, 10).flatMap((r) => Object.keys(r))));
        const sqlRes = await runSandboxedSqlQuery({
          sql: sqlCfg.sql,
          tables: [
            {
              portId: firstPort?.id || 'in',
              alias,
              label: firstPort?.label || alias,
              columns: cols,
              rows: srcRows,
              joinKeyColumn: firstPort?.joinKeyColumn,
            },
          ],
          dialect: sqlCfg.dialect,
          parseJsonColumns: sqlCfg.parseJsonColumns,
          omitNullFields: sqlCfg.omitNullFields,
          timeoutMs: sqlCfg.timeoutMs,
          maxRows: sqlCfg.maxRows,
          signal: options.signal,
        });
        const firstRow = sqlRes.items[0];
        const sqlOut = {
          ...(firstRow ?? {}),
          item: firstRow,
          items: sqlRes.items,
          rows: sqlRes.items,
          columns: sqlRes.columns,
          rowCount: sqlRes.rowCount,
          durationMs: sqlRes.durationMs,
          dialect: sqlRes.dialect,
        };
        recordSubOut(sNode, sqlOut, firstRow ?? sqlOut);
        break;
      }

      case 'if_condition': {
        const ifCfg = IfConditionConfigSchema.parse(sNode.data.config);
        const passed = evaluateIfCondition(ifCfg, subCtx);
        const branch: 'true' | 'false' = passed ? 'true' : 'false';
        recordSubOut(sNode, { passed, branch }, stepInput);
        const disabledHandle = passed ? 'false' : 'true';
        for (const e of subEdges) {
          if (e.source === sNode.id && e.sourceHandle === disabledHandle) {
            subDisabledEdges.add(e.id);
          }
        }
        break;
      }

      case 'switch': {
        const swCfg = SwitchConfigSchema.parse(sNode.data.config);
        const swRes = evaluateSwitchNode(swCfg, subCtx);
        recordSubOut(sNode, swRes, stepInput);
        for (const e of subEdges) {
          if (e.source === sNode.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
            subDisabledEdges.add(e.id);
          }
        }
        break;
      }

      case 'wait': {
        const wCfg = WaitConfigSchema.parse(sNode.data.config);
        const waitMs = options.dryRun ? 0 : wCfg.delayMs;
        if (waitMs > 0) await sleep(waitMs, options.signal);
        recordSubOut(sNode, { waitedMs: waitMs, note: wCfg.note }, stepInput);
        break;
      }

      case 'code': {
        const codeCfg = CodeNodeConfigSchema.parse(sNode.data.config);
        const { inputs: resolvedInputs } = resolveCodeInputs(codeCfg.inputs, subCtx);
        const codeRes = await runUserCode({
          language: codeCfg.language,
          mode: 'per_item',
          singleItemMode: true,
          code: codeCfg.code,
          timeoutMs: codeCfg.timeoutMs,
          inputs: resolvedInputs,
          item: stepInput,
          index: 0,
          originalRow: options.originalRow,
          params: options.resolvedParams,
          nodes: subCtx,
          context: subCtx,
          signal: options.signal,
        });
        recordSubOut(sNode, codeRes.result ?? null, codeRes.result);
        break;
      }

      case 'http_request': {
        const res = await executeHttpRequestNode(
          ctx,
          sNode,
          options.env,
          subCtx,
          options.signal,
          options.dryRun
        );
        const httpOut = {
          ok: res.ok,
          status: res.status,
          body: res.body,
          headers: res.headers,
          durationMs: res.durationMs,
          url: res.url,
          method: res.method,
          error: res.errorMessage,
        };
        recordSubOut(sNode, httpOut, httpOut);
        localSteps.push({
          nodeId: sNode.id,
          nodeLabel: `${options.componentPath} › ${sNode.data.label}`,
          nodeType: 'http_request',
          ok: res.ok,
          httpMethod: res.method,
          requestUrl: res.url,
          maskedHeaders: res.maskedHeaders,
          requestBody: res.requestBody ?? null,
          httpStatus: res.status,
          responseBody: res.body ?? null,
          errorMessage: res.errorMessage,
          durationMs: res.durationMs,
          componentPath: options.componentPath,
        });
        if (!res.ok) {
          hadStepFailure = true;
          lastError = res.errorMessage ?? `HTTP ${res.status ?? 'ERROR'}`;
        }
        break;
      }

      case 'db_operation': {
        const dbOut = await executeDbOperationNode(
          ctx,
          sNode,
          options.env,
          subCtx,
          options.signal,
          options.dryRun,
          options.confirmProd
        );
        recordSubOut(sNode, dbOut, dbOut);
        localSteps.push(dbOutToStepLog(sNode, dbOut, options.componentPath));
        if (!dbOut.ok) {
          hadStepFailure = true;
          lastError = dbOut.error ?? 'Database operation failed';
        }
        break;
      }

      case 'merge': {
        const mCfg = MergeConfigSchema.parse(sNode.data.config);
        const extra: Record<string, unknown> = {};
        for (const ef of mCfg.extraFields) {
          if (ef.key.trim()) {
            extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, subCtx);
          }
        }
        const merged = {
          ...(mCfg.includeOriginalRow && options.originalRow ? options.originalRow : {}),
          ...extra,
          status: hadStepFailure ? 'failed' : 'success',
        };
        recordSubOut(sNode, merged, merged);
        break;
      }

      case 'custom_node': {
        const instCfg = CustomNodeInstanceConfigSchema.parse(sNode.data.config);
        if (!instCfg.customNodeId) {
          throw new Error(`Nested custom node "${sNode.data.label}" is unbound`);
        }
        const nestedDef = await getCustomNodeById(ctx, instCfg.customNodeId);
        if (!nestedDef) {
          throw new Error(`Nested custom node "${instCfg.customNodeId}" not found`);
        }
        const nestedParams = resolveCustomNodeParams(
          nestedDef.paramsSchema,
          instCfg.params ?? {},
          subCtx
        );

        if (nestedDef.kind === 'composite') {
          const nestedPortInputs: Record<string, unknown> = {};
          for (const e of activeIncoming) {
            const pId = e.targetHandle || nestedDef.inputPorts[0]?.id || 'in';
            nestedPortInputs[pId] = getSubEdgeFlow(e);
          }
          const defaultInPort = nestedDef.inputPorts[0]?.id || 'in';
          if (!(defaultInPort in nestedPortInputs)) {
            nestedPortInputs[defaultInPort] = stepInput;
          }

          const nestedRes = await executeCompositeComponentNode(ctx, nestedDef, {
            env: options.env,
            dryRun: options.dryRun,
            confirmProd: options.confirmProd,
            signal: options.signal,
            inputValue: nestedPortInputs[defaultInPort] ?? stepInput,
            portInputs: nestedPortInputs,
            resolvedParams: nestedParams,
            originalRow: options.originalRow,
            componentPath: `${options.componentPath} › ${sNode.data.label}`,
            visitedComponentIds: nextVisited,
            depth: options.depth + 1,
          });
          localSteps.push(...nestedRes.steps);
          recordSubOut(sNode, nestedRes, nestedRes.primaryOutput);
          for (const [pId, pVal] of Object.entries(nestedRes.portOutputs)) {
            subFlowOutputs.set(`${sNode.id}::${pId}`, pVal);
          }
          // Prune inactive output handles of the nested component
          for (const e of subEdges) {
            if (
              e.source === sNode.id &&
              e.sourceHandle &&
              !nestedRes.activePorts.includes(e.sourceHandle)
            ) {
              subDisabledEdges.add(e.id);
            }
          }
          if (nestedRes.aborted) {
            aborted = true;
            lastError = 'Execution stopped by user';
            break;
          }
          if (!nestedRes.ok) {
            hadStepFailure = true;
            lastError = nestedRes.error ?? `Nested component "${nestedDef.name}" failed`;
          }
        } else {
          const codeRes = await runUserCode({
            language: nestedDef.language,
            mode: 'per_item',
            singleItemMode: true,
            code: nestedDef.code,
            timeoutMs: nestedDef.timeoutMs,
            item: stepInput,
            index: 0,
            originalRow: options.originalRow,
            params: nestedParams,
            nodes: subCtx,
            context: subCtx,
            signal: options.signal,
          });
          const resObj =
            codeRes.result !== null &&
            typeof codeRes.result === 'object' &&
            !Array.isArray(codeRes.result)
              ? (codeRes.result as Record<string, unknown>)
              : {};
          recordSubOut(
            sNode,
            { ...resObj, item: codeRes.result, result: codeRes.result, logs: codeRes.logs },
            codeRes.result
          );
        }
        break;
      }

      default: {
        throw new Error(
          `Node type "${sNode.type}" ("${sNode.data.label}") is not supported inside a Composite Component.`
        );
      }
    }

    if (options.signal.aborted) {
      aborted = true;
      break;
    }
  }

  // If no component_output was executed, emit on the first defined output port with lastExecutedOutput
  const hasExplicitOutputs = subNodes.some((n) => n.type === 'component_output');
  if (!aborted && !hasExplicitOutputs && activePorts.length === 0) {
    const defaultOut = def.outputPorts[0]?.id ?? 'out';
    activePorts.push(defaultOut);
    portOutputs[defaultOut] = lastExecutedOutput;
  }

  const firstActivePort = activePorts[0];
  const primaryOutput =
    firstActivePort !== undefined ? portOutputs[firstActivePort] : lastExecutedOutput;
  const primaryAsList = Array.isArray(primaryOutput)
    ? primaryOutput
    : primaryOutput !== undefined && primaryOutput !== null
      ? [primaryOutput]
      : [];

  // Determine overall `ok`: aborted is never `ok`; otherwise if a failure occurred and either no port fired OR only an `error` port fired
  const onlyErrorPortFired =
    activePorts.length > 0 && activePorts.every((p) => p.toLowerCase() === 'error');
  const ok = !aborted && (!hadStepFailure || (activePorts.length > 0 && !onlyErrorPortFired));

  return {
    ok,
    aborted,
    componentId: def.id,
    componentName: def.name,
    activePorts,
    portOutputs,
    primaryOutput,
    item: primaryOutput,
    result: primaryOutput,
    items: primaryAsList,
    rows: primaryAsList,
    steps: localSteps,
    stepsCount: localSteps.length,
    innerNodeOutputs: subOutputs,
    durationMs: Date.now() - started,
    error: aborted ? 'Execution stopped by user' : ok ? null : lastError,
  };
}

export async function testCompositeCustomNode(
  ctx: DbContext,
  def: CustomNodeDefinition,
  options?: {
    sampleInput?: unknown[];
    params?: Record<string, unknown>;
    env?: EnvType;
    dryRun?: boolean;
  }
) {
  const sampleArr = options?.sampleInput ?? def.sampleInput ?? [{}];
  const sampleItem = Array.isArray(sampleArr) && sampleArr.length > 0 ? sampleArr[0] : {};
  const resolvedParams = resolveCustomNodeParams(def.paramsSchema, options?.params ?? {}, {});
  const defaultInPort = def.inputPorts[0]?.id ?? 'in';
  const controller = new AbortController();

  const compRes = await executeCompositeComponentNode(ctx, def, {
    env: options?.env ?? 'DEV',
    dryRun: Boolean(options?.dryRun),
    signal: controller.signal,
    inputValue: sampleItem,
    portInputs: { [defaultInPort]: sampleItem },
    resolvedParams,
    originalRow:
      sampleItem && typeof sampleItem === 'object' && !Array.isArray(sampleItem)
        ? (sampleItem as Record<string, unknown>)
        : null,
    componentPath: def.name,
    visitedComponentIds: new Set(),
    depth: 0,
  });

  const logs = compRes.steps.map(
    (s) =>
      `[${s.ok ? 'OK' : 'FAIL'}] ${s.nodeLabel}: ${s.httpMethod ?? ''} ${s.requestUrl ?? ''} (${s.durationMs}ms)${s.errorMessage ? ` — ${s.errorMessage}` : ''}`
  );
  if (compRes.activePorts.length > 0) {
    logs.push(`Active Output Port(s): ${compRes.activePorts.join(', ')}`);
  }

  const savedTestRecord = {
    testedAt: new Date().toISOString(),
    durationMs: compRes.durationMs,
    logs,
    result: compRes,
  };

  await ctx.db
    .update(customNodesTable)
    .set({
      lastTestOutputJson: JSON.stringify(savedTestRecord),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(customNodesTable.id, def.id))
    .run();

  return {
    result: compRes,
    activePorts: compRes.activePorts,
    portOutputs: compRes.portOutputs,
    steps: compRes.steps,
    innerNodeOutputs: compRes.innerNodeOutputs,
    logs,
    durationMs: compRes.durationMs,
    language: 'javascript' as const,
  };
}

interface CollectionCarry {
  output: unknown;
  sourceNodeId: string;
}

interface ExecuteGraphOptions {
  pauseOnError?: boolean;
  pauseAfterFailures?: number;
  pauseTimeoutMs?: number;
  parentExecutionMode?: ExecutionMode | null;
}

async function executeGraphAsync(
  ctx: DbContext,
  graph: WorkflowGraph,
  summary: ExecutionSummary,
  abortController: AbortController,
  webhookPayload?: unknown,
  confirmProd = false,
  execOptions: ExecuteGraphOptions = {}
): Promise<void> {
  const signal = abortController.signal;
  const executionId = summary.id;
  const pauseOnErrorEnabled = Boolean(execOptions.pauseOnError) && summary.mode !== 'dry_run';
  const pauseAfterFailuresThreshold = Math.max(1, Math.floor(execOptions.pauseAfterFailures ?? 1));
  const pauseTimeoutMs = execOptions.pauseTimeoutMs ?? 30 * 60 * 1000;
  const parentExecutionMode = execOptions.parentExecutionMode ?? null;
  const nodeOutputs: Record<string, unknown> = {};
  const topDollarNode: Record<string, unknown> = {};
  const topFlowOutputs = new Map<string, unknown>();
  const topCollectionOutputs = new Map<string, CollectionCarry>();
  const nodeOriginalRows: Record<string, Record<string, unknown>[]> = {};
  const allItemLogs: ExecutionItemLog[] = [];
  const graphPlan = planWorkflowExecutionGraph(graph, {
    mode: summary.mode,
    targetNodeId: summary.targetNodeId,
  });
  const {
    executableEdges,
    execGraph,
    nodeById,
    dupHelper: graphDupHelper,
    nodeNumberById,
    loopScopeMap,
    allowedNodeIds,
    topLevelEdges,
    orderedTopNodes,
  } = graphPlan;

  const buildTopContext = (flowInput: unknown, targetNodeId?: string): Record<string, unknown> => ({
    ...nodeOutputs,
    $node: targetNodeId
      ? graphDupHelper.scopeDollarNode(targetNodeId, topDollarNode, nodeOutputs)
      : topDollarNode,
    ...(webhookPayload !== undefined ? { webhook: webhookPayload, trigger: webhookPayload } : {}),
    ...(flowInput !== undefined ? { input: flowInput, $input: flowInput } : {}),
  });

  const extractArrayFromOutput = (srcOutput: unknown): unknown[] => {
    if (Array.isArray(srcOutput)) return srcOutput;
    if (srcOutput && typeof srcOutput === 'object') {
      const src = srcOutput as Record<string, unknown>;
      if (Array.isArray(src.items)) return src.items;
      if (Array.isArray(src.rows)) return src.rows;
      if (Array.isArray(src.item)) return src.item;
      if (src.body !== undefined) {
        if (Array.isArray(src.body)) return src.body;
        if (src.body && typeof src.body === 'object') {
          const b = src.body as Record<string, unknown>;
          if (Array.isArray(b.items)) return b.items;
          if (Array.isArray(b.data)) return b.data;
          if (b.data && typeof b.data === 'object' && Array.isArray((b.data as Record<string, unknown>).items)) {
            return (b.data as { items: unknown[] }).items;
          }
        }
      }
    }
    return [];
  };

  try {
    // Load ancestor chain & prior top-level node outcomes for retry_failed / resume_incomplete
    const ancestorExecutionIds =
      summary.parentExecutionId &&
      (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete')
        ? await collectAncestorExecutionIds(ctx, summary.parentExecutionId, summary.workflowId)
        : [];
    let parentFailedTopNodeIds = new Set<string>();
    let ancestorSucceededTopNodeIds = new Set<string>();
    let savedParentNodeOutputs = new Map<string, unknown>();
    let savedParentLoopSources = new Map<string, SavedLoopSourceRef>();

    if (summary.mode === 'retry_failed' && summary.parentExecutionId) {
      const retryCtx = await loadRetryParentContext(ctx, summary.parentExecutionId);
      parentFailedTopNodeIds = retryCtx.parentFailedTopNodeIds;
      savedParentNodeOutputs = retryCtx.savedParentNodeOutputs;
      savedParentLoopSources = retryCtx.savedParentLoopSources;
    } else if (summary.mode === 'resume_incomplete' && ancestorExecutionIds.length > 0) {
      const resumeCtx = await loadResumeAncestorContext(ctx, ancestorExecutionIds);
      ancestorSucceededTopNodeIds = resumeCtx.ancestorSucceededTopNodeIds;
      savedParentNodeOutputs = resumeCtx.savedParentNodeOutputs;
      savedParentLoopSources = resumeCtx.savedParentLoopSources;
    }
    // Track cumulative run counts and ACTUAL last output for each body node independently
    const nestedNodeStats = new Map<
      string,
      { count: number; failed: number; lastOutput: unknown }
    >();
    const bumpNestedStat = (nodeId: string, failed: boolean, output: unknown) => {
      const prev = nestedNodeStats.get(nodeId) ?? { count: 0, failed: 0, lastOutput: undefined };
      prev.count += 1;
      if (failed) prev.failed += 1;
      if (output !== undefined) prev.lastOutput = output;
      nestedNodeStats.set(nodeId, prev);
    };

    const MAX_LOOP_DEPTH = 4;

    const executeLoopRecursive = async (
      loopNode: WorkflowNode,
      parentContext: Record<string, unknown>,
      parentFlowOutputs: Map<string, unknown>,
      parentCollectionOutputs: Map<string, CollectionCarry>,
      primarySrcId: string | undefined,
      primarySrcOutput: unknown,
      depth: number,
      parentPathPrefix: string,
      loopStartedAt: string
    ): Promise<{
      items: unknown[];
      total: number;
      completed: number;
      successCount: number;
      failedCount: number;
      autoStoppedReason: string | null;
      aborted: boolean;
    }> => {
      if (depth > MAX_LOOP_DEPTH) {
        throw new Error(`Maximum nested loop depth (${MAX_LOOP_DEPTH}) exceeded at "${loopNode.data.label}"`);
      }

      const cfg = LoopConfigSchema.parse(loopNode.data.config);
      let entries: ItemInputEntry[] = [];

      if (depth === 0 && summary.mode === 'retry_failed' && summary.parentExecutionId) {
        const prevLogs = await listExecutionItemLogRowsByExecutionIds(ctx, [
          summary.parentExecutionId,
        ]);
        // Strictly match THIS loopNodeId and take the latest attempt per itemIndex
        // (so items retried & succeeded during an in-place paused run are not re-failed).
        const latestByIndex = new Map<number, (typeof prevLogs)[number]>();
        for (const r of prevLogs) {
          if (r.loopNodeId !== loopNode.id) continue;
          const prev = latestByIndex.get(r.itemIndex);
          if (!prev || r.createdAt >= prev.createdAt) {
            latestByIndex.set(r.itemIndex, r);
          }
        }
        const failedOnly = Array.from(latestByIndex.values())
          .filter((r) => r.status === 'failed')
          .sort((a, b) => a.itemIndex - b.itemIndex);

        entries = failedOnly.map((row) => ({
          itemIndex: row.itemIndex,
          item: row.mappedPayloadJson ? JSON.parse(row.mappedPayloadJson) : {},
          originalRow: row.originalRowJson ? JSON.parse(row.originalRowJson) : null,
          priorSteps:
            parentExecutionMode !== 'dry_run' && row.stepsJson
              ? (JSON.parse(row.stepsJson) as ExecutionStepLog[])
              : undefined,
        }));
      } else {
        let rawItems: unknown[] = [];
        let originalRows: Record<string, unknown>[] = [];

        if (cfg.sourceExpression.trim()) {
          const resolved = resolveExpressionValue(cfg.sourceExpression, parentContext);
          if (Array.isArray(resolved)) rawItems = resolved;
        } else {
          rawItems = extractArrayFromOutput(primarySrcOutput);
          if (primarySrcOutput && typeof primarySrcOutput === 'object' && !Array.isArray(primarySrcOutput)) {
            const src = primarySrcOutput as { originalRows?: Record<string, unknown>[] };
            originalRows =
              src.originalRows ??
              (primarySrcId ? nodeOriginalRows[primarySrcId] ?? [] : []);
          }
        }

        entries = rawItems.map((item, idx) => ({
          itemIndex: idx,
          item,
          originalRow:
            originalRows[idx] ??
            (typeof item === 'object' && item !== null
              ? (item as Record<string, unknown>)
              : { value: item }),
        }));

        // Checkpoint Resume: walk full ancestor execution chain and strictly match THIS loopNodeId
        if (depth === 0 && summary.mode === 'resume_incomplete' && ancestorExecutionIds.length > 0) {
          const [prevLogs, patchedLogIds] = await Promise.all([
            listExecutionItemLogRowsByExecutionIds(ctx, ancestorExecutionIds),
            getPatchedItemLogIds(ctx, ancestorExecutionIds),
          ]);
          const successRows = prevLogs.filter(
            (r) => r.status === 'success' && r.loopNodeId === loopNode.id
          );
          const doneIndices = new Set(successRows.map((r) => r.itemIndex));

          // For incomplete rows, capture latest prior log (newest ancestor first) to preserve
          // step-level replay and explicit patches made via patch_execution_item(s).
          const ancRank = new Map(ancestorExecutionIds.map((id, i) => [id, i]));
          const latestPriorByIndex = new Map<number, (typeof prevLogs)[number]>();
          for (const r of prevLogs) {
            if (r.loopNodeId !== loopNode.id || doneIndices.has(r.itemIndex)) continue;
            const prev = latestPriorByIndex.get(r.itemIndex);
            if (!prev) {
              latestPriorByIndex.set(r.itemIndex, r);
            } else {
              const rRank = ancRank.get(r.executionId) ?? 9999;
              const pRank = ancRank.get(prev.executionId) ?? 9999;
              if (rRank < pRank || (rRank === pRank && r.createdAt >= prev.createdAt)) {
                latestPriorByIndex.set(r.itemIndex, r);
              }
            }
          }

          const beforeCount = entries.length;
          entries = entries
            .filter((e) => !doneIndices.has(e.itemIndex))
            .map((e) => {
              const prior = latestPriorByIndex.get(e.itemIndex);
              if (!prior) return e;
              const priorSteps =
                parentExecutionMode !== 'dry_run' && prior.stepsJson
                  ? (JSON.parse(prior.stepsJson) as ExecutionStepLog[])
                  : undefined;
              const usePatchedPayload = patchedLogIds.has(prior.id) && prior.mappedPayloadJson;
              return {
                ...e,
                ...(usePatchedPayload ? { item: JSON.parse(prior.mappedPayloadJson!) } : {}),
                ...(priorSteps ? { priorSteps } : {}),
              };
            });
          const skippedNow = beforeCount - entries.length;
          if (skippedNow > 0) {
            summary.skippedCount += skippedNow;
            await updateExecutionRecord(ctx, executionId, { skippedCount: summary.skippedCount });
          }
        }
      }

      const scope = loopScopeMap.get(loopNode.id);
      const isDebugTargetInThisLoop =
        summary.mode === 'run_to_node' &&
        Boolean(summary.targetNodeId) &&
        Boolean(scope?.bodyNodeIds.includes(summary.targetNodeId!));

      if ((depth === 0 && summary.mode === 'test_first_row') || isDebugTargetInThisLoop) {
        entries = entries.slice(0, 1);
      }

      // Only depth-0 loops own execution-level totalItems (nested loops report sub-item totals in their own output)
      if (depth === 0) {
        summary.totalItems += entries.length;
        await updateExecutionRecord(ctx, executionId, { totalItems: summary.totalItems });
      }

      const { bodyEdges, orderedBodyNodes } = planLoopBodyGraph(execGraph, scope, allowedNodeIds);

      const collectedResults: unknown[] = [];
      let completed = 0;
      let localSuccessCount = 0;
      let localFailedCount = 0;
      let consecutiveErrors = 0;
      let autoStoppedReason: string | null = null;

      const loopPauseActive = depth === 0 && pauseOnErrorEnabled;

      const processOneItem = async (
        entry: ItemInputEntry,
        isInPlaceRetry = false
      ): Promise<ExecutionItemLog | null> => {
        if (signal.aborted || autoStoppedReason) return null;

        // Build map of leading succeeded side-effect steps (HTTP/DB) strictly before the first failed
        // step in priorSteps so retrying a multi-step row (e.g. POST succeeded -> PUT failed)
        // replays POST's saved output instead of firing a duplicate POST!
        const replayablePriorStepsByNodeId = new Map<string, ExecutionStepLog>();
        if (
          depth === 0 &&
          (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete' || isInPlaceRetry) &&
          entry.priorSteps &&
          entry.priorSteps.length > 0
        ) {
          for (const st of entry.priorSteps) {
            if (!st.ok) break;
            if (st.httpStatus === 0) continue; // Never replay dry-run stub steps
            if (st.componentPath) continue; // Only replay direct loop-body nodes by nodeId
            if (st.nodeType === 'http_request' || st.nodeType === 'db_operation') {
              replayablePriorStepsByNodeId.set(st.nodeId, st);
            }
          }
        }

        const iterPath = `${parentPathPrefix}${depth === 0 ? 'Row' : 'Sub'} ${entry.itemIndex + 1}/${entries.length}`;
        const iterDollarNode: Record<string, unknown> = {
          ...((parentContext.$node as Record<string, unknown> | undefined) ?? {}),
        };
        const iterFlowOutputs = new Map<string, unknown>(parentFlowOutputs);
        const iterCollectionOutputs = new Map<string, CollectionCarry>(parentCollectionOutputs);

        const loopState = {
          item: entry.item,
          index: entry.itemIndex,
          rowNumber: entry.itemIndex + 1,
          total: entries.length,
          originalRow: entry.originalRow,
          depth,
        };
        iterDollarNode[loopNode.id] = loopState;
        iterDollarNode[loopNode.data.label] = loopState;
        iterDollarNode[`#${nodeNumberById[loopNode.id]}`] = loopState;
        iterFlowOutputs.set(loopNode.id, entry.item);
        iterCollectionOutputs.set(loopNode.id, { output: entry.item, sourceNodeId: loopNode.id });

        const iterContext: Record<string, unknown> = {
          ...parentContext,
          $node: iterDollarNode,
          ...(parentContext.loop ? { parentLoop: parentContext.loop } : {}),
          loop: loopState,
          [loopNode.id]: loopState,
          input: entry.item,
          $input: entry.item,
        };

        const recordIterOutput = (
          bNode: WorkflowNode,
          outVal: unknown,
          flowVal: unknown,
          passthroughCollection?: CollectionCarry
        ) => {
          iterContext[bNode.id] = outVal;
          iterDollarNode[bNode.id] = outVal;
          iterDollarNode[bNode.data.label] = outVal;
          iterDollarNode[`#${nodeNumberById[bNode.id]}`] = outVal;
          iterFlowOutputs.set(bNode.id, flowVal);
          if (passthroughCollection) {
            iterCollectionOutputs.set(bNode.id, passthroughCollection);
          } else {
            iterCollectionOutputs.set(bNode.id, { output: outVal, sourceNodeId: bNode.id });
          }
        };

        const iterSkipped = new Set<string>();
        const iterDisabledEdges = new Set<string>();
        const stepLogs: ExecutionStepLog[] = [];
        let lastHttp: Awaited<ReturnType<typeof executeHttpRequestNode>> | null = null;
        let itemFailed = false;
        let itemAborted = false;
        let itemError: string | null = null;
        const iterStarted = Date.now();
        let mergedExtra: Record<string, unknown> = {};

        for (const bNode of orderedBodyNodes) {
          if (signal.aborted) {
            itemAborted = true;
            break;
          }
          if (iterSkipped.has(bNode.id)) continue;

          // Transitive branch pruning: skip if not directly fed by Loop and ALL incoming body edges are skipped/disabled
          const directFromLoop = executableEdges.some(
            (e) => e.source === loopNode.id && e.sourceHandle !== 'done' && e.target === bNode.id
          );
          const { incoming: incomingInBody, activeIncoming: activeIncomingInBody } =
            partitionIncomingEdges(bodyEdges, bNode.id, iterSkipped, iterDisabledEdges);
          if (
            !directFromLoop &&
            incomingInBody.length > 0 &&
            activeIncomingInBody.length === 0
          ) {
            iterSkipped.add(bNode.id);
            continue;
          }

          // Resolve flowing input (`{{input}}` / `{{$input}}`) from immediate active upstream node (handle-aware!)
          const getIterEdgeFlow = (edge: WorkflowGraph['edges'][number]) => {
            if (edge.sourceHandle && iterFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
              return iterFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
            }
            return iterFlowOutputs.get(edge.source);
          };
          const getIterEdgeCollection = (edge: WorkflowGraph['edges'][number]): CollectionCarry | undefined => {
            if (edge.sourceHandle && iterCollectionOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
              return iterCollectionOutputs.get(`${edge.source}::${edge.sourceHandle}`);
            }
            return iterCollectionOutputs.get(edge.source);
          };
          const activeSrcEdge = activeIncomingInBody[0];
          const activeSrcId = activeSrcEdge?.source ?? (directFromLoop ? loopNode.id : undefined);
          const activeSrcNode = activeSrcId ? nodeById.get(activeSrcId) : undefined;
          const stepInput = activeSrcEdge
            ? getIterEdgeFlow(activeSrcEdge) ?? entry.item
            : activeSrcId !== undefined && iterFlowOutputs.has(activeSrcId)
              ? iterFlowOutputs.get(activeSrcId)
              : entry.item;
          const stepCollection: CollectionCarry | undefined = activeSrcEdge
            ? getIterEdgeCollection(activeSrcEdge)
            : activeSrcId !== undefined
              ? iterCollectionOutputs.get(activeSrcId)
              : undefined;
          iterContext.input = stepInput;
          iterContext.$input = stepInput;
          iterContext.$node = graphDupHelper.scopeDollarNode(bNode.id, iterDollarNode, iterContext);

          // Muted / Disabled Node: bypass cleanly while forwarding stepInput & collection downstream
          if (bNode.data.disabled) {
            recordIterOutput(bNode, stepInput ?? { muted: true }, stepInput, stepCollection);
            bumpNestedStat(bNode.id, false, stepInput ?? { muted: true });
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: 0,
              dataPreview: 'Muted (bypassed)',
            });
            continue;
          }

          // Pinned Sample Data (DEV/UAT only — NEVER short-circuits PROD!)
          if (bNode.data.pinnedOutput !== undefined && summary.env !== 'PROD') {
            const pinned = bNode.data.pinnedOutput;
            const flowVal = deriveFlowOutput(bNode.type, pinned, { insideLoop: true });
            recordIterOutput(bNode, pinned, flowVal);
            bumpNestedStat(bNode.id, false, pinned);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: 0,
              dataPreview: '📌 Pinned Data',
            });
            continue;
          }

          const stepStartedMs = Date.now();
          const currentItemHint = summarizeDataPreview(stepInput ?? entry.item);
          runRegistry.emit(executionId, {
            type: 'loop:node_step',
            loopNodeId: loopNode.id,
            loopDepth: depth,
            iterationPath: iterPath,
            nodeId: bNode.id,
            nodeType: bNode.type,
            nodeLabel: bNode.data.label,
            itemIndex: entry.itemIndex,
            total: entries.length,
            phase: 'started',
            dataPreview: currentItemHint,
          });

          try {
          if (bNode.type === 'loop') {
            // Recursive Nested Loop Execution! Uses collection-flow so If/Switch/Wait & direct Outer->Nested Loop work!
            const childPrimaryId = stepCollection?.sourceNodeId ?? activeSrcId;
            const childPrimaryOut = stepCollection?.output ?? stepInput;
            const childCfg = LoopConfigSchema.parse(bNode.data.config);
            const childRes = await executeLoopRecursive(
              bNode,
              iterContext,
              iterFlowOutputs,
              iterCollectionOutputs,
              childPrimaryId,
              childPrimaryOut,
              depth + 1,
              `${iterPath} › `,
              new Date().toISOString()
            );
            recordIterOutput(bNode, childRes, childRes);
            if (childRes.aborted || signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped by user',
                error: itemError,
              });
              break;
            }
            bumpNestedStat(bNode.id, childRes.failedCount > 0 && childRes.successCount === 0, childRes);
            if (childRes.failedCount > 0 && !childCfg.continueOnError) {
              itemFailed = true;
              itemError = `Nested loop "${bNode.data.label}" had ${childRes.failedCount} error(s)`;
            }
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: childRes.failedCount > 0 && childRes.successCount === 0 ? 'failed' : 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `${childRes.completed}/${childRes.total} sub-items (${childRes.successCount} OK)`,
              error: childRes.autoStoppedReason,
            });
          } else if (bNode.type === 'http_request') {
            const priorHttpStep = replayablePriorStepsByNodeId.get(bNode.id);
            if (priorHttpStep) {
              const replayedHeaders = priorHttpStep.responseHeaders ?? {};
              const replayedHttpOut = {
                ok: true,
                status: priorHttpStep.httpStatus,
                body: priorHttpStep.responseBody,
                headers: replayedHeaders,
                durationMs: 0,
                url: priorHttpStep.requestUrl ?? '',
                method: priorHttpStep.httpMethod ?? 'GET',
                error: null,
                _replayedFromStep: true,
              };
              recordIterOutput(bNode, replayedHttpOut, replayedHttpOut);
              lastHttp = {
                ok: true,
                status: priorHttpStep.httpStatus,
                body: priorHttpStep.responseBody,
                headers: replayedHeaders,
                durationMs: 0,
                method: priorHttpStep.httpMethod ?? 'GET',
                url: priorHttpStep.requestUrl ?? '',
                maskedHeaders: priorHttpStep.maskedHeaders ?? {},
                requestBody: priorHttpStep.requestBody,
                errorMessage: null,
              };
              stepLogs.push({
                ...priorHttpStep,
                durationMs: 0,
                replayed: true,
              });
              bumpNestedStat(bNode.id, false, replayedHttpOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: 0,
                dataPreview: `Replayed ${priorHttpStep.httpMethod ?? 'HTTP'} ${priorHttpStep.httpStatus ?? 200} (skipped duplicate)`,
              });
              continue;
            }
            const res = await executeHttpRequestNode(
              ctx,
              bNode,
              summary.env,
              iterContext,
              signal,
              summary.mode === 'dry_run'
            );
            const httpOut = {
              ok: res.ok,
              status: res.status,
              body: res.body,
              headers: res.headers,
              durationMs: res.durationMs,
              url: res.url,
              method: res.method,
              error: res.errorMessage,
            };
            recordIterOutput(bNode, httpOut, httpOut);
            lastHttp = res;
            stepLogs.push({
              nodeId: bNode.id,
              nodeLabel: bNode.data.label,
              nodeType: bNode.type,
              ok: res.ok,
              httpMethod: res.method,
              requestUrl: res.url,
              maskedHeaders: res.maskedHeaders,
              requestBody: res.requestBody ?? null,
              httpStatus: res.status,
              responseBody: res.body ?? null,
              responseHeaders: res.headers,
              errorMessage: res.errorMessage,
              durationMs: res.durationMs,
            });
            if (!res.ok) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
              } else {
                itemFailed = true;
                itemError = res.errorMessage ?? `HTTP ${res.status ?? 'ERROR'}`;
              }
            }
            bumpNestedStat(bNode.id, !res.ok && !signal.aborted, httpOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: res.ok ? 'success' : 'failed',
              durationMs: res.durationMs,
              dataPreview: signal.aborted
                ? 'Stopped by user'
                : summary.mode === 'dry_run'
                  ? `DRY-RUN ${res.method} ${res.url}`
                  : `${res.method} ${res.status ?? 'ERR'}${currentItemHint ? ` · ${currentItemHint}` : ''}`,
              error: res.errorMessage,
            });
            if (signal.aborted) {
              itemAborted = true;
              break;
            }
          } else if (bNode.type === 'if_condition') {
            const ifCfg = IfConditionConfigSchema.parse(bNode.data.config);
            const passed = evaluateIfCondition(ifCfg, iterContext);
            const branch: 'true' | 'false' = passed ? 'true' : 'false';
            const ifOut = { passed, branch };
            recordIterOutput(bNode, ifOut, stepInput, stepCollection);
            const disabledHandle = passed ? 'false' : 'true';
            for (const e of bodyEdges) {
              if (e.source === bNode.id && e.sourceHandle === disabledHandle) {
                iterDisabledEdges.add(e.id);
              }
            }
            bumpNestedStat(bNode.id, false, ifOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              branch,
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Branch: ${branch.toUpperCase()}`,
            });
          } else if (bNode.type === 'switch') {
            const swCfg = SwitchConfigSchema.parse(bNode.data.config);
            const swRes = evaluateSwitchNode(swCfg, iterContext);
            recordIterOutput(bNode, swRes, stepInput, stepCollection);
            for (const e of bodyEdges) {
              if (e.source === bNode.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
                iterDisabledEdges.add(e.id);
              }
            }
            bumpNestedStat(bNode.id, false, swRes);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Route: ${swRes.matchedLabel}`,
            });
          } else if (bNode.type === 'set_fields') {
            const sfCfg = SetFieldsConfigSchema.parse(bNode.data.config);
            const sfOut = applySetFields(sfCfg, stepInput, iterContext);
            recordIterOutput(bNode, sfOut, sfOut);
            bumpNestedStat(bNode.id, false, sfOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(sfOut),
            });
          } else if (bNode.type === 'wait') {
            const wCfg = WaitConfigSchema.parse(bNode.data.config);
            const waitMs = summary.mode === 'dry_run' ? 0 : wCfg.delayMs;
            if (waitMs > 0) await sleep(waitMs, signal);
            if (signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped during wait',
                error: itemError,
              });
              break;
            }
            const waitOut = { waitedMs: waitMs, note: wCfg.note };
            recordIterOutput(bNode, waitOut, stepInput, stepCollection);
            bumpNestedStat(bNode.id, false, waitOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Waited ${waitMs}ms`,
            });
          } else if (bNode.type === 'field_mapper') {
            const fmCfg = FieldMapperConfigSchema.parse(bNode.data.config);
            let rowObj: Record<string, unknown> = {};
            if (
              activeSrcNode?.type === 'http_request' &&
              stepInput &&
              typeof stepInput === 'object' &&
              'body' in (stepInput as Record<string, unknown>) &&
              (stepInput as { body?: unknown }).body &&
              typeof (stepInput as { body?: unknown }).body === 'object' &&
              !Array.isArray((stepInput as { body?: unknown }).body)
            ) {
              rowObj = (stepInput as { body: Record<string, unknown> }).body;
            } else if (stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)) {
              rowObj = stepInput as Record<string, unknown>;
            } else if (typeof entry.item === 'object' && entry.item !== null && !Array.isArray(entry.item)) {
              rowObj = entry.item as Record<string, unknown>;
            }
            const mapped = applyFieldMappings([rowObj], fmCfg);
            const mappedItem = mapped.items[0] ?? {};
            const fmOut = {
              ...mappedItem,
              item: mappedItem,
              items: mapped.items,
            };
            recordIterOutput(bNode, fmOut, mappedItem);
            bumpNestedStat(bNode.id, false, fmOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(mappedItem),
            });
          } else if (bNode.type === 'sql_query') {
            const sqlCfg = SqlQueryConfigSchema.parse(bNode.data.config);
            try {
              const rowsArr = extractArrayFromOutput(stepInput);
              const srcRows: Record<string, unknown>[] =
                rowsArr.length > 0
                  ? rowsArr.map((r) =>
                      r && typeof r === 'object' && !Array.isArray(r)
                        ? (r as Record<string, unknown>)
                        : { value: r }
                    )
                  : stepInput && typeof stepInput === 'object' && !Array.isArray(stepInput)
                    ? [stepInput as Record<string, unknown>]
                    : [];
              const firstPort = sqlCfg.inputPorts[0];
              const alias = firstPort?.alias || 'requests';
              const cols = Array.from(new Set(srcRows.slice(0, 10).flatMap((r) => Object.keys(r))));
              const sqlRes = await runSandboxedSqlQuery({
                sql: sqlCfg.sql,
                tables: [
                  {
                    portId: firstPort?.id || 'in',
                    alias,
                    label: firstPort?.label || alias,
                    columns: cols,
                    rows: srcRows,
                    joinKeyColumn: firstPort?.joinKeyColumn,
                  },
                ],
                dialect: sqlCfg.dialect,
                parseJsonColumns: sqlCfg.parseJsonColumns,
                omitNullFields: sqlCfg.omitNullFields,
                timeoutMs: sqlCfg.timeoutMs,
                maxRows: sqlCfg.maxRows,
                signal,
              });
              const firstRow = sqlRes.items[0];
              const sqlOut = {
                ...(firstRow ?? {}),
                item: firstRow,
                items: sqlRes.items,
                rows: sqlRes.items,
                columns: sqlRes.columns,
                rowCount: sqlRes.rowCount,
                durationMs: sqlRes.durationMs,
                dialect: sqlRes.dialect,
              };
              recordIterOutput(bNode, sqlOut, firstRow ?? sqlOut);
              bumpNestedStat(bNode.id, false, sqlOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: summarizeDataPreview(firstRow ?? sqlOut),
              });
            } catch (sqlErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              const errMsg = sqlErr instanceof Error ? sqlErr.message : String(sqlErr);
              const errOut = { error: errMsg, items: [], rows: [], rowCount: 0 };
              recordIterOutput(bNode, errOut, errOut);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: errMsg,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, errOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: errMsg,
              });
              itemFailed = true;
              itemError = errMsg;
              break;
            }
          } else if (bNode.type === 'code') {
            const codeCfg = CodeNodeConfigSchema.parse(bNode.data.config);
            const { inputs: resolvedInputs } = resolveCodeInputs(codeCfg.inputs, iterContext);
            try {
              const codeRes = await runUserCode({
                language: codeCfg.language,
                mode: 'per_item',
                singleItemMode: true,
                code: codeCfg.code,
                timeoutMs: codeCfg.timeoutMs,
                inputs: resolvedInputs,
                item: stepInput,
                index: entry.itemIndex,
                originalRow: entry.originalRow,
                nodes: iterContext,
                context: iterContext,
                signal,
              });
              const codeOut = codeRes.result ?? null;
              recordIterOutput(bNode, codeOut, codeRes.result);
              bumpNestedStat(bNode.id, false, codeOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: codeRes.durationMs,
                dataPreview: summarizeDataPreview(codeRes.result),
              });
            } catch (codeErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              itemFailed = true;
              itemError = codeErr instanceof Error ? codeErr.message : String(codeErr);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: itemError,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, { error: itemError });
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: itemError,
              });
              break;
            }
          } else if (bNode.type === 'db_operation') {
            const priorDbStep = replayablePriorStepsByNodeId.get(bNode.id);
            if (priorDbStep) {
              const rows = Array.isArray(priorDbStep.responseBody)
                ? (priorDbStep.responseBody as Record<string, unknown>[])
                : [];
              const reqObj =
                priorDbStep.requestBody && typeof priorDbStep.requestBody === 'object'
                  ? (priorDbStep.requestBody as { params?: unknown[] })
                  : null;
              const replayedDbOut = {
                ok: true,
                dialect: priorDbStep.dbDialect ?? 'sqlite',
                operation: priorDbStep.dbOperation ?? 'select',
                table: priorDbStep.dbTable ?? '',
                sql: priorDbStep.sql ?? '',
                params: Array.isArray(reqObj?.params) ? reqObj.params : [],
                rows,
                rowCount: rows.length,
                affectedRows: priorDbStep.affectedRows ?? 0,
                durationMs: 0,
                error: null,
                _replayedFromStep: true,
              };
              recordIterOutput(bNode, replayedDbOut, replayedDbOut);
              stepLogs.push({
                ...priorDbStep,
                durationMs: 0,
                replayed: true,
              });
              bumpNestedStat(bNode.id, false, replayedDbOut);
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'success',
                durationMs: 0,
                dataPreview: `Replayed DB ${(priorDbStep.dbOperation ?? 'SQL').toUpperCase()} ${priorDbStep.dbTable ?? ''} (skipped duplicate)`,
              });
              continue;
            }
            const dbOut = await executeDbOperationNode(
              ctx,
              bNode,
              summary.env,
              iterContext,
              signal,
              summary.mode === 'dry_run',
              confirmProd
            );
            recordIterOutput(bNode, dbOut, dbOut);
            stepLogs.push(dbOutToStepLog(bNode, dbOut));
            if (!dbOut.ok) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
              } else {
                itemFailed = true;
                itemError = dbOut.error ?? 'Database operation failed';
              }
            }
            bumpNestedStat(bNode.id, !dbOut.ok && !signal.aborted, dbOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: dbOut.ok ? 'success' : 'failed',
              durationMs: dbOut.durationMs,
              dataPreview: signal.aborted
                ? 'Stopped by user'
                : summary.mode === 'dry_run'
                  ? `DRY-RUN DB ${dbOut.operation.toUpperCase()} ${dbOut.table}`
                  : `DB ${dbOut.operation.toUpperCase()} ${dbOut.table} · ${
                      dbOut.operation === 'select'
                        ? `${dbOut.rowCount} row(s)`
                        : `${dbOut.affectedRows} affected`
                    }`,
              error: dbOut.error,
            });
            if (signal.aborted) {
              itemAborted = true;
              break;
            }
          } else if (bNode.type === 'custom_node') {
            const instCfg = CustomNodeInstanceConfigSchema.parse(bNode.data.config);
            try {
              const def = await getCustomNodeById(ctx, instCfg.customNodeId);
              if (!def) {
                throw new Error(`Custom node "${instCfg.customNodeId}" not found`);
              }
              const resolvedParams = resolveCustomNodeParams(
                def.paramsSchema,
                instCfg.params ?? {},
                iterContext
              );

              if (def.kind === 'composite') {
                const portInputs: Record<string, unknown> = {};
                for (const e of activeIncomingInBody) {
                  const pId = e.targetHandle || def.inputPorts[0]?.id || 'in';
                  portInputs[pId] = getIterEdgeFlow(e);
                }
                const defaultInPort = def.inputPorts[0]?.id || 'in';
                if (!(defaultInPort in portInputs)) {
                  portInputs[defaultInPort] = stepInput;
                }

                const compRes = await executeCompositeComponentNode(ctx, def, {
                  env: summary.env,
                  dryRun: summary.mode === 'dry_run',
                  confirmProd,
                  signal,
                  inputValue: portInputs[defaultInPort] ?? stepInput,
                  portInputs,
                  resolvedParams,
                  originalRow: entry.originalRow,
                  componentPath: bNode.data.label,
                  visitedComponentIds: new Set(),
                  depth: 0,
                });

                stepLogs.push(...compRes.steps);
                const compOut = {
                  ...(compRes.primaryOutput &&
                  typeof compRes.primaryOutput === 'object' &&
                  !Array.isArray(compRes.primaryOutput)
                    ? (compRes.primaryOutput as Record<string, unknown>)
                    : {}),
                  ...compRes,
                };
                recordIterOutput(bNode, compOut, compRes.primaryOutput);
                for (const [pId, pVal] of Object.entries(compRes.portOutputs)) {
                  iterFlowOutputs.set(`${bNode.id}::${pId}`, pVal);
                  iterCollectionOutputs.set(`${bNode.id}::${pId}`, {
                    output: pVal,
                    sourceNodeId: bNode.id,
                  });
                }
                if (compRes.aborted || signal.aborted) {
                  itemAborted = true;
                  itemError = 'Execution stopped by user';
                  runRegistry.emit(executionId, {
                    type: 'loop:node_step',
                    loopNodeId: loopNode.id,
                    loopDepth: depth,
                    iterationPath: iterPath,
                    nodeId: bNode.id,
                    nodeType: bNode.type,
                    nodeLabel: bNode.data.label,
                    itemIndex: entry.itemIndex,
                    total: entries.length,
                    phase: 'completed',
                    status: 'failed',
                    durationMs: compRes.durationMs,
                    dataPreview: 'Stopped by user',
                    error: itemError,
                  });
                  break;
                }
                // Multi-port branch pruning for outgoing edges of this Composite Component
                for (const e of bodyEdges) {
                  if (
                    e.source === bNode.id &&
                    e.sourceHandle &&
                    !compRes.activePorts.includes(e.sourceHandle)
                  ) {
                    iterDisabledEdges.add(e.id);
                  }
                }
                const hasErrorPortHandler = bodyEdges.some(
                  (e) => e.source === bNode.id && e.sourceHandle === 'error'
                );
                if (!compRes.ok && !hasErrorPortHandler) {
                  itemFailed = true;
                  itemError = compRes.error ?? `Component "${def.name}" failed`;
                }
                bumpNestedStat(bNode.id, !compRes.ok && !hasErrorPortHandler, compOut);
                runRegistry.emit(executionId, {
                  type: 'loop:node_step',
                  loopNodeId: loopNode.id,
                  loopDepth: depth,
                  iterationPath: iterPath,
                  nodeId: bNode.id,
                  nodeType: bNode.type,
                  nodeLabel: bNode.data.label,
                  itemIndex: entry.itemIndex,
                  total: entries.length,
                  phase: 'completed',
                  status: compRes.ok || hasErrorPortHandler ? 'success' : 'failed',
                  durationMs: compRes.durationMs,
                  dataPreview: `Ports: [${compRes.activePorts.join(', ')}] · ${compRes.stepsCount} step(s)`,
                  error: compRes.error,
                });
              } else {
                const codeRes = await runUserCode({
                  language: def.language,
                  mode: 'per_item',
                  singleItemMode: true,
                  code: def.code,
                  timeoutMs: def.timeoutMs,
                  item: stepInput,
                  index: entry.itemIndex,
                  originalRow: entry.originalRow,
                  params: resolvedParams,
                  nodes: iterContext,
                  context: iterContext,
                  signal,
                });
                const resObj =
                  codeRes.result !== null &&
                  typeof codeRes.result === 'object' &&
                  !Array.isArray(codeRes.result)
                    ? (codeRes.result as Record<string, unknown>)
                    : {};
                const customOut = {
                  ...resObj,
                  item: codeRes.result,
                  result: codeRes.result,
                  logs: codeRes.logs,
                };
                recordIterOutput(bNode, customOut, codeRes.result);
                bumpNestedStat(bNode.id, false, customOut);
                runRegistry.emit(executionId, {
                  type: 'loop:node_step',
                  loopNodeId: loopNode.id,
                  loopDepth: depth,
                  iterationPath: iterPath,
                  nodeId: bNode.id,
                  nodeType: bNode.type,
                  nodeLabel: bNode.data.label,
                  itemIndex: entry.itemIndex,
                  total: entries.length,
                  phase: 'completed',
                  status: 'success',
                  durationMs: codeRes.durationMs,
                  dataPreview: summarizeDataPreview(codeRes.result),
                });
              }
            } catch (codeErr) {
              if (signal.aborted) {
                itemAborted = true;
                itemError = 'Execution stopped by user';
                break;
              }
              itemFailed = true;
              itemError = codeErr instanceof Error ? codeErr.message : String(codeErr);
              stepLogs.push({
                nodeId: bNode.id,
                nodeLabel: bNode.data.label,
                nodeType: bNode.type,
                ok: false,
                httpMethod: null,
                requestUrl: null,
                maskedHeaders: null,
                requestBody: null,
                httpStatus: null,
                responseBody: null,
                errorMessage: itemError,
                durationMs: Date.now() - stepStartedMs,
              });
              bumpNestedStat(bNode.id, true, { error: itemError });
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                error: itemError,
              });
              break;
            }
          } else if (bNode.type === 'merge') {
            const mCfg = MergeConfigSchema.parse(bNode.data.config);
            const extra: Record<string, unknown> = {};
            for (const ef of mCfg.extraFields) {
              if (ef.key.trim()) {
                extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, iterContext);
              }
            }
            mergedExtra = extra;
            const mergeOut = {
              ...(mCfg.includeOriginalRow && entry.originalRow ? entry.originalRow : {}),
              ...extra,
              status: itemFailed ? 'failed' : 'success',
              httpStatus: lastHttp?.status ?? null,
            };
            recordIterOutput(bNode, mergeOut, mergeOut);
            bumpNestedStat(bNode.id, itemFailed, mergeOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: itemFailed ? 'failed' : 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: `Collected (${itemFailed ? 'FAIL' : 'OK'})`,
            });
          } else if (bNode.type === 'manual_form') {
            const mfCfg = ManualFormConfigSchema.parse(bNode.data.config);
            let record: Record<string, unknown> = {};
            if (mfCfg.mode === 'json') {
              record = JSON.parse(mfCfg.rawJson || '{}') as Record<string, unknown>;
            } else {
              for (const f of mfCfg.fields) {
                if (!f.name.trim()) continue;
                if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
                else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
                else record[f.name] = f.value;
              }
            }
            const mfOut = { ...record, item: record, items: [record], rows: [record] };
            recordIterOutput(bNode, mfOut, record);
            bumpNestedStat(bNode.id, false, mfOut);
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'success',
              durationMs: Date.now() - stepStartedMs,
              dataPreview: summarizeDataPreview(record),
            });
          } else {
            throw new Error(
              `Node type "${bNode.type}" ("${bNode.data.label}") is not supported inside a Loop body. Place "${bNode.type}" outside the loop (e.g. after the Loop's "done" output).`
            );
          }
          } catch (bodyErr) {
            if (signal.aborted) {
              itemAborted = true;
              itemError = 'Execution stopped by user';
              runRegistry.emit(executionId, {
                type: 'loop:node_step',
                loopNodeId: loopNode.id,
                loopDepth: depth,
                iterationPath: iterPath,
                nodeId: bNode.id,
                nodeType: bNode.type,
                nodeLabel: bNode.data.label,
                itemIndex: entry.itemIndex,
                total: entries.length,
                phase: 'completed',
                status: 'failed',
                durationMs: Date.now() - stepStartedMs,
                dataPreview: 'Stopped by user',
                error: itemError,
              });
              break;
            }
            const errMsg = bodyErr instanceof Error ? bodyErr.message : String(bodyErr);
            itemFailed = true;
            itemError = errMsg;
            stepLogs.push({
              nodeId: bNode.id,
              nodeLabel: bNode.data.label,
              nodeType: bNode.type,
              ok: false,
              httpMethod: null,
              requestUrl: null,
              maskedHeaders: null,
              requestBody: null,
              httpStatus: null,
              responseBody: null,
              errorMessage: errMsg,
              durationMs: Date.now() - stepStartedMs,
            });
            bumpNestedStat(bNode.id, true, { error: errMsg });
            runRegistry.emit(executionId, {
              type: 'loop:node_step',
              loopNodeId: loopNode.id,
              loopDepth: depth,
              iterationPath: iterPath,
              nodeId: bNode.id,
              nodeType: bNode.type,
              nodeLabel: bNode.data.label,
              itemIndex: entry.itemIndex,
              total: entries.length,
              phase: 'completed',
              status: 'failed',
              durationMs: Date.now() - stepStartedMs,
              error: errMsg,
            });
            break;
          }
        }

        const durationMs = Math.max(lastHttp?.durationMs ?? 0, Date.now() - iterStarted);
        const lastStep = stepLogs.length > 0 ? stepLogs[stepLogs.length - 1] : null;
        const itemStatus: ItemStatus =
          itemAborted || signal.aborted ? 'stopped' : itemFailed ? 'failed' : 'success';
        const finalErrorMessage =
          itemStatus === 'stopped' ? (itemError ?? 'Execution stopped by user') : itemError;

        const itemLog: ExecutionItemLog = {
          id: `item_${nanoid(12)}`,
          executionId,
          loopNodeId: loopNode.id,
          itemIndex: entry.itemIndex,
          status: itemStatus,
          originalRow: entry.originalRow,
          mappedPayload: entry.item,
          httpMethod: lastHttp?.method ?? lastStep?.httpMethod ?? null,
          requestUrl: lastHttp?.url ?? lastStep?.requestUrl ?? null,
          maskedHeaders: lastHttp?.maskedHeaders ?? lastStep?.maskedHeaders ?? null,
          requestBody: lastHttp?.requestBody ?? lastStep?.requestBody ?? entry.item,
          httpStatus: lastHttp?.status ?? lastStep?.httpStatus ?? null,
          responseBody: lastHttp?.body ?? lastStep?.responseBody ?? null,
          errorMessage: finalErrorMessage,
          durationMs,
          steps: stepLogs.length > 0 ? stepLogs : undefined,
          ...(Object.keys(mergedExtra).length > 0 ? { extra: mergedExtra } : {}),
          createdAt: new Date().toISOString(),
        };

        await insertItemLog(ctx, itemLog);
        allItemLogs.push(itemLog);
        if (isInPlaceRetry) {
          const prevCollectedIdx = collectedResults.findIndex(
            (r) =>
              r &&
              typeof r === 'object' &&
              (r as { itemIndex?: number }).itemIndex === entry.itemIndex
          );
          if (prevCollectedIdx >= 0) {
            collectedResults[prevCollectedIdx] = { ...itemLog, extra: mergedExtra };
          } else {
            collectedResults.push({ ...itemLog, extra: mergedExtra });
          }
        } else {
          collectedResults.push({
            ...itemLog,
            extra: mergedExtra,
          });
        }

        if (isInPlaceRetry) {
          if (itemStatus === 'success') {
            localSuccessCount += 1;
            localFailedCount = Math.max(0, localFailedCount - 1);
            if (depth === 0) {
              summary.successCount += 1;
              summary.failedCount = Math.max(0, summary.failedCount - 1);
            }
            consecutiveErrors = 0;
          }
        } else if (itemStatus === 'failed') {
          completed += 1;
          localFailedCount += 1;
          if (depth === 0) summary.failedCount += 1;
          consecutiveErrors += 1;
          if (
            !loopPauseActive &&
            cfg.stopOnConsecutiveErrors > 0 &&
            consecutiveErrors >= cfg.stopOnConsecutiveErrors
          ) {
            autoStoppedReason = `Auto-stopped after ${consecutiveErrors} consecutive errors`;
          }
        } else if (itemStatus === 'success') {
          completed += 1;
          localSuccessCount += 1;
          if (depth === 0) summary.successCount += 1;
          consecutiveErrors = 0;
        }

        runRegistry.emit(executionId, { type: 'item:logged', item: itemLog, loopDepth: depth });
        runRegistry.emit(executionId, {
          type: 'loop:progress',
          loopNodeId: loopNode.id,
          loopDepth: depth,
          completed,
          total: entries.length,
          successCount: depth === 0 ? summary.successCount : localSuccessCount,
          failedCount: depth === 0 ? summary.failedCount : localFailedCount,
        });

        return itemLog;
      };

      let pendingPausedFailedLogs: ExecutionItemLog[] = [];

      const runPauseCycle = async (): Promise<'resume' | 'stop'> => {
        while (pendingPausedFailedLogs.length > 0 && !signal.aborted) {
          const failedSnap = [...pendingPausedFailedLogs];
          const reason =
            failedSnap.length === 1
              ? `Paused on error at row #${failedSnap[0].itemIndex + 1}: ${failedSnap[0].errorMessage ?? 'Item failed'}`
              : `Paused after ${failedSnap.length} failed item(s) (latest row #${failedSnap[failedSnap.length - 1].itemIndex + 1})`;
          summary.status = 'paused';
          summary.error = reason;
          await updateExecutionRecord(ctx, executionId, {
            status: 'paused',
            error: reason,
            totalItems: summary.totalItems,
            successCount: summary.successCount,
            failedCount: summary.failedCount,
            skippedCount: summary.skippedCount,
          });
          runRegistry.emit(executionId, {
            type: 'execution:paused',
            execution: { ...summary },
            reason,
          });

          const decision = await runRegistry.waitForPauseDecision(executionId, pauseTimeoutMs);
          if (decision.action === 'stop' || signal.aborted) {
            summary.status = 'stopped';
            summary.error = null;
            return 'stop';
          }

          summary.status = 'running';
          summary.error = null;
          await updateExecutionRecord(ctx, executionId, { status: 'running', error: null });
          runRegistry.emit(executionId, {
            type: 'execution:resumed',
            execution: { ...summary },
            retryFailed: decision.retryFailed,
          });

          pendingPausedFailedLogs = [];
          consecutiveErrors = 0;

          if (decision.retryFailed) {
            for (const failedLog of failedSnap) {
              if (signal.aborted) return 'stop';
              const latestDbRow = await getExecutionItemLogRowById(ctx, failedLog.id);
              const patchedItem = latestDbRow?.mappedPayloadJson
                ? JSON.parse(latestDbRow.mappedPayloadJson)
                : failedLog.mappedPayload;
              const patchedOrigRow = latestDbRow?.originalRowJson
                ? JSON.parse(latestDbRow.originalRowJson)
                : failedLog.originalRow;
              const retryEntry: ItemInputEntry = {
                itemIndex: failedLog.itemIndex,
                item: patchedItem,
                originalRow: patchedOrigRow,
                priorSteps: failedLog.steps,
              };
              const retriedLog = await processOneItem(retryEntry, true);
              if (!retriedLog || signal.aborted) return 'stop';
              if (retriedLog.status === 'failed') {
                pendingPausedFailedLogs.push(retriedLog);
              }
            }
          }
        }
        return signal.aborted ? 'stop' : 'resume';
      };

      const concurrency = Math.max(1, Math.min(20, cfg.concurrency ?? 1));
      if (concurrency === 1) {
        for (let i = 0; i < entries.length; i++) {
          if (signal.aborted || autoStoppedReason) break;
          const itemLog = await processOneItem(entries[i], false);
          if (loopPauseActive && itemLog?.status === 'failed') {
            pendingPausedFailedLogs.push(itemLog);
            if (pendingPausedFailedLogs.length >= pauseAfterFailuresThreshold) {
              const res = await runPauseCycle();
              if (res === 'stop') break;
            }
          }
          if (i < entries.length - 1 && cfg.delayMs > 0 && !signal.aborted && !autoStoppedReason) {
            await sleep(cfg.delayMs, signal);
          }
        }
      } else {
        let cursor = 0;
        let fatalWorkerError: unknown = null;
        let activeWorkers = 0;
        let pauseGate: Promise<'resume' | 'stop'> | null = null;
        let resolvePauseGate: ((res: 'resume' | 'stop') => void) | null = null;
        let pauseCycleInProgress = false;

        const workers = Array.from(
          { length: Math.min(concurrency, entries.length) },
          async () => {
            while (!signal.aborted && !autoStoppedReason) {
              if (pauseGate) {
                const gateRes = await pauseGate;
                if (gateRes === 'stop' || signal.aborted) break;
                continue;
              }
              if (cursor >= entries.length) break;
              const idx = cursor++;
              activeWorkers += 1;
              let itemLog: ExecutionItemLog | null = null;
              try {
                itemLog = await processOneItem(entries[idx], false);
              } catch (workerErr) {
                if (!fatalWorkerError) fatalWorkerError = workerErr;
                abortController.abort();
                if (resolvePauseGate) {
                  const wake = resolvePauseGate;
                  pauseGate = null;
                  resolvePauseGate = null;
                  wake('stop');
                }
                throw workerErr;
              } finally {
                activeWorkers -= 1;
              }

              if (loopPauseActive && itemLog?.status === 'failed') {
                pendingPausedFailedLogs.push(itemLog);
                if (pendingPausedFailedLogs.length >= pauseAfterFailuresThreshold && !pauseGate) {
                  pauseGate = new Promise<'resume' | 'stop'>((resolve) => {
                    resolvePauseGate = resolve;
                  });
                }
              }

              if (pauseGate && activeWorkers === 0 && !pauseCycleInProgress) {
                pauseCycleInProgress = true;
                try {
                  const res = await runPauseCycle();
                  const wake = resolvePauseGate;
                  pauseGate = null;
                  resolvePauseGate = null;
                  wake?.(res);
                  if (res === 'stop') break;
                } finally {
                  pauseCycleInProgress = false;
                }
              }

              if (
                cfg.delayMs > 0 &&
                !signal.aborted &&
                !autoStoppedReason &&
                !pauseGate &&
                cursor < entries.length
              ) {
                await sleep(cfg.delayMs, signal);
              }
            }
          }
        );
        await Promise.allSettled(workers);
        if (fatalWorkerError) {
          throw fatalWorkerError;
        }
      }

      // At top-level loop completion, persist EACH body node's own actual last output!
      if (depth === 0) {
        const allScopeBodyIds = (scope?.bodyNodeIds ?? []).filter((bId) => allowedNodeIds.has(bId));
        for (const bId of allScopeBodyIds) {
          const bNode = graph.nodes.find((n) => n.id === bId);
          if (!bNode) continue;
          const st = nestedNodeStats.get(bNode.id);
          if (!st) continue;
          const runCount = st.count;
          const bStatus = st.failed > 0 && st.failed === st.count ? 'failed' : 'success';
          const bOut = st.lastOutput !== undefined ? st.lastOutput : { processed: runCount };
          nodeOutputs[bNode.id] = bOut;
          topDollarNode[bNode.id] = bOut;
          topDollarNode[bNode.data.label] = bOut;
          topDollarNode[`#${nodeNumberById[bNode.id]}`] = bOut;

          const { outputBytes: bodyOutBytes } = await insertNodeRun(ctx, {
            id: `nr_${nanoid(10)}`,
            executionId,
            nodeId: bNode.id,
            nodeType: bNode.type,
            nodeLabel: bNode.data.label,
            status: bStatus,
            itemCount: runCount,
            outputPreview: makePreview(bOut),
            output: bOut,
            startedAt: loopStartedAt,
            finishedAt: new Date().toISOString(),
          });
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: bNode.id,
            status: bStatus,
            itemCount: runCount,
            outputPreview: makePreview(bOut),
            ...buildNodeCompletedSseOutput(bOut, bodyOutBytes),
            dataPreview: summarizeDataPreview(bOut),
          });
        }
      }

      return {
        items: collectedResults,
        total: entries.length,
        completed,
        successCount: localSuccessCount,
        failedCount: localFailedCount,
        autoStoppedReason,
        aborted: signal.aborted,
      };
    };

    // Track disabled branches from top-level If/Switch nodes (transitive branch pruning)
    const skippedNodeIds = new Set<string>();
    const disabledTopEdgeIds = new Set<string>();

    for (const node of orderedTopNodes) {
      if (signal.aborted) {
        summary.status = 'stopped';
        break;
      }
      if (skippedNodeIds.has(node.id)) continue;

      const { incoming: incomingTop, activeIncoming: activeIncomingTop } =
        partitionIncomingEdges(topLevelEdges, node.id, skippedNodeIds, disabledTopEdgeIds);
      if (incomingTop.length > 0 && activeIncomingTop.length === 0) {
        skippedNodeIds.add(node.id);
        continue;
      }

      const nodeRunId = `nr_${nanoid(10)}`;
      const nodeStartedMs = Date.now();
      const nodeStartedAt = new Date(nodeStartedMs).toISOString();

      await insertNodeRun(ctx, {
        id: nodeRunId,
        executionId,
        nodeId: node.id,
        nodeType: node.type,
        nodeLabel: node.data.label,
        status: 'running',
        itemCount: 0,
        startedAt: nodeStartedAt,
      });

      runRegistry.emit(executionId, {
        type: 'node:started',
        nodeId: node.id,
        nodeType: node.type,
        nodeLabel: node.data.label,
      });

      try {
        let output: unknown = null;
        let itemCount = 0;
        let nodeLogs: string[] | null = null;
        let loopPersistSource: SavedLoopSourceRef = { executionId, loopNodeId: node.id };
        let skipLoopExternalization = false;

        const incomingEdges = executableEdges.filter(
          (e) =>
            e.target === node.id &&
            !skippedNodeIds.has(e.source) &&
            !disabledTopEdgeIds.has(e.id)
        );
        const getTopEdgeFlow = (edge: WorkflowGraph['edges'][number]) => {
          if (edge.sourceHandle && topFlowOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
            return topFlowOutputs.get(`${edge.source}::${edge.sourceHandle}`);
          }
          if (topFlowOutputs.has(edge.source)) {
            return topFlowOutputs.get(edge.source);
          }
          return nodeOutputs[edge.source];
        };
        const getTopEdgeCollection = (
          edge: WorkflowGraph['edges'][number]
        ): CollectionCarry | undefined => {
          if (edge.sourceHandle && topCollectionOutputs.has(`${edge.source}::${edge.sourceHandle}`)) {
            return topCollectionOutputs.get(`${edge.source}::${edge.sourceHandle}`);
          }
          if (topCollectionOutputs.has(edge.source)) {
            return topCollectionOutputs.get(edge.source);
          }
          if (nodeOutputs[edge.source] !== undefined) {
            return { output: nodeOutputs[edge.source], sourceNodeId: edge.source };
          }
          return undefined;
        };
        // Prefer an incoming source that carries an items/rows array when a node has multiple inputs (e.g. HTTP GET + Excel -> Code, even through If/Switch/Wait)
        const arrayEdge = incomingEdges.find((e) => {
          const colOut = getTopEdgeCollection(e)?.output;
          return extractArrayFromOutput(colOut).length > 0;
        });
        const primaryEdge = arrayEdge ?? incomingEdges[0];
        const primarySourceId = primaryEdge?.source;
        const primarySourceOutput = primarySourceId ? nodeOutputs[primarySourceId] : undefined;
        const primaryCollection = primaryEdge ? getTopEdgeCollection(primaryEdge) : undefined;
        const flowInput = primaryEdge ? getTopEdgeFlow(primaryEdge) : undefined;
        const nodeContext = buildTopContext(flowInput, node.id);

        // 1. Muted / Disabled node bypasses execution while passing flowInput & collection downstream cleanly
        if (node.data.disabled) {
          output = flowInput ?? { muted: true };
          nodeOutputs[node.id] = output;
          topDollarNode[node.id] = output;
          topDollarNode[node.data.label] = output;
          topDollarNode[`#${nodeNumberById[node.id]}`] = output;
          topFlowOutputs.set(node.id, flowInput);
          if (primaryCollection) {
            topCollectionOutputs.set(node.id, primaryCollection);
          }
          const preview = makePreview(output);
          const { outputBytes: mutedOutBytes } = await updateNodeRun(ctx, nodeRunId, {
            status: 'skipped',
            itemCount: 0,
            outputPreview: preview,
            output,
            finishedAt: new Date().toISOString(),
          });
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: node.id,
            status: 'success',
            itemCount: 0,
            outputPreview: preview,
            ...buildNodeCompletedSseOutput(output, mutedOutBytes),
            dataPreview: 'Muted (bypassed)',
            durationMs: 0,
          });
          continue;
        }

        // 1b. Retry Failed / Resume Incomplete: never re-fire top-level HTTP/DB/Composite side-effect nodes
        // that already succeeded (or did not fail in parent for retry_failed); replay saved output instead!
        if (
          (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete') &&
          summary.parentExecutionId &&
          (node.type === 'http_request' || node.type === 'db_operation' || node.type === 'custom_node')
        ) {
          let isSideEffectNode = node.type === 'http_request' || node.type === 'db_operation';
          if (node.type === 'custom_node') {
            const instCfg = CustomNodeInstanceConfigSchema.safeParse(node.data.config);
            if (instCfg.success && instCfg.data.customNodeId) {
              const maybeDef = await getCustomNodeById(ctx, instCfg.data.customNodeId);
              if (maybeDef?.kind === 'composite') isSideEffectNode = true;
            }
          }
          const shouldSkipReplay =
            isSideEffectNode &&
            (summary.mode === 'retry_failed'
              ? !parentFailedTopNodeIds.has(node.id)
              : ancestorSucceededTopNodeIds.has(node.id));
          if (shouldSkipReplay) {
            const replayed = savedParentNodeOutputs.has(node.id)
              ? savedParentNodeOutputs.get(node.id)
              : { skipped: true, reason: 'Skipped on retry/resume (no failure in parent execution)' };
            nodeOutputs[node.id] = replayed;
            topDollarNode[node.id] = replayed;
            topDollarNode[node.data.label] = replayed;
            topDollarNode[`#${nodeNumberById[node.id]}`] = replayed;
            topFlowOutputs.set(
              node.id,
              deriveFlowOutput(node.type, replayed, { insideLoop: false })
            );
            topCollectionOutputs.set(node.id, { output: replayed, sourceNodeId: node.id });
            if (
              node.type === 'db_operation' &&
              replayed &&
              typeof replayed === 'object' &&
              Array.isArray((replayed as { rows?: Record<string, unknown>[] }).rows)
            ) {
              nodeOriginalRows[node.id] = (replayed as { rows: Record<string, unknown>[] }).rows;
            }
            if (
              node.type === 'custom_node' &&
              replayed &&
              typeof replayed === 'object' &&
              'portOutputs' in replayed
            ) {
              const compSaved = replayed as {
                portOutputs?: Record<string, unknown>;
                activePorts?: string[];
              };
              if (compSaved.portOutputs && typeof compSaved.portOutputs === 'object') {
                for (const [pId, pVal] of Object.entries(compSaved.portOutputs)) {
                  topFlowOutputs.set(`${node.id}::${pId}`, pVal);
                  topCollectionOutputs.set(`${node.id}::${pId}`, {
                    output: pVal,
                    sourceNodeId: node.id,
                  });
                }
              }
              if (Array.isArray(compSaved.activePorts)) {
                for (const e of topLevelEdges) {
                  if (
                    e.source === node.id &&
                    e.sourceHandle &&
                    !compSaved.activePorts.includes(e.sourceHandle)
                  ) {
                    disabledTopEdgeIds.add(e.id);
                  }
                }
              }
            }
            const preview = makePreview(replayed);
            const { outputBytes: replayedOutBytes } = await updateNodeRun(ctx, nodeRunId, {
              status: 'skipped',
              itemCount: 0,
              outputPreview: preview,
              output: replayed,
              finishedAt: new Date().toISOString(),
            });
            runRegistry.emit(executionId, {
              type: 'node:completed',
              nodeId: node.id,
              status: 'success',
              itemCount: 0,
              outputPreview: preview,
              ...buildNodeCompletedSseOutput(replayed, replayedOutBytes),
              dataPreview: 'Skipped (reused from parent)',
              durationMs: 0,
            });
            continue;
          }
        }

        // 2. Pinned Sample Data (honored in DEV/UAT only — NEVER short-circuits PROD!)
        if (node.data.pinnedOutput !== undefined && summary.env !== 'PROD') {
          output = node.data.pinnedOutput;
          if (Array.isArray(output)) {
            itemCount = output.length;
          } else if (
            output &&
            typeof output === 'object' &&
            Array.isArray((output as { items?: unknown[] }).items)
          ) {
            itemCount = (output as { items: unknown[] }).items.length;
          } else {
            itemCount = 1;
          }
          nodeOutputs[node.id] = output;
          topDollarNode[node.id] = output;
          topDollarNode[node.data.label] = output;
          topDollarNode[`#${nodeNumberById[node.id]}`] = output;
          topFlowOutputs.set(
            node.id,
            deriveFlowOutput(node.type, output, {
              viaHandle: node.type === 'loop' ? 'done' : undefined,
              insideLoop: false,
            })
          );
          topCollectionOutputs.set(node.id, { output, sourceNodeId: node.id });
          const preview = makePreview(output);
          const { outputBytes: pinnedOutBytes } = await updateNodeRun(ctx, nodeRunId, {
            status: 'success',
            itemCount,
            outputPreview: preview,
            output,
            finishedAt: new Date().toISOString(),
          });
          runRegistry.emit(executionId, {
            type: 'node:completed',
            nodeId: node.id,
            status: 'success',
            itemCount,
            outputPreview: preview,
            ...buildNodeCompletedSseOutput(output, pinnedOutBytes),
            dataPreview: '📌 Pinned Data',
            durationMs: 0,
          });
          continue;
        }

        switch (node.type) {
          case 'excel_input': {
            const cfg = ExcelInputConfigSchema.parse(node.data.config);
            output = {
              fileName: cfg.fileName ?? 'manual-table',
              sheetName: cfg.sheetName ?? '',
              columns: cfg.columns,
              rows: cfg.rows,
              items: cfg.rows,
            };
            nodeOriginalRows[node.id] = cfg.rows;
            itemCount = cfg.rows.length;
            break;
          }

          case 'manual_form': {
            const cfg = ManualFormConfigSchema.parse(node.data.config);
            let record: Record<string, unknown> = {};
            if (cfg.mode === 'json') {
              record = JSON.parse(cfg.rawJson || '{}') as Record<string, unknown>;
            } else {
              for (const f of cfg.fields) {
                if (!f.name.trim()) continue;
                if (f.type === 'number') record[f.name] = f.value === '' ? null : Number(f.value);
                else if (f.type === 'boolean') record[f.name] = f.value.toLowerCase() === 'true';
                else record[f.name] = f.value;
              }
            }
            if (
              webhookPayload !== undefined &&
              typeof webhookPayload === 'object' &&
              webhookPayload !== null &&
              !Array.isArray(webhookPayload)
            ) {
              record = { ...record, ...(webhookPayload as Record<string, unknown>) };
            }
            output = {
              ...record,
              item: record,
              items: [record],
              rows: [record],
            };
            nodeOriginalRows[node.id] = [record];
            itemCount = 1;
            break;
          }

          case 'field_mapper': {
            const cfg = FieldMapperConfigSchema.parse(node.data.config);
            const extractTableFromOutput = (
              srcOut: unknown
            ): { rows: Record<string, unknown>[]; columns: string[] } => {
              const extractedArr = extractArrayFromOutput(srcOut);
              let extractedRows: Record<string, unknown>[] = [];
              if (extractedArr.length > 0) {
                extractedRows = extractedArr.map((r) =>
                  r && typeof r === 'object' && !Array.isArray(r)
                    ? (r as Record<string, unknown>)
                    : { value: r }
                );
              } else if (srcOut && typeof srcOut === 'object') {
                const srcObj = srcOut as Record<string, unknown>;
                if (srcObj.body && typeof srcObj.body === 'object' && !Array.isArray(srcObj.body)) {
                  extractedRows = [srcObj.body as Record<string, unknown>];
                } else if (srcObj.item && typeof srcObj.item === 'object' && !Array.isArray(srcObj.item)) {
                  extractedRows = [srcObj.item as Record<string, unknown>];
                }
              }
              const explicitCols =
                srcOut &&
                typeof srcOut === 'object' &&
                Array.isArray((srcOut as { columns?: unknown }).columns)
                  ? ((srcOut as { columns: unknown[] }).columns.map(String))
                  : Array.from(
                      new Set(extractedRows.slice(0, 10).flatMap((r) => Object.keys(r)))
                    );
              return { rows: extractedRows, columns: explicitCols };
            };

            const isMultiTableMode =
              cfg.inputPorts.length > 0 ||
              cfg.arrayMappings.length > 0 ||
              Boolean(cfg.primaryKeyColumn?.trim());

            if (isMultiTableMode) {
              const tables: Record<string, MapperTableInput> = {};
              for (const port of cfg.inputPorts) {
                tables[port.id] = {
                  portId: port.id,
                  label: port.label || port.id,
                  columns: [],
                  rows: [],
                };
              }

              for (const edge of incomingEdges) {
                const targetPortId =
                  (edge.targetHandle && edge.targetHandle !== '__add_port__'
                    ? edge.targetHandle
                    : undefined) ??
                  cfg.primaryPortId ??
                  cfg.inputPorts[0]?.id ??
                  edge.source;
                const srcOut = nodeOutputs[edge.source];
                const { rows: portRows, columns: portCols } = extractTableFromOutput(srcOut);
                const portMeta = cfg.inputPorts.find((p) => p.id === targetPortId);
                const srcNodeLabel = nodeById.get(edge.source)?.data.label;
                const existingTable = tables[targetPortId];
                if (existingTable) {
                  existingTable.rows = [...existingTable.rows, ...portRows];
                  existingTable.columns = Array.from(
                    new Set([...existingTable.columns, ...portCols])
                  );
                } else {
                  tables[targetPortId] = {
                    portId: targetPortId,
                    label: portMeta?.label || srcNodeLabel || targetPortId,
                    columns: portCols,
                    rows: portRows,
                  };
                }
              }

              const mapped = applyMultiTableFieldMappings(tables, cfg);
              if (mapped.fatalKeyErrors.length > 0) {
                const previewErrs = mapped.fatalKeyErrors.slice(0, 5).join('; ');
                throw new Error(
                  `Field Mapper key validation failed (${mapped.fatalKeyErrors.length} error(s)): ${previewErrs}`
                );
              }
              if (cfg.failOnOrphanChildRows && mapped.diagnostics.orphanChildRows.length > 0) {
                const sampleOrphans = mapped.diagnostics.orphanChildRows
                  .slice(0, 5)
                  .map(
                    (o) =>
                      `${o.childPortLabel}[row ${o.rowIndex + 1}] key="${o.key || '(empty)'}"`
                  )
                  .join(', ');
                throw new Error(
                  `Field Mapper found ${mapped.diagnostics.orphanChildRows.length} orphan child row(s) with no matching primary key: ${sampleOrphans}`
                );
              }

              output = {
                ...(mapped.items[0] ?? {}),
                item: mapped.items[0],
                items: mapped.items,
                rows: mapped.items,
                originalRows: mapped.primaryRows,
                validationErrors: mapped.validationErrors,
                diagnostics: mapped.diagnostics,
              };
              nodeOriginalRows[node.id] = mapped.primaryRows;
              itemCount = mapped.items.length;
              break;
            }

            const { rows } = extractTableFromOutput(primarySourceOutput);
            const mapped = applyFieldMappings(rows, cfg);
            output = {
              ...(mapped.items[0] ?? {}),
              item: mapped.items[0],
              items: mapped.items,
              rows: mapped.items,
              originalRows: rows,
              validationErrors: mapped.validationErrors,
            };
            nodeOriginalRows[node.id] = rows;
            itemCount = mapped.items.length;
            break;
          }

          case 'sql_query': {
            const cfg = SqlQueryConfigSchema.parse(node.data.config);
            const extractTableFromOutput = (
              srcOut: unknown
            ): { rows: Record<string, unknown>[]; columns: string[] } => {
              const extractedArr = extractArrayFromOutput(srcOut);
              let extractedRows: Record<string, unknown>[] = [];
              if (extractedArr.length > 0) {
                extractedRows = extractedArr.map((r) =>
                  r && typeof r === 'object' && !Array.isArray(r)
                    ? (r as Record<string, unknown>)
                    : { value: r }
                );
              } else if (srcOut && typeof srcOut === 'object') {
                const srcObj = srcOut as Record<string, unknown>;
                if (srcObj.body && typeof srcObj.body === 'object' && !Array.isArray(srcObj.body)) {
                  extractedRows = [srcObj.body as Record<string, unknown>];
                } else if (srcObj.item && typeof srcObj.item === 'object' && !Array.isArray(srcObj.item)) {
                  extractedRows = [srcObj.item as Record<string, unknown>];
                }
              }
              const explicitCols =
                srcOut &&
                typeof srcOut === 'object' &&
                Array.isArray((srcOut as { columns?: unknown }).columns)
                  ? (srcOut as { columns: unknown[] }).columns.map(String)
                  : Array.from(
                      new Set(extractedRows.slice(0, 10).flatMap((r) => Object.keys(r)))
                    );
              return { rows: extractedRows, columns: explicitCols };
            };

            const tablesByPort = new Map<string, SqlTableInput>();
            const usedAliases = new Set<string>();

            for (const port of cfg.inputPorts) {
              const alias = port.alias.trim() || sanitizeSqlAlias(port.label || port.id, usedAliases);
              usedAliases.add(alias.toLowerCase());
              tablesByPort.set(port.id, {
                portId: port.id,
                alias,
                label: port.label || alias,
                columns: [],
                rows: [],
                joinKeyColumn: port.joinKeyColumn,
              });
            }

            for (const edge of incomingEdges) {
              const targetPortId =
                (edge.targetHandle && edge.targetHandle !== '__add_port__'
                  ? edge.targetHandle
                  : undefined) ??
                cfg.primaryPortId ??
                cfg.inputPorts[0]?.id ??
                edge.source;
              const srcOut = nodeOutputs[edge.source];
              const { rows: portRows, columns: portCols } = extractTableFromOutput(srcOut);
              const srcNodeLabel = nodeById.get(edge.source)?.data.label;
              const existingTable = tablesByPort.get(targetPortId);
              if (existingTable) {
                existingTable.rows = [...existingTable.rows, ...portRows];
                existingTable.columns = Array.from(
                  new Set([...existingTable.columns, ...portCols])
                );
              } else {
                const derivedAlias = sanitizeSqlAlias(srcNodeLabel || targetPortId, usedAliases);
                usedAliases.add(derivedAlias.toLowerCase());
                tablesByPort.set(targetPortId, {
                  portId: targetPortId,
                  alias: derivedAlias,
                  label: srcNodeLabel || derivedAlias,
                  columns: portCols,
                  rows: portRows,
                });
              }
            }

            const tables = Array.from(tablesByPort.values());
            const sqlRes = await runSandboxedSqlQuery({
              sql: cfg.sql,
              tables,
              dialect: cfg.dialect,
              parseJsonColumns: cfg.parseJsonColumns,
              omitNullFields: cfg.omitNullFields,
              timeoutMs: cfg.timeoutMs,
              maxRows: cfg.maxRows,
              signal,
            });

            const { diagnostics, fatalKeyErrors } = computeSqlQueryDiagnostics(
              tables,
              cfg,
              sqlRes.items
            );

            if (cfg.failOnKeyErrors && fatalKeyErrors.length > 0) {
              const previewErrs = fatalKeyErrors.slice(0, 5).join('; ');
              throw new Error(
                `SQL Query key validation failed (${fatalKeyErrors.length} error(s)): ${previewErrs}`
              );
            }
            if (cfg.failOnOrphanChildRows && diagnostics.orphanChildRows.length > 0) {
              const sampleOrphans = diagnostics.orphanChildRows
                .slice(0, 5)
                .map(
                  (o) =>
                    `${o.childPortLabel}[row ${o.rowIndex + 1}] key="${o.key || '(empty)'}"`
                )
                .join(', ');
              throw new Error(
                `SQL Query found ${diagnostics.orphanChildRows.length} orphan child row(s) with no matching primary key: ${sampleOrphans}`
              );
            }

            const primaryTable =
              (cfg.primaryPortId ? tablesByPort.get(cfg.primaryPortId) : undefined) ?? tables[0];
            const firstItem = sqlRes.items[0];
            output = {
              ...(firstItem ?? {}),
              item: firstItem,
              items: sqlRes.items,
              rows: sqlRes.items,
              columns: sqlRes.columns,
              rowCount: sqlRes.rowCount,
              durationMs: sqlRes.durationMs,
              dialect: sqlRes.dialect,
              originalRows: primaryTable?.rows ?? sqlRes.items,
              diagnostics,
            };
            nodeOriginalRows[node.id] =
              primaryTable && primaryTable.rows.length === sqlRes.items.length
                ? primaryTable.rows
                : sqlRes.items;
            itemCount = sqlRes.items.length;
            break;
          }

          case 'code': {
            const cfg = CodeNodeConfigSchema.parse(node.data.config);
            const { inputs: resolvedInputs } = resolveCodeInputs(cfg.inputs, nodeContext);
            const effectiveMode = isLegacyPerItemCodeConfig(cfg) ? 'per_item' : 'all_items';
            const srcObj =
              primarySourceOutput && typeof primarySourceOutput === 'object' && !Array.isArray(primarySourceOutput)
                ? (primarySourceOutput as {
                    rows?: unknown[];
                    items?: unknown[];
                    item?: unknown;
                    originalRows?: Record<string, unknown>[];
                  })
                : {};
            const inputItems = Array.isArray(primarySourceOutput)
              ? primarySourceOutput
              : Array.isArray(srcObj.items)
                ? srcObj.items
                : Array.isArray(srcObj.rows)
                  ? srcObj.rows
                  : srcObj.item !== undefined
                    ? [srcObj.item]
                    : primarySourceOutput !== undefined
                      ? [primarySourceOutput]
                      : [];
            const origRows =
              srcObj.originalRows ??
              (primarySourceId ? nodeOriginalRows[primarySourceId] ?? [] : []);

            const codeRes = await runUserCode({
              language: cfg.language,
              mode: effectiveMode,
              code: cfg.code,
              timeoutMs: cfg.timeoutMs,
              inputs: resolvedInputs,
              items: inputItems,
              originalRows: origRows,
              nodes: nodeOutputs,
              context: nodeContext,
              signal,
            });

            if (Array.isArray(codeRes.logs) && codeRes.logs.length > 0) {
              nodeLogs = codeRes.logs.slice(0, 50).map((line) => String(line).slice(0, 400));
            }

            if (Array.isArray(codeRes.result)) {
              const arr = codeRes.result;
              output = arr;
              if (origRows.length === arr.length) {
                nodeOriginalRows[node.id] = origRows;
              }
              itemCount = arr.length;
            } else {
              output = codeRes.result ?? null;
              itemCount = codeRes.result !== undefined && codeRes.result !== null ? 1 : 0;
            }
            break;
          }

          case 'custom_node': {
            const instCfg = CustomNodeInstanceConfigSchema.parse(node.data.config);
            if (!instCfg.customNodeId) {
              throw new Error('Custom node is not bound to a Custom Node definition');
            }
            const def = await getCustomNodeById(ctx, instCfg.customNodeId);
            if (!def) {
              throw new Error(`Custom node definition "${instCfg.customNodeId}" not found`);
            }
            const resolvedParams = resolveCustomNodeParams(
              def.paramsSchema,
              instCfg.params ?? {},
              nodeContext
            );

            if (def.kind === 'composite') {
              const portInputs: Record<string, unknown> = {};
              for (const e of incomingEdges) {
                const pId = e.targetHandle || def.inputPorts[0]?.id || 'in';
                portInputs[pId] = getTopEdgeFlow(e);
              }
              const defaultInPort = def.inputPorts[0]?.id || 'in';
              if (!(defaultInPort in portInputs)) {
                portInputs[defaultInPort] = flowInput;
              }
              const origRowObj =
                flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                  ? (flowInput as Record<string, unknown>)
                  : null;

              const compRes = await executeCompositeComponentNode(ctx, def, {
                env: summary.env,
                dryRun: summary.mode === 'dry_run',
                confirmProd,
                signal,
                inputValue: portInputs[defaultInPort] ?? flowInput,
                portInputs,
                resolvedParams,
                originalRow: origRowObj,
                componentPath: node.data.label,
                visitedComponentIds: new Set(),
                depth: 0,
              });

              output = {
                ...(compRes.primaryOutput &&
                typeof compRes.primaryOutput === 'object' &&
                !Array.isArray(compRes.primaryOutput)
                  ? (compRes.primaryOutput as Record<string, unknown>)
                  : {}),
                ...compRes,
                customNodeName: def.name,
              };
              itemCount = compRes.items.length || 1;

              // Store per-port outputs & prune inactive top-level outgoing handles
              for (const [pId, pVal] of Object.entries(compRes.portOutputs)) {
                topFlowOutputs.set(`${node.id}::${pId}`, pVal);
                topCollectionOutputs.set(`${node.id}::${pId}`, {
                  output: pVal,
                  sourceNodeId: node.id,
                });
              }
              for (const e of topLevelEdges) {
                if (
                  e.source === node.id &&
                  e.sourceHandle &&
                  !compRes.activePorts.includes(e.sourceHandle)
                ) {
                  disabledTopEdgeIds.add(e.id);
                }
              }

              // Log composite inner HTTP/DB steps to permanent audit log so Audit Logs & Dry-Run show them!
              if (compRes.steps.length > 0 || compRes.aborted) {
                const lastStep = compRes.steps[compRes.steps.length - 1];
                const compItemStatus: ItemStatus =
                  compRes.aborted || signal.aborted ? 'stopped' : compRes.ok ? 'success' : 'failed';
                const itemLog: ExecutionItemLog = {
                  id: `item_${nanoid(12)}`,
                  executionId,
                  loopNodeId: node.id,
                  itemIndex: 0,
                  status: compItemStatus,
                  originalRow: origRowObj,
                  mappedPayload: portInputs[defaultInPort] ?? null,
                  httpMethod: lastStep?.httpMethod ?? null,
                  requestUrl: lastStep?.requestUrl ?? null,
                  maskedHeaders: lastStep?.maskedHeaders ?? null,
                  requestBody: lastStep?.requestBody ?? null,
                  httpStatus: lastStep?.httpStatus ?? null,
                  responseBody: compRes.primaryOutput ?? lastStep?.responseBody ?? null,
                  errorMessage:
                    compItemStatus === 'stopped'
                      ? (compRes.error ?? 'Execution stopped by user')
                      : compRes.error,
                  durationMs: compRes.durationMs,
                  steps: compRes.steps.length > 0 ? compRes.steps : undefined,
                  createdAt: new Date().toISOString(),
                };
                await insertItemLog(ctx, itemLog);
                allItemLogs.push(itemLog);
                if (compItemStatus === 'success') {
                  summary.totalItems += 1;
                  summary.successCount += 1;
                } else if (compItemStatus === 'failed') {
                  summary.totalItems += 1;
                  summary.failedCount += 1;
                } else {
                  summary.status = 'stopped';
                }
                runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
              }
              break;
            }

            const srcObj = (primarySourceOutput ?? {}) as {
              rows?: unknown[];
              items?: unknown[];
              item?: unknown;
              originalRows?: Record<string, unknown>[];
            };
            const inputItems = Array.isArray(srcObj.items)
              ? srcObj.items
              : Array.isArray(srcObj.rows)
                ? srcObj.rows
                : srcObj.item !== undefined
                  ? [srcObj.item]
                  : primarySourceOutput !== undefined
                    ? [primarySourceOutput]
                    : [];
            const origRows =
              srcObj.originalRows ??
              (primarySourceId ? nodeOriginalRows[primarySourceId] ?? [] : []);

            const codeRes = await runUserCode({
              language: def.language,
              mode: def.mode,
              code: def.code,
              timeoutMs: def.timeoutMs,
              items: inputItems,
              originalRows: origRows,
              params: resolvedParams,
              nodes: nodeOutputs,
              context: nodeContext,
              signal,
            });

            if (Array.isArray(codeRes.logs) && codeRes.logs.length > 0) {
              nodeLogs = codeRes.logs.slice(0, 50).map((line) => String(line).slice(0, 400));
            }

            if (Array.isArray(codeRes.result)) {
              const arr = codeRes.result;
              output = {
                items: arr,
                rows: arr,
                originalRows: origRows.length === arr.length ? origRows : undefined,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              if (origRows.length === arr.length) {
                nodeOriginalRows[node.id] = origRows;
              }
              itemCount = arr.length;
            } else if (
              codeRes.result !== null &&
              typeof codeRes.result === 'object' &&
              'items' in codeRes.result &&
              Array.isArray((codeRes.result as { items: unknown[] }).items)
            ) {
              const obj = codeRes.result as Record<string, unknown> & { items: unknown[] };
              output = {
                ...obj,
                rows: obj.items,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              itemCount = obj.items.length;
            } else {
              const singleList =
                codeRes.result !== undefined && codeRes.result !== null ? [codeRes.result] : [];
              const resObj =
                codeRes.result !== null &&
                typeof codeRes.result === 'object' &&
                !Array.isArray(codeRes.result)
                  ? (codeRes.result as Record<string, unknown>)
                  : {};
              output = {
                ...resObj,
                result: codeRes.result,
                item: codeRes.result,
                items: singleList,
                rows: singleList,
                logs: codeRes.logs,
                durationMs: codeRes.durationMs,
                customNodeName: def.name,
              };
              itemCount = singleList.length;
            }
            break;
          }

          case 'if_condition': {
            const cfg = IfConditionConfigSchema.parse(node.data.config);
            const passed = evaluateIfCondition(cfg, nodeContext);
            output = { passed, branch: passed ? 'true' : 'false' };
            itemCount = 1;
            const disabledHandle = passed ? 'false' : 'true';
            for (const e of topLevelEdges) {
              if (e.source === node.id && e.sourceHandle === disabledHandle) {
                disabledTopEdgeIds.add(e.id);
              }
            }
            break;
          }

          case 'switch': {
            const cfg = SwitchConfigSchema.parse(node.data.config);
            const swRes = evaluateSwitchNode(cfg, nodeContext);
            output = swRes;
            itemCount = 1;
            for (const e of topLevelEdges) {
              if (e.source === node.id && (e.sourceHandle || 'default') !== swRes.matchedHandle) {
                disabledTopEdgeIds.add(e.id);
              }
            }
            break;
          }

          case 'set_fields': {
            const cfg = SetFieldsConfigSchema.parse(node.data.config);
            const sourceForExtract = primaryCollection?.output ?? primarySourceOutput;
            const extractedArr = extractArrayFromOutput(sourceForExtract);
            if (extractedArr.length > 0) {
              const transformed = extractedArr.map((rowItem) => {
                const rowCtx = { ...nodeContext, input: rowItem, $input: rowItem };
                return applySetFields(cfg, rowItem, rowCtx);
              });
              output = {
                ...(transformed[0] ?? {}),
                item: transformed[0],
                items: transformed,
                rows: transformed,
              };
              itemCount = transformed.length;
            } else {
              const single = applySetFields(cfg, flowInput, nodeContext);
              output = single;
              itemCount = 1;
            }
            break;
          }

          case 'wait': {
            const cfg = WaitConfigSchema.parse(node.data.config);
            const waitMs = summary.mode === 'dry_run' ? 0 : cfg.delayMs;
            if (waitMs > 0) await sleep(waitMs, signal);
            output = { waitedMs: waitMs, note: cfg.note };
            itemCount = 1;
            break;
          }

          case 'merge': {
            const cfg = MergeConfigSchema.parse(node.data.config);
            const collected: unknown[] = [];
            for (const e of incomingEdges) {
              const srcVal = nodeOutputs[e.source];
              if (srcVal && typeof srcVal === 'object' && 'items' in srcVal && Array.isArray((srcVal as { items: unknown[] }).items)) {
                collected.push(...(srcVal as { items: unknown[] }).items);
              } else if (srcVal !== undefined) {
                collected.push(srcVal);
              }
            }
            const extra: Record<string, unknown> = {};
            for (const ef of cfg.extraFields) {
              if (ef.key.trim()) {
                extra[ef.key.trim()] = resolveTemplatePreservingType(ef.expression, nodeContext);
              }
            }
            output = { ...extra, items: collected, count: collected.length, mode: cfg.mode };
            itemCount = collected.length;
            break;
          }

          case 'http_request': {
            const singleContext: Record<string, unknown> = { ...nodeContext };
            // Backward compatibility: if upstream provided a single item (e.g. Manual Form -> HTTP directly with {{loop.item}})
            if (flowInput !== undefined) {
              singleContext.loop = { item: flowInput, index: 0, rowNumber: 1, total: 1, originalRow: flowInput };
            }

            const res = await executeHttpRequestNode(
              ctx,
              node,
              summary.env,
              singleContext,
              signal,
              summary.mode === 'dry_run'
            );
            output = {
              ok: res.ok,
              status: res.status,
              body: res.body,
              headers: res.headers,
              durationMs: res.durationMs,
              url: res.url,
              method: res.method,
              error: res.errorMessage,
            };
            itemCount = 1;

            // Log standalone HTTP request to permanent audit log too!
            const origRowObj =
              flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                ? (flowInput as Record<string, unknown>)
                : null;
            const httpItemStatus: ItemStatus =
              !res.ok && signal.aborted ? 'stopped' : res.ok ? 'success' : 'failed';
            const itemLog: ExecutionItemLog = {
              id: `item_${nanoid(12)}`,
              executionId,
              loopNodeId: node.id,
              itemIndex: 0,
              status: httpItemStatus,
              originalRow: origRowObj,
              mappedPayload: res.requestBody ?? null,
              httpMethod: res.method,
              requestUrl: res.url,
              maskedHeaders: res.maskedHeaders,
              requestBody: res.requestBody ?? null,
              httpStatus: res.status,
              responseBody: res.body ?? null,
              errorMessage:
                httpItemStatus === 'stopped'
                  ? (res.errorMessage ?? 'Execution stopped by user')
                  : res.errorMessage,
              durationMs: res.durationMs,
              steps: [
                {
                  nodeId: node.id,
                  nodeLabel: node.data.label,
                  nodeType: node.type,
                  ok: res.ok,
                  httpMethod: res.method,
                  requestUrl: res.url,
                  maskedHeaders: res.maskedHeaders,
                  requestBody: res.requestBody ?? null,
                  httpStatus: res.status,
                  responseBody: res.body ?? null,
                  errorMessage: res.errorMessage,
                  durationMs: res.durationMs,
                },
              ],
              createdAt: new Date().toISOString(),
            };
            await insertItemLog(ctx, itemLog);
            allItemLogs.push(itemLog);
            if (httpItemStatus === 'success') {
              summary.totalItems += 1;
              summary.successCount += 1;
            } else if (httpItemStatus === 'failed') {
              summary.totalItems += 1;
              summary.failedCount += 1;
            } else {
              summary.status = 'stopped';
            }
            runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
            break;
          }

          case 'db_operation': {
            const singleContext: Record<string, unknown> = { ...nodeContext };
            if (flowInput !== undefined) {
              singleContext.loop = {
                item: flowInput,
                index: 0,
                rowNumber: 1,
                total: 1,
                originalRow: flowInput,
              };
            }

            const dbOut = await executeDbOperationNode(
              ctx,
              node,
              summary.env,
              singleContext,
              signal,
              summary.mode === 'dry_run',
              confirmProd
            );
            output = dbOut;
            itemCount = dbOut.operation === 'select' ? dbOut.rowCount : dbOut.affectedRows || 1;
            if (dbOut.rows.length > 0) {
              nodeOriginalRows[node.id] = dbOut.rows;
            }

            const origRowObj =
              flowInput && typeof flowInput === 'object' && !Array.isArray(flowInput)
                ? (flowInput as Record<string, unknown>)
                : null;
            const stepLog = dbOutToStepLog(node, dbOut);
            const dbItemStatus: ItemStatus =
              !dbOut.ok && signal.aborted ? 'stopped' : dbOut.ok ? 'success' : 'failed';
            const itemLog: ExecutionItemLog = {
              id: `item_${nanoid(12)}`,
              executionId,
              loopNodeId: node.id,
              itemIndex: 0,
              status: dbItemStatus,
              originalRow: origRowObj,
              mappedPayload: { sql: dbOut.sql, params: dbOut.params },
              httpMethod: stepLog.httpMethod,
              requestUrl: stepLog.requestUrl,
              maskedHeaders: null,
              requestBody: stepLog.requestBody,
              httpStatus: stepLog.httpStatus,
              responseBody: stepLog.responseBody,
              errorMessage:
                dbItemStatus === 'stopped'
                  ? (dbOut.error ?? 'Execution stopped by user')
                  : dbOut.error,
              durationMs: dbOut.durationMs,
              steps: [stepLog],
              createdAt: new Date().toISOString(),
            };
            await insertItemLog(ctx, itemLog);
            allItemLogs.push(itemLog);
            if (dbItemStatus === 'success') {
              summary.totalItems += 1;
              summary.successCount += 1;
            } else if (dbItemStatus === 'failed') {
              summary.totalItems += 1;
              summary.failedCount += 1;
            } else {
              summary.status = 'stopped';
            }
            runRegistry.emit(executionId, { type: 'item:logged', item: itemLog });
            break;
          }

          case 'component_input': {
            const cfg = ComponentInputConfigSchema.parse(node.data.config);
            const sample = flowInput !== undefined ? flowInput : cfg.sampleInput;
            output = {
              ...(sample && typeof sample === 'object' && !Array.isArray(sample)
                ? (sample as Record<string, unknown>)
                : {}),
              input: sample,
              item: sample,
              ports: { in: sample },
            };
            itemCount = 1;
            break;
          }

          case 'component_output': {
            const cfg = ComponentOutputConfigSchema.parse(node.data.config);
            const expr = cfg.outputExpression?.trim() || '{{input}}';
            const val = resolveTemplatePreservingType(expr, nodeContext) ?? flowInput;
            output = { portId: cfg.portId, output: val };
            itemCount = 1;
            break;
          }

          case 'loop': {
            const loopSrcId = primaryCollection?.sourceNodeId ?? primarySourceId;
            const loopSrcOut = primaryCollection?.output ?? flowInput ?? primarySourceOutput;
            const loopRes = await executeLoopRecursive(
              node,
              nodeContext,
              topFlowOutputs,
              topCollectionOutputs,
              loopSrcId,
              loopSrcOut,
              0,
              '',
              nodeStartedAt
            );
            if (loopRes.autoStoppedReason) {
              summary.status = 'stopped';
              summary.error = loopRes.autoStoppedReason;
            } else if (loopRes.aborted) {
              summary.status = 'stopped';
            }
            if (
              (summary.mode === 'retry_failed' || summary.mode === 'resume_incomplete') &&
              loopRes.total === 0 &&
              savedParentNodeOutputs.has(node.id)
            ) {
              // All items in this loop already succeeded in parent/ancestors: replay its full output
              // (transparently hydrated from execution_item_logs + extra_json if externalized) so
              // downstream nodes like export_excel or code keep complete items without re-running.
              output = savedParentNodeOutputs.get(node.id);
              itemCount = 0;
              const priorSource = savedParentLoopSources.get(node.id);
              if (priorSource) {
                loopPersistSource = priorSource;
              } else {
                // Legacy inline parent loop (no externalized marker / may lack extra_json): keep inline.
                skipLoopExternalization = true;
              }
            } else {
              output = loopRes;
              itemCount = loopRes.completed;
            }
            break;
          }

          case 'export_excel': {
            const cfg = ExportExcelConfigSchema.parse(node.data.config);
            const resolvedPrimarySourceOutput = isExternalizedLoopOutput(primarySourceOutput)
              ? await hydrateLoopOutputIfExternalized(ctx, primarySourceOutput, {
                  fallbackExecutionId: executionId,
                  fallbackLoopNodeId: primarySourceId,
                })
              : primarySourceOutput;
            const resolvedFlowInput = isExternalizedLoopOutput(flowInput)
              ? await hydrateLoopOutputIfExternalized(ctx, flowInput, {
                  fallbackExecutionId: executionId,
                  fallbackLoopNodeId: primarySourceId,
                })
              : flowInput;
            const extractUpstreamExportItems = (): unknown[] => {
              if (Array.isArray(resolvedPrimarySourceOutput)) return resolvedPrimarySourceOutput;
              if (Array.isArray(resolvedFlowInput)) return resolvedFlowInput;
              if (resolvedPrimarySourceOutput && typeof resolvedPrimarySourceOutput === 'object') {
                const src = resolvedPrimarySourceOutput as Record<string, unknown>;
                if (Array.isArray(src.items)) return src.items;
                if (Array.isArray(src.rows)) return src.rows;
              }
              if (resolvedFlowInput && typeof resolvedFlowInput === 'object') {
                const f = resolvedFlowInput as Record<string, unknown>;
                if (Array.isArray(f.items)) return f.items;
                if (Array.isArray(f.rows)) return f.rows;
                return [resolvedFlowInput];
              }
              return [];
            };

            const upstreamItems = extractUpstreamExportItems();
            const resolvedDataSource: 'upstream_items' | 'execution_logs' =
              cfg.dataSource === 'upstream_items'
                ? 'upstream_items'
                : cfg.dataSource === 'execution_logs'
                  ? 'execution_logs'
                  : allItemLogs.length > 0
                    ? 'execution_logs'
                    : 'upstream_items';

            if (resolvedDataSource === 'upstream_items') {
              const itemsToExport =
                summary.mode === 'test_first_row' ? upstreamItems.slice(0, 1) : upstreamItems;

              if (summary.mode === 'dry_run') {
                const plan = buildExportTablesFromItems(itemsToExport, cfg);
                const ext = cfg.format === 'csv_zip' ? 'zip' : cfg.format;
                output = {
                  _dryRun: true,
                  dataSource: 'upstream_items',
                  fileName: `${cfg.fileName}.${ext}`,
                  format: cfg.format,
                  effectiveArrayMode: plan.effectiveArrayMode,
                  parentKeyField: plan.parentKeyField,
                  rowCount: plan.sheets[0]?.rows.length ?? 0,
                  sheets: plan.sheets.map((s) => ({
                    name: s.name,
                    kind: s.kind,
                    rowCount: s.rows.length,
                    columnCount: s.columns.length,
                  })),
                  warnings: plan.warnings,
                };
                itemCount = plan.sheets[0]?.rows.length ?? 0;
                break;
              }

              const exportDir = path.join(ctx.dataDir, 'exports');
              const exportNodesCount = graph.nodes.filter((n) => n.type === 'export_excel').length;
              const generated = await generateDataExport(
                itemsToExport,
                cfg,
                exportDir,
                executionId,
                exportNodesCount > 1 ? node.id : undefined
              );
              summary.exportFileName = generated.fileName;
              output = {
                dataSource: 'upstream_items',
                fileName: generated.fileName,
                downloadUrl: `/api/executions/${executionId}/export?file=${encodeURIComponent(generated.fileName)}`,
                format: generated.format,
                effectiveArrayMode: generated.effectiveArrayMode,
                parentKeyField: generated.parentKeyField,
                rowCount: generated.totalRows,
                sheets: generated.sheets,
                warnings: generated.warnings,
              };
              itemCount = generated.totalRows;
              break;
            }

            const effectiveLogs: ExecutionItemLog[] =
              allItemLogs.length > 0
                ? allItemLogs
                : upstreamItems.filter(
                    (x): x is ExecutionItemLog =>
                      Boolean(
                        x &&
                          typeof x === 'object' &&
                          typeof (x as { loopNodeId?: unknown }).loopNodeId === 'string' &&
                          typeof (x as { itemIndex?: unknown }).itemIndex === 'number'
                      )
                  );
            if (summary.mode === 'dry_run') {
              output = {
                _dryRun: true,
                dataSource: 'execution_logs',
                fileName: `${cfg.fileName}.${cfg.format === 'csv' ? 'csv' : 'xlsx'}`,
                rowCount: effectiveLogs.length,
                format: cfg.format === 'csv' ? 'csv' : 'xlsx',
              };
              itemCount = effectiveLogs.length;
              break;
            }
            const exportDir = path.join(ctx.dataDir, 'exports');
            const sortedLogs = [...effectiveLogs].sort((a, b) => a.itemIndex - b.itemIndex);
            const generated = await generateExportReport(sortedLogs, cfg, exportDir, executionId);
            summary.exportFileName = generated.fileName;
            output = {
              dataSource: 'execution_logs',
              fileName: generated.fileName,
              downloadUrl: `/api/executions/${executionId}/export?file=${encodeURIComponent(generated.fileName)}`,
              rowCount: sortedLogs.length,
              format: cfg.format === 'csv' ? 'csv' : 'xlsx',
            };
            itemCount = sortedLogs.length;
            break;
          }
        }

        nodeOutputs[node.id] = output;
        topDollarNode[node.id] = output;
        topDollarNode[node.data.label] = output;
        topDollarNode[`#${nodeNumberById[node.id]}`] = output;
        if (node.type === 'if_condition' || node.type === 'switch' || node.type === 'wait') {
          topFlowOutputs.set(node.id, flowInput);
          if (primaryCollection) {
            topCollectionOutputs.set(node.id, primaryCollection);
          }
        } else {
          topFlowOutputs.set(
            node.id,
            deriveFlowOutput(node.type, output, {
              viaHandle: node.type === 'loop' ? 'done' : undefined,
              insideLoop: false,
            })
          );
          topCollectionOutputs.set(node.id, { output, sourceNodeId: node.id });
        }
        const preview = makePreview(output);
        const nodeFinishedAt = new Date().toISOString();
        let persistedOutput = output;
        if (node.type === 'loop' && !skipLoopExternalization) {
          const compactRes = compactLoopOutputForStorage(output, {
            executionId: loopPersistSource.executionId,
            loopNodeId: loopPersistSource.loopNodeId,
            ...getLoopCompactionOptionsFromEnv(),
          });
          persistedOutput = compactRes.output;
        }

        const { outputBytes } = await updateNodeRun(ctx, nodeRunId, {
          status: 'success',
          itemCount,
          outputPreview: preview,
          output: persistedOutput,
          logs: nodeLogs,
          finishedAt: nodeFinishedAt,
        });

        runRegistry.emit(executionId, {
          type: 'node:completed',
          nodeId: node.id,
          status: 'success',
          itemCount,
          outputPreview: preview,
          ...buildNodeCompletedSseOutput(persistedOutput, outputBytes),
          dataPreview: summarizeDataPreview(output),
          durationMs: Date.now() - nodeStartedMs,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await updateNodeRun(ctx, nodeRunId, {
          status: 'failed',
          error: errMsg,
          finishedAt: new Date().toISOString(),
        });

        runRegistry.emit(executionId, {
          type: 'node:completed',
          nodeId: node.id,
          status: 'failed',
          itemCount: 0,
          outputPreview: null,
          error: errMsg,
        });

        if (signal.aborted) {
          summary.status = 'stopped';
        } else {
          abortController.abort();
          summary.status = 'failed';
          summary.error = `Node "${node.data.label}" failed: ${errMsg}`;
        }
        break;
      }
    }

    if (summary.status === 'running') {
      summary.status = signal.aborted ? 'stopped' : 'completed';
    }
  } catch (err) {
    if (!signal.aborted) {
      abortController.abort();
    }
    summary.status = 'failed';
    summary.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (summary.status === 'failed' && !abortController.signal.aborted) {
      abortController.abort();
    }
    summary.finishedAt = new Date().toISOString();
    await updateExecutionRecord(ctx, executionId, {
      status: summary.status,
      totalItems: summary.totalItems,
      successCount: summary.successCount,
      failedCount: summary.failedCount,
      skippedCount: summary.skippedCount,
      exportFileName: summary.exportFileName,
      error: summary.error,
      finishedAt: summary.finishedAt,
    });

    runRegistry.emit(executionId, { type: 'execution:finished', execution: summary });
    void sendExecutionNotification(ctx, summary);
  }
}

export async function resumePausedExecution(
  ctx: DbContext,
  executionId: string,
  options: {
    retryFailed?: boolean;
    forbidProd?: boolean;
  } = {}
): Promise<{ ok: true; executionId: string; retryFailed: boolean }> {
  const execRow = await getExecutionRow(ctx, executionId);
  if (!execRow) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && execRow.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot resume PROD executions via MCP.');
  }
  const retryFailed = options.retryFailed !== false;
  const resumed = runRegistry.resume(executionId, { retryFailed });
  if (!resumed) {
    if (execRow.status === 'paused') {
      throw new Error(
        `Execution "${executionId}" is marked paused in DB but is no longer live in memory (e.g. after server restart). Use mode="resume_incomplete" with parentExecutionId="${executionId}" to continue.`
      );
    }
    throw new Error(
      `Execution "${executionId}" is not paused (current status: "${execRow.status}").`
    );
  }
  return { ok: true, executionId, retryFailed };
}

export interface WaitForExecutionResult {
  executionId: string;
  status: ExecutionDetail['status'];
  done: boolean;
  paused: boolean;
  timedOut: boolean;
  triggeredCondition: 'completed' | 'paused' | 'fail_threshold' | 'timeout';
  liveSnapshot: ActiveExecutionSnapshot | null;
  failureSummary: ExecutionFailureSummary;
}

export async function waitForExecutionProgress(
  ctx: DbContext,
  executionId: string,
  options: {
    timeoutMs?: number;
    stopOnFailCount?: number;
    stopExecutionOnThreshold?: boolean;
    forbidProd?: boolean;
    sampleSize?: number;
    maxItemIdsPerGroup?: number;
  } = {}
): Promise<WaitForExecutionResult> {
  const execRow = await getExecutionRow(ctx, executionId);
  if (!execRow) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  if (options.forbidProd && execRow.env === 'PROD') {
    throw new Error('MCP security guardrail: Cannot wait on PROD executions via MCP.');
  }

  const timeoutMs = Math.max(100, Math.min(120_000, Math.floor(options.timeoutMs ?? 30_000)));
  const stopOnFailCount =
    typeof options.stopOnFailCount === 'number' && options.stopOnFailCount > 0
      ? Math.floor(options.stopOnFailCount)
      : null;

  const handle = runRegistry.get(executionId);

  let triggeredCondition: WaitForExecutionResult['triggeredCondition'] = 'completed';

  if (!handle || handle.finished) {
    triggeredCondition = execRow.status === 'paused' ? 'paused' : 'completed';
  } else if (handle.paused) {
    triggeredCondition = 'paused';
  } else if (stopOnFailCount !== null && handle.snapshot.failedCount >= stopOnFailCount) {
    triggeredCondition = 'fail_threshold';
    if (options.stopExecutionOnThreshold) {
      runRegistry.stop(executionId);
    }
  } else {
    triggeredCondition = await new Promise<WaitForExecutionResult['triggeredCondition']>(
      (resolve) => {
        let settled = false;
        const finish = (cond: WaitForExecutionResult['triggeredCondition']) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          handle.emitter.off('event', onEvent);
          resolve(cond);
        };

        const onEvent = (ev: ExecutionStreamEvent) => {
          if (ev.type === 'execution:finished') {
            finish('completed');
            return;
          }
          if (ev.type === 'execution:paused') {
            finish('paused');
            return;
          }
          if (
            stopOnFailCount !== null &&
            ((ev.type === 'item:logged' && ev.item.status === 'failed') ||
              ev.type === 'loop:progress') &&
            handle.snapshot.failedCount >= stopOnFailCount
          ) {
            if (options.stopExecutionOnThreshold) {
              runRegistry.stop(executionId);
            }
            finish('fail_threshold');
          }
        };

        const timer = setTimeout(() => finish('timeout'), timeoutMs);
        timer.unref?.();
        handle.emitter.on('event', onEvent);

        // Re-check immediately after attaching listener to close any race window
        if (handle.finished) {
          finish('completed');
        } else if (handle.paused) {
          finish('paused');
        } else if (stopOnFailCount !== null && handle.snapshot.failedCount >= stopOnFailCount) {
          if (options.stopExecutionOnThreshold) {
            runRegistry.stop(executionId);
          }
          finish('fail_threshold');
        }
      }
    );
  }

  const detail = await getExecutionDetail(ctx, executionId);
  if (!detail) {
    throw new Error(`Execution "${executionId}" not found`);
  }
  const failureSummary = buildExecutionFailureSummary(detail, {
    sampleSize: options.sampleSize,
    maxItemIdsPerGroup: options.maxItemIdsPerGroup,
  });
  const done =
    detail.status === 'completed' || detail.status === 'failed' || detail.status === 'stopped';

  return {
    executionId,
    status: detail.status,
    done,
    paused: detail.status === 'paused',
    timedOut: triggeredCondition === 'timeout',
    triggeredCondition,
    liveSnapshot: runRegistry.getSnapshot(executionId) ?? null,
    failureSummary,
  };
}
