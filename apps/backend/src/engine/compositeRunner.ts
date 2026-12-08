import { eq } from 'drizzle-orm';
import {
  applyFieldMappings,
  CodeNodeConfigSchema,
  ComponentOutputConfigSchema,
  CustomNodeInstanceConfigSchema,
  deriveFlowOutput,
  evaluateIfCondition,
  evaluateSwitchNode,
  FieldMapperConfigSchema,
  IfConditionConfigSchema,
  ManualFormConfigSchema,
  MergeConfigSchema,
  resolveCodeInputs,
  resolveTemplatePreservingType,
  SetFieldsConfigSchema,
  SqlQueryConfigSchema,
  SwitchConfigSchema,
  WaitConfigSchema,
  type CustomNodeDefinition,
  type EnvType,
  type ExecutionStepLog,
  type WorkflowGraph,
  type WorkflowNode,
} from '@api-ops/shared';
import type { DbContext } from '../db/index.js';
import { customNodes as customNodesTable } from '../db/schema.js';
import { runUserCode } from '../services/codeRunner.js';
import { runSandboxedSqlQuery } from '../services/sqlQueryRunner.js';
import { getCustomNodeById, resolveCustomNodeParams } from '../services/customNodeService.js';
import { partitionIncomingEdges, planCompositeSubGraph } from './graphPlanner.js';
import { applySetFields, sleep } from './engineUtils.js';
import { executeHttpRequestNode } from './nodes/httpNode.js';
import { dbOutToStepLog, executeDbOperationNode } from './nodes/dbNode.js';

/**
 * Composite Component runner (Issue #10 PR 4): executes a `custom_node` with
 * `kind === 'composite'` by running its `subGraph` once per input item, with named
 * input/output ports, recursive nesting (max depth `MAX_COMPONENT_DEPTH`) and cycle
 * detection, plus `testCompositeCustomNode()` for the Custom Node test panel.
 * This module must never import from `executor.ts`.
 */

export const MAX_COMPONENT_DEPTH = 6;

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

export async function executeCompositeComponentNode(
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
