import path from 'node:path';
import {
  buildExportTablesFromItems,
  ExportExcelConfigSchema,
  isExternalizedLoopOutput,
  type ExecutionItemLog,
} from '@api-ops/shared';
import { generateDataExport, generateExportReport } from '../../services/excelService.js';
import { hydrateLoopOutputIfExternalized } from '../executionStore.js';
import type {
  EngineRunContext,
  TopLevelNodeInput,
  TopLevelNodeResult,
} from '../runtimeContext.js';

/**
 * `export_excel` node handler (Issue #10 PR 5). Writes upstream items (`upstream_items`)
 * or this run's loop item logs (`execution_logs`) to an .xlsx/.csv file, hydrating
 * externalized loop outputs first. Issue #8 plans to stream `execution_logs` from
 * SQLite here instead of holding `allItemLogs` in memory.
 * This module must never import from `executor.ts`.
 */
export async function runExportExcelNode(
  rc: EngineRunContext,
  input: Pick<TopLevelNodeInput, 'node' | 'primarySourceId' | 'primarySourceOutput' | 'flowInput'>
): Promise<Omit<TopLevelNodeResult, 'nodeLogs'>> {
  const { ctx, graph, summary, executionId, allItemLogs } = rc;
  const { node, primarySourceId, primarySourceOutput, flowInput } = input;
  let output: unknown = null;
  let itemCount = 0;

  switch (node.type) {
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

    default:
      throw new Error(`runExportExcelNode cannot run node type "${node.type}"`);
  }

  return { output, itemCount };
}
