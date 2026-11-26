import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  deduplicateColumnNames,
  getByPath,
  parseDelimitedText,
  type ExecutionItemLog,
  type ExportExcelConfig,
} from '@api-ops/shared';

export interface ParsedSheetResult {
  fileName: string;
  sheets: string[];
  sheetName: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

function normalizeCellValue(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') return val.text;
    if ('result' in val) return normalizeCellValue(val.result as ExcelJS.CellValue);
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text).join('');
    }
    if ('hyperlink' in val && 'text' in val) {
      return String(val.text);
    }
  }
  return val;
}

/**
 * Decode CSV/TSV file buffers with BOM + UTF-8 + Thai Excel (Windows-874 / TIS-620) fallback.
 */
export function decodeSpreadsheetTextBuffer(buffer: Buffer): string {
  if (buffer.length === 0) return '';

  // UTF-8 BOM
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3));
  }
  // UTF-16LE BOM
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  // UTF-16BE BOM
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }

  // Prefer strict UTF-8 first
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Fallback for legacy Excel ANSI exports (e.g. Thai Windows-874 / TIS-620)
    for (const encoding of ['windows-874', 'windows-1252'] as const) {
      try {
        return new TextDecoder(encoding).decode(buffer);
      } catch {
        // try next encoding
      }
    }
    return buffer.toString('utf8');
  }
}

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string,
  requestedSheet?: string
): Promise<ParsedSheetResult> {
  const ext = path.extname(fileName).toLowerCase();

  if (ext === '.csv' || ext === '.tsv') {
    const text = decodeSpreadsheetTextBuffer(buffer);
    const parsed = parseDelimitedText(text, {
      delimiter: ext === '.tsv' ? '\t' : undefined,
    });
    const sheetLabel = ext === '.tsv' ? 'TSV' : 'CSV';
    return {
      fileName,
      sheets: [sheetLabel],
      sheetName: sheetLabel,
      columns: parsed.columns,
      rows: parsed.rows,
    };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

  const sheets = workbook.worksheets.map((ws) => ws.name);
  if (sheets.length === 0) {
    return { fileName, sheets: [], sheetName: '', columns: [], rows: [] };
  }

  const worksheet =
    (requestedSheet ? workbook.getWorksheet(requestedSheet) : undefined) ?? workbook.worksheets[0];

  const headerRow = worksheet.getRow(1);
  const colCount = Math.max(headerRow.cellCount, worksheet.columnCount);
  const rawHeaderEntries: Array<{ colIndex: number; rawName: string }> = [];
  for (let c = 1; c <= colCount; c++) {
    const rawHeader = normalizeCellValue(headerRow.getCell(c).value);
    const label = String(rawHeader ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (label) {
      rawHeaderEntries.push({ colIndex: c, rawName: label });
    } else if (c <= worksheet.columnCount) {
      // Check if any data row actually has a value in this unnamed column
      let hasDataInCol = false;
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1 || hasDataInCol) return;
        const val = normalizeCellValue(row.getCell(c).value);
        if (val !== '' && val !== null && val !== undefined) {
          hasDataInCol = true;
        }
      });
      if (hasDataInCol) {
        rawHeaderEntries.push({ colIndex: c, rawName: `Column_${c}` });
      }
    }
  }

  const columns = deduplicateColumnNames(rawHeaderEntries.map((e) => e.rawName));

  const rows: Record<string, unknown>[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    columns.forEach((colName, idx) => {
      const val = normalizeCellValue(row.getCell(rawHeaderEntries[idx].colIndex).value);
      if (val !== '' && val !== null && val !== undefined) hasValue = true;
      obj[colName] = val;
    });
    if (hasValue) rows.push(obj);
  });

  return {
    fileName,
    sheets,
    sheetName: worksheet.name,
    columns,
    rows,
  };
}

export async function generateExportReport(
  items: ExecutionItemLog[],
  config: Partial<ExportExcelConfig>,
  outputDir: string,
  executionId: string
): Promise<{ fileName: string; filePath: string }> {
  fs.mkdirSync(outputDir, { recursive: true });

  const format = config.format ?? 'xlsx';
  const safeBase = (config.fileName || 'execution-report')
    .replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_')
    .slice(0, 60);
  const fileName = `${safeBase}_${executionId.slice(0, 8)}.${format}`;
  const filePath = path.join(outputDir, fileName);

  const includeOriginal = config.includeOriginalFields ?? true;
  const includeMeta = config.includeMetaColumns ?? true;
  const extractFields = config.extractResponseFields ?? [];

  const originalColsSet = new Set<string>();
  if (includeOriginal) {
    for (const item of items) {
      if (item.originalRow && typeof item.originalRow === 'object') {
        Object.keys(item.originalRow).forEach((k) => originalColsSet.add(k));
      }
    }
  }
  const originalCols = Array.from(originalColsSet);

  const metaCols = includeMeta
    ? ['_row_index', '_status', '_http_status', '_duration_ms', '_error_message']
    : [];
  const extractedCols = extractFields.map((f) => f.columnName || f.path);

  const allColumns = [...originalCols, ...metaCols, ...extractedCols];

  const rowsToWrite = items.map((item) => {
    const out: Record<string, unknown> = {};
    if (includeOriginal) {
      for (const col of originalCols) {
        out[col] = item.originalRow?.[col] ?? '';
      }
    }
    if (includeMeta) {
      out['_row_index'] = item.itemIndex + 1;
      out['_status'] = item.status;
      out['_http_status'] = item.httpStatus ?? '';
      out['_duration_ms'] = item.durationMs;
      out['_error_message'] = item.errorMessage ?? '';
    }
    for (const field of extractFields) {
      const col = field.columnName || field.path;
      const val = getByPath(
        {
          body: item.responseBody,
          response: item.responseBody,
          status: item.httpStatus,
          payload: item.mappedPayload,
        },
        field.path
      );
      out[col] = typeof val === 'object' && val !== null ? JSON.stringify(val) : (val ?? '');
    }
    return out;
  });

  if (format === 'csv') {
    const escapeCsv = (val: unknown) => {
      const s = val === null || val === undefined ? '' : String(val);
      if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };
    const lines = [
      allColumns.map(escapeCsv).join(','),
      ...rowsToWrite.map((r) => allColumns.map((c) => escapeCsv(r[c])).join(',')),
    ];
    fs.writeFileSync(filePath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    return { fileName, filePath };
  }

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Execution Report');
  sheet.columns = allColumns.map((col) => ({
    header: col,
    key: col,
    width: Math.min(40, Math.max(14, col.length + 4)),
  }));

  // Style header row
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };

  for (const r of rowsToWrite) {
    const added = sheet.addRow(r);
    if (includeMeta) {
      const statusVal = r['_status'];
      const statusCell = added.getCell('_status');
      if (statusVal === 'success') {
        statusCell.font = { bold: true, color: { argb: 'FF15803D' } };
      } else if (statusVal === 'failed') {
        statusCell.font = { bold: true, color: { argb: 'FFB91C1C' } };
      }
    }
  }

  await workbook.xlsx.writeFile(filePath);
  return { fileName, filePath };
}
