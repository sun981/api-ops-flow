import path from 'node:path';
import {
  buildExportTablesFromItems,
  ExportExcelConfigSchema,
  isExternalizedLoopOutput,
  type ExecutionItemLog,
  type ExternalizedLoopOutput,
} from '@api-ops/shared';
import {
  generateDataExport,
  generateExportReport,
  generateFlatDataExportFromPages,
  type GeneratedDataExport,
} from '../../services/excelService.js';
import {
  hydrateLoopOutputIfExternalized,
  iterateExecutionItemLogPages,
  iterateLoopItemPages,
} from '../executionStore.js';
import type {
  EngineRunContext,
  TopLevelNodeInput,
  TopLevelNodeResult,
} from '../runtimeContext.js';

/**
 * `export_excel` node handler (Issue #10 PR 5). Writes upstream items (`upstream_items`)
 * or this run's loop item logs (`execution_logs`) to an .xlsx/.csv file, hydrating
 * externalized loop outputs first. `execution_logs` mode reads the run's item logs from
 * SQLite a page at a time instead of holding them in memory (Issue #8 Stage 2).
 * This module must never import from `executor.ts`.
 */
export async function runExportExcelNode(
  rc: EngineRunContext,
  input: Pick<TopLevelNodeInput, 'node' | 'primarySourceId' | 'primarySourceOutput' | 'flowInput'>
): Promise<Omit<TopLevelNodeResult, 'nodeLogs'>> {
  const { ctx, graph, summary, executionId, itemLogStats } = rc;
  const { node, primarySourceId, primarySourceOutput, flowInput } = input;
  let output: unknown = null;
  let itemCount = 0;

  switch (node.type) {
    case 'export_excel': {
      const cfg = ExportExcelConfigSchema.parse(node.data.config);
      const resolvedDataSource: 'upstream_items' | 'execution_logs' =
        cfg.dataSource === 'upstream_items'
          ? 'upstream_items'
          : cfg.dataSource === 'execution_logs'
            ? 'execution_logs'
            : itemLogStats.count > 0
              ? 'execution_logs'
              : 'upstream_items';

      // Upstream items are only needed for `upstream_items`, or for the `execution_logs`
      // fallback when this run wrote no item logs. Hydrating an externalized loop output reads
      // every loop item from SQLite, so skip it otherwise (Issue #8 Stage 2).
      const loadUpstreamItems = async (): Promise<unknown[]> => {
        const hydrate = (val: unknown) =>
          isExternalizedLoopOutput(val)
            ? hydrateLoopOutputIfExternalized(ctx, val, {
                fallbackExecutionId: executionId,
                fallbackLoopNodeId: primarySourceId,
              })
            : Promise.resolve(val);
        // Same precedence as before; the flow input is only hydrated when it is reached, and a
        // loop's flow input is usually the very object of its output, so it is hydrated once.
        const resolvedPrimarySourceOutput = await hydrate(primarySourceOutput);
        if (Array.isArray(resolvedPrimarySourceOutput)) return resolvedPrimarySourceOutput;
        if (Array.isArray(flowInput)) return flowInput;
        if (resolvedPrimarySourceOutput && typeof resolvedPrimarySourceOutput === 'object') {
          const src = resolvedPrimarySourceOutput as Record<string, unknown>;
          if (Array.isArray(src.items)) return src.items;
          if (Array.isArray(src.rows)) return src.rows;
        }
        const resolvedFlowInput =
          flowInput === primarySourceOutput ? resolvedPrimarySourceOutput : await hydrate(flowInput);
        if (resolvedFlowInput && typeof resolvedFlowInput === 'object') {
          const f = resolvedFlowInput as Record<string, unknown>;
          if (Array.isArray(f.items)) return f.items;
          if (Array.isArray(f.rows)) return f.rows;
          return [resolvedFlowInput];
        }
        return [];
      };

      if (resolvedDataSource === 'upstream_items') {
        const exportDir = path.join(ctx.dataDir, 'exports');
        const exportNodesCount = graph.nodes.filter((n) => n.type === 'export_excel').length;
        const uniqueTag = exportNodesCount > 1 ? node.id : undefined;

        // Issue #8 step 5: an externalized loop output feeding a flat export is streamed from
        // SQLite page by page instead of being hydrated whole.
        const streamSource =
          summary.mode === 'dry_run' || summary.mode === 'test_first_row'
            ? null
            : findExternalizedUpstream(primarySourceOutput, flowInput);
        const streamLoopNodeId = streamSource?._loopNodeId || primarySourceId;
        let generated =
          streamSource && streamLoopNodeId
            ? await generateFlatDataExportFromPages(
                () =>
                  iterateLoopItemPages(
                    ctx,
                    streamSource._executionId || executionId,
                    streamLoopNodeId
                  ),
                cfg,
                exportDir,
                executionId,
                uniqueTag
              )
            : null;
        if (generated) {
          summary.exportFileName = generated.fileName;
          output = upstreamExportOutput(executionId, generated);
          itemCount = generated.totalRows;
          break;
        }

        const upstreamItems = await loadUpstreamItems();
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

        generated = await generateDataExport(itemsToExport, cfg, exportDir, executionId, uniqueTag);
        summary.exportFileName = generated.fileName;
        output = upstreamExportOutput(executionId, generated);
        itemCount = generated.totalRows;
        break;
      }

      // This run's item logs stay in SQLite and are read a page at a time, in `itemIndex` then
      // insertion order. A run with none (e.g. a retry whose loop replayed the parent's output)
      // falls back to upstream items that look like item logs.
      const fallbackLogs: ExecutionItemLog[] | null =
        itemLogStats.count > 0
          ? null
          : (await loadUpstreamItems())
              .filter(
                (x): x is ExecutionItemLog =>
                  Boolean(
                    x &&
                      typeof x === 'object' &&
                      typeof (x as { loopNodeId?: unknown }).loopNodeId === 'string' &&
                      typeof (x as { itemIndex?: unknown }).itemIndex === 'number'
                  )
              )
              .sort((a, b) => a.itemIndex - b.itemIndex);
      const logRowCount = fallbackLogs ? fallbackLogs.length : itemLogStats.count;
      if (summary.mode === 'dry_run') {
        output = {
          _dryRun: true,
          dataSource: 'execution_logs',
          fileName: `${cfg.fileName}.${cfg.format === 'csv' ? 'csv' : 'xlsx'}`,
          rowCount: logRowCount,
          format: cfg.format === 'csv' ? 'csv' : 'xlsx',
        };
        itemCount = logRowCount;
        break;
      }
      const exportDir = path.join(ctx.dataDir, 'exports');
      const generated = await generateExportReport(
        fallbackLogs ?? (() => iterateExecutionItemLogPages(ctx, executionId)),
        cfg,
        exportDir,
        executionId
      );
      summary.exportFileName = generated.fileName;
      output = {
        dataSource: 'execution_logs',
        fileName: generated.fileName,
        downloadUrl: `/api/executions/${executionId}/export?file=${encodeURIComponent(generated.fileName)}`,
        rowCount: generated.rowCount,
        format: cfg.format === 'csv' ? 'csv' : 'xlsx',
      };
      itemCount = generated.rowCount;
      break;
    }

    default:
      throw new Error(`runExportExcelNode cannot run node type "${node.type}"`);
  }

  return { output, itemCount };
}

/**
 * The externalized loop output that the `upstream_items` export would read its items from,
 * following the same precedence as the in-memory path (primary source first, then flow input).
 */
function findExternalizedUpstream(
  primarySourceOutput: unknown,
  flowInput: unknown
): ExternalizedLoopOutput | null {
  if (isExternalizedLoopOutput(primarySourceOutput)) return primarySourceOutput;
  if (Array.isArray(primarySourceOutput) || Array.isArray(flowInput)) return null;
  if (primarySourceOutput && typeof primarySourceOutput === 'object') {
    const src = primarySourceOutput as Record<string, unknown>;
    if (Array.isArray(src.items) || Array.isArray(src.rows)) return null;
  }
  return isExternalizedLoopOutput(flowInput) ? flowInput : null;
}

function upstreamExportOutput(executionId: string, generated: GeneratedDataExport) {
  return {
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
}
