import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { getByPath, type ExecutionItemLog, type ExportExcelConfig } from '@api-ops/shared';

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

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string,
  requestedSheet?: string
): Promise<ParsedSheetResult> {
  const ext = path.extname(fileName).toLowerCase();

  if (ext === '.csv' || ext === '.tsv') {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    const rawLines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (rawLines.length === 0) {
      return { fileName, sheets: ['CSV'], sheetName: 'CSV', columns: [], rows: [] };
    }
    const delimiter = ext === '.tsv' ? '\t' : ',';
    const splitLine = (line: string) =>
      delimiter === '\t' ? line.split('\t') : parseCsvLine(line);

    const headers = splitLine(rawLines[0]).map((h, i) => h.trim() || `Column_${i + 1}`);
    const rows: Record<string, unknown>[] = [];
    for (let i = 1; i < rawLines.length; i++) {
      const cells = splitLine(rawLines[i]);
      const row: Record<string, unknown> = {};
      let hasValue = false;
      headers.forEach((col, idx) => {
        const v = (cells[idx] ?? '').trim();
        if (v !== '') hasValue = true;
        row[col] = v;
      });
      if (hasValue) rows.push(row);
    }
    return { fileName, sheets: ['CSV'], sheetName: 'CSV', columns: headers, rows };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

  const sheets = workbook.worksheets.map((ws) => ws.name);
  if (sheets.length === 0) {
    return { fileName, sheets: [], sheetName: '', columns: [], rows: [] };
  }

  const worksheet =
    (requestedSheet ? workbook.getWorksheet(requestedSheet) : undefined) ?? workbook.worksheets[0];

  const columns: string[] = [];
  const headerRow = worksheet.getRow(1);
  const colCount = Math.max(headerRow.cellCount, worksheet.columnCount);
  for (let c = 1; c <= colCount; c++) {
    const rawHeader = normalizeCellValue(headerRow.getCell(c).value);
    const label = String(rawHeader ?? '').trim();
    if (label) {
      columns.push(label);
    } else if (c <= headerRow.actualCellCount) {
      columns.push(`Column_${c}`);
    }
  }

  const rows: Record<string, unknown>[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    columns.forEach((colName, idx) => {
      const val = normalizeCellValue(row.getCell(idx + 1).value);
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
      if (s.includes(',') || s.includes('"') || s.includes('\n')) {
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
