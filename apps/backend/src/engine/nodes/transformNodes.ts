import {
  applyFieldMappings,
  applyMultiTableFieldMappings,
  CodeNodeConfigSchema,
  ComponentInputConfigSchema,
  ComponentOutputConfigSchema,
  computeSqlQueryDiagnostics,
  evaluateIfCondition,
  evaluateSwitchNode,
  ExcelInputConfigSchema,
  FieldMapperConfigSchema,
  IfConditionConfigSchema,
  isLegacyPerItemCodeConfig,
  ManualFormConfigSchema,
  MergeConfigSchema,
  resolveCodeInputs,
  resolveTemplatePreservingType,
  sanitizeSqlAlias,
  SetFieldsConfigSchema,
  SqlQueryConfigSchema,
  SwitchConfigSchema,
  WaitConfigSchema,
  type MapperTableInput,
  type NodeType,
  type SqlTableInput,
} from '@api-ops/shared';
import { runUserCode } from '../../services/codeRunner.js';
import { runSandboxedSqlQuery } from '../../services/sqlQueryRunner.js';
import { applySetFields, extractArrayFromOutput, sleep } from '../engineUtils.js';
import type {
  EngineRunContext,
  TopLevelNodeInput,
  TopLevelNodeResult,
} from '../runtimeContext.js';

/**
 * Top-level transform and control node handlers (Issue #10 PR 5): nodes with no external
 * side effect that run once outside a loop. The case bodies are the former inline
 * `executeGraphAsync()` cases, unchanged. Loop-body and Composite handling of these
 * types stays in their own runners because context, output and events differ there.
 * This module must never import from `executor.ts`.
 */

export const TOP_LEVEL_TRANSFORM_NODE_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  'excel_input',
  'manual_form',
  'field_mapper',
  'sql_query',
  'code',
  'if_condition',
  'switch',
  'set_fields',
  'wait',
  'merge',
  'component_input',
  'component_output',
]);

export async function runTopLevelTransformNode(
  rc: EngineRunContext,
  input: TopLevelNodeInput
): Promise<TopLevelNodeResult> {
  const {
    summary,
    signal,
    webhookPayload,
    nodeOutputs,
    nodeOriginalRows,
    nodeById,
    topLevelEdges,
    disabledTopEdgeIds,
  } = rc;
  const {
    node,
    incomingEdges,
    primarySourceId,
    primarySourceOutput,
    primaryCollection,
    flowInput,
    nodeContext,
  } = input;
  let output: unknown = null;
  let itemCount = 0;
  let nodeLogs: string[] | null = null;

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

    default:
      throw new Error(`runTopLevelTransformNode cannot run node type "${node.type}"`);
  }

  return { output, itemCount, nodeLogs };
}
