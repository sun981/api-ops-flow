import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import {
  buildExportTablesFromItems,
  buildFlatExportRow,
  createFlatExportScanner,
  deduplicateColumnNames,
  isFlatExportArrayMode,
  resolveExportArrayMode,
  getByPath,
  parseDelimitedText,
  type ExecutionItemLog,
  type ExportArrayMode,
  type ExportCellValue,
  type ExportExcelConfig,
  type ExportFormat,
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
      if (colName === '__proto__') {
        Object.defineProperty(obj, colName, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        obj[colName] = val;
      }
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

const FORMULA_INJECTION_RE = /^[=+\-@\t\r]/;

/**
 * Prevents CSV / Excel formula injection by prefixing string values that begin with
 * `=`, `+`, `-`, `@`, `\t`, or `\r` with a leading single quote `'`.
 */
export function neutralizeSpreadsheetFormula(val: string): string {
  if (!val) return val;
  return FORMULA_INJECTION_RE.test(val) ? `'${val}` : val;
}

function sanitizeExportCell(val: unknown): string | number | boolean {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return neutralizeSpreadsheetFormula(str);
}

/**
 * Item logs in export order, in pages. Called once per pass (the export reads its rows twice),
 * so every call must start over from the first page.
 */
export type ItemLogPageSource = () => AsyncIterable<ExecutionItemLog[]>;

/**
 * Writes the execution report (one row per item log) as CSV or XLSX.
 *
 * Issue #8 Stage 2: rows can come from a page source instead of an array, so a bulk run's item
 * logs are read from SQLite a page at a time. Two passes: the first collects the union of
 * `originalRow` keys for the header, the second writes rows through a streaming writer (CSV via a
 * file handle, XLSX via ExcelJS `WorkbookWriter`), so no full row list is ever built in memory.
 * The output is the same as the earlier in-memory version: CSV has a BOM, CRLF line breaks and no
 * trailing newline; XLSX keeps the styled header and coloured `_status` cells.
 */
export async function generateExportReport(
  items: ExecutionItemLog[] | ItemLogPageSource,
  config: Partial<ExportExcelConfig>,
  outputDir: string,
  executionId: string
): Promise<{ fileName: string; filePath: string; rowCount: number }> {
  fs.mkdirSync(outputDir, { recursive: true });

  const pages: ItemLogPageSource = Array.isArray(items)
    ? async function* () {
        yield items;
      }
    : items;

  const format = config.format === 'csv' ? 'csv' : 'xlsx';
  const safeBase = (config.fileName || 'execution-report')
    .replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_')
    .slice(0, 60);
  const fileName = `${safeBase}_${executionId.slice(0, 8)}.${format}`;
  const filePath = path.join(outputDir, fileName);

  const includeOriginal = config.includeOriginalFields ?? true;
  const includeMeta = config.includeMetaColumns ?? true;
  const extractFields = config.extractResponseFields ?? [];

  // Pass 1: header columns.
  const originalColsSet = new Set<string>();
  if (includeOriginal) {
    for await (const page of pages()) {
      for (const item of page) {
        if (item.originalRow && typeof item.originalRow === 'object') {
          Object.keys(item.originalRow).forEach((k) => originalColsSet.add(k));
        }
      }
    }
  }
  const originalCols = Array.from(originalColsSet);

  const metaCols = includeMeta
    ? ['_row_index', '_status', '_http_status', '_duration_ms', '_error_message']
    : [];
  const extractedCols = extractFields.map((f) => f.columnName || f.path);

  const allColumns = [...originalCols, ...metaCols, ...extractedCols];

  const toRow = (item: ExecutionItemLog): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (includeOriginal) {
      for (const col of originalCols) {
        out[col] = sanitizeExportCell(item.originalRow?.[col]);
      }
    }
    if (includeMeta) {
      out['_row_index'] = item.itemIndex + 1;
      out['_status'] = item.status;
      out['_http_status'] = item.httpStatus ?? '';
      out['_duration_ms'] = item.durationMs;
      out['_error_message'] = sanitizeExportCell(item.errorMessage ?? '');
    }
    for (const field of extractFields) {
      const col = field.columnName || field.path;
      const val = getByPath(
        {
          body: item.responseBody,
          response: item.responseBody,
          status: item.httpStatus,
          payload: item.mappedPayload,
          extra: item.extra,
        },
        field.path
      );
      out[col] = sanitizeExportCell(val);
    }
    return out;
  };

  let rowCount = 0;

  // Pass 2: rows.
  if (format === 'csv') {
    const escapeCsv = (val: unknown) => {
      const raw =
        val === null || val === undefined
          ? ''
          : typeof val === 'string'
            ? val
            : String(val);
      if (raw.includes(',') || raw.includes('"') || raw.includes('\n') || raw.includes('\r')) {
        return `"${raw.replace(/"/g, '""')}"`;
      }
      return raw;
    };
    const fh = await fs.promises.open(filePath, 'w');
    try {
      await fh.write(
        '\uFEFF' + allColumns.map((col) => escapeCsv(neutralizeSpreadsheetFormula(col))).join(','),
        null,
        'utf8'
      );
      for await (const page of pages()) {
        let chunk = '';
        for (const item of page) {
          const r = toRow(item);
          chunk += '\r\n' + allColumns.map((c) => escapeCsv(r[c])).join(',');
          rowCount += 1;
        }
        if (chunk) await fh.write(chunk, null, 'utf8');
      }
    } finally {
      await fh.close();
    }
    return { fileName, filePath, rowCount };
  }

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: filePath,
    useStyles: true,
    useSharedStrings: false,
  });
  const sheet = workbook.addWorksheet('Execution Report');
  sheet.columns = allColumns.map((col) => ({
    header: neutralizeSpreadsheetFormula(col),
    key: col,
    width: Math.min(40, Math.max(14, col.length + 4)),
  }));

  // Style header row
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  header.commit();

  for await (const page of pages()) {
    for (const item of page) {
      const r = toRow(item);
      const added = sheet.addRow(r);
      if (includeMeta) {
        const statusVal = r['_status'];
        const statusCell = added.getCell('_status');
        if (statusVal === 'success') {
          statusCell.font = { bold: true, color: { argb: 'FF15803D' } };
        } else if (statusVal === 'failed') {
          statusCell.font = { bold: true, color: { argb: 'FFB91C1C' } };
        } else if (statusVal === 'stopped') {
          statusCell.font = { bold: true, color: { argb: 'FFD97706' } };
        }
      }
      added.commit();
      rowCount += 1;
    }
  }

  sheet.commit();
  await workbook.commit();
  return { fileName, filePath, rowCount };
}

const EXCEL_MAX_CELL_CHARS = 32767;
const LEADING_ZERO_OR_LONG_DIGITS = /^(?:0\d+|\d{12,})$/;

function escapeCsvCell(val: unknown): string {
  const safeVal = typeof val === 'string' ? neutralizeSpreadsheetFormula(val) : val;
  const s = safeVal === null || safeVal === undefined ? '' : String(safeVal);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatSheetToCsvString(
  columns: string[],
  rows: Record<string, ExportCellValue>[]
): string {
  const lines = [
    columns.map(escapeCsvCell).join(','),
    ...rows.map((r) => columns.map((c) => escapeCsvCell(r[c] ?? '')).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Minimal standards-compliant PKZIP builder using Node's built-in zlib (deflateRawSync + crc32).
 * Sets UTF-8 general-purpose bit 11 (0x0800) so Thai/Unicode file names extract cleanly everywhere.
 */
export function createZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 6 });
    const crc = zlib.crc32(uncompressed) >>> 0;

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4); // version needed (2.0)
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(8, 8); // compression method: deflate
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(uncompressed.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localChunks.push(lfh, nameBuf, compressed);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); // signature
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cdh.writeUInt16LE(8, 10); // deflate
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(uncompressed.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk number
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42); // relative offset of local header

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8); // entries on disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDir.length, 12); // central dir size
  eocd.writeUInt32LE(offset, 16); // central dir offset
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

export interface DataExportSheetSummary {
  name: string;
  kind: 'master' | 'child';
  rowCount: number;
  columnCount: number;
  csvFileName?: string;
}

export interface GeneratedDataExport {
  fileName: string;
  filePath: string;
  format: ExportFormat;
  effectiveArrayMode: ExportArrayMode;
  parentKeyField: string;
  totalRows: number;
  sheets: DataExportSheetSummary[];
  warnings: string[];
}

function sanitizeSafeFileBase(raw: string, fallback = 'export-data'): string {
  const cleaned = (raw || fallback).replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || fallback).slice(0, 60);
}

/**
 * Direct Data Export from mapped/transformed JSON items (no HTTP/DB API calls required).
 * Supports:
 * - xlsx (Multi-Sheet 1:N workbook, flat single-sheet delimiter/JSON, or single-field explode)
 * - csv (Single UTF-8 BOM flat CSV)
 * - csv_zip (Master CSV + 1 clean Child CSV per 1:N object[] array packed into a .zip bundle)
 */
export async function generateDataExport(
  items: unknown[],
  config: Partial<ExportExcelConfig>,
  outputDir: string,
  executionId: string,
  uniqueTag?: string
): Promise<GeneratedDataExport> {
  fs.mkdirSync(outputDir, { recursive: true });

  const format: ExportFormat = config.format ?? 'xlsx';
  const preserveLeadingZeros = config.preserveLeadingZeros ?? true;
  const safeBase = sanitizeSafeFileBase(config.fileName || 'mapped-export', 'mapped-export');
  const tag = uniqueTag ? `_${sanitizeSafeFileBase(uniqueTag, 'node').slice(0, 16)}` : '';
  const ext = format === 'csv_zip' ? 'zip' : format;
  const fileName = `${safeBase}${tag}_${executionId.slice(0, 8)}.${ext}`;
  const filePath = path.join(outputDir, fileName);

  const plan = buildExportTablesFromItems(items, config);
  const warnings = [...plan.warnings];

  if (format === 'csv') {
    const primary = plan.sheets[0] ?? { name: 'Main', kind: 'master' as const, columns: [], rows: [] };
    const csvContent = formatSheetToCsvString(primary.columns, primary.rows);
    fs.writeFileSync(filePath, csvContent, 'utf8');
    return {
      fileName,
      filePath,
      format,
      effectiveArrayMode: plan.effectiveArrayMode,
      parentKeyField: plan.parentKeyField,
      totalRows: primary.rows.length,
      sheets: [
        {
          name: primary.name,
          kind: primary.kind,
          rowCount: primary.rows.length,
          columnCount: primary.columns.length,
          csvFileName: fileName,
        },
      ],
      warnings,
    };
  }

  if (format === 'csv_zip') {
    const zipEntries: Array<{ name: string; data: Buffer }> = [];
    const sheetSummaries: DataExportSheetSummary[] = [];

    plan.sheets.forEach((sheet, idx) => {
      const prefix = String(idx + 1).padStart(2, '0');
      const csvName = `${prefix}_${sanitizeSafeFileBase(sheet.name, 'sheet')}.csv`;
      const csvContent = formatSheetToCsvString(sheet.columns, sheet.rows);
      zipEntries.push({ name: csvName, data: Buffer.from(csvContent, 'utf8') });
      sheetSummaries.push({
        name: sheet.name,
        kind: sheet.kind,
        rowCount: sheet.rows.length,
        columnCount: sheet.columns.length,
        csvFileName: csvName,
      });
    });

    const zipBuf = createZipBuffer(zipEntries);
    fs.writeFileSync(filePath, zipBuf);
    const totalRows = plan.sheets.reduce((sum, s) => sum + s.rows.length, 0);
    return {
      fileName,
      filePath,
      format,
      effectiveArrayMode: plan.effectiveArrayMode,
      parentKeyField: plan.parentKeyField,
      totalRows,
      sheets: sheetSummaries,
      warnings,
    };
  }

  // Excel (.xlsx) workbook — supports multi-sheet or single-sheet flat modes
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'API Ops Flow';
  workbook.created = new Date();

  let truncatedCount = 0;
  const sheetSummaries: DataExportSheetSummary[] = [];

  for (const sheetPlan of plan.sheets) {
    const ws = workbook.addWorksheet(sheetPlan.name, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    if (sheetPlan.columns.length > 0) {
      ws.columns = sheetPlan.columns.map((col) => ({
        header: neutralizeSpreadsheetFormula(col),
        key: col,
        width: Math.min(44, Math.max(14, col.length + 4)),
      }));

      const headerRow = ws.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: sheetPlan.kind === 'master' ? 'FF1E293B' : 'FF1E3A5F' },
      };

      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: sheetPlan.columns.length },
      };

      for (const rowObj of sheetPlan.rows) {
        const sanitizedRow: Record<string, ExportCellValue> = {};
        const textCols: number[] = [];

        sheetPlan.columns.forEach((col, colIdx) => {
          let val = rowObj[col] ?? '';
          if (typeof val === 'string') {
            val = neutralizeSpreadsheetFormula(val);
            if (val.length > EXCEL_MAX_CELL_CHARS) {
              val = val.slice(0, EXCEL_MAX_CELL_CHARS - 14) + '...[truncated]';
              truncatedCount++;
            }
            if (preserveLeadingZeros && LEADING_ZERO_OR_LONG_DIGITS.test(val)) {
              textCols.push(colIdx + 1);
            }
          }
          sanitizedRow[col] = val;
        });

        const added = ws.addRow(sanitizedRow);
        for (const cIdx of textCols) {
          added.getCell(cIdx).numFmt = '@';
        }
      }
    }

    sheetSummaries.push({
      name: sheetPlan.name,
      kind: sheetPlan.kind,
      rowCount: sheetPlan.rows.length,
      columnCount: sheetPlan.columns.length,
    });
  }

  if (truncatedCount > 0) {
    warnings.push(
      `${truncatedCount} cell(s) exceeded Excel's 32,767 character limit and were truncated (use CSV or Multi-CSV ZIP for unlimited cell text).`
    );
  }

  await workbook.xlsx.writeFile(filePath);
  const totalRows = plan.sheets[0]?.rows.length ?? 0;

  return {
    fileName,
    filePath,
    format,
    effectiveArrayMode: plan.effectiveArrayMode,
    parentKeyField: plan.parentKeyField,
    totalRows,
    sheets: sheetSummaries,
    warnings,
  };
}

/** Items in pages, in export order. Called once per pass, so every call must start over. */
export type ItemPageSource = () => AsyncIterable<readonly unknown[]>;

/**
 * Issue #8 step 5: {@link generateDataExport} for the flat single-table modes (`csv`, or
 * `xlsx` with `arrayMode` `json` / `delimiter`) over items that arrive in pages, so a bulk
 * `upstream_items` export never holds every item or row. Three passes: field kinds, columns,
 * then rows written through a file handle (CSV) or ExcelJS `WorkbookWriter` (XLSX). The file is
 * the same as {@link generateDataExport} writes for the same items. Returns null, having read
 * nothing, when the config needs the in-memory path (`multi_sheet`, `explode`, `csv_zip`).
 */
export async function generateFlatDataExportFromPages(
  pages: ItemPageSource,
  config: Partial<ExportExcelConfig>,
  outputDir: string,
  executionId: string,
  uniqueTag?: string
): Promise<GeneratedDataExport | null> {
  const format: ExportFormat = config.format ?? 'xlsx';
  if (format === 'csv_zip') return null;
  if (!isFlatExportArrayMode(resolveExportArrayMode(config).effectiveArrayMode)) return null;
  const scanner = createFlatExportScanner(config);

  fs.mkdirSync(outputDir, { recursive: true });
  const preserveLeadingZeros = config.preserveLeadingZeros ?? true;
  const safeBase = sanitizeSafeFileBase(config.fileName || 'mapped-export', 'mapped-export');
  const tag = uniqueTag ? `_${sanitizeSafeFileBase(uniqueTag, 'node').slice(0, 16)}` : '';
  const fileName = `${safeBase}${tag}_${executionId.slice(0, 8)}.${format}`;
  const filePath = path.join(outputDir, fileName);

  // Pass 1: field kinds. Pass 2: columns, in the order the in-memory builder finds them.
  for await (const page of pages()) scanner.add(page);
  const layout = scanner.finish()!;
  const totalRows = scanner.count;
  const colSet = new Set<string>();
  if (totalRows > 0) {
    for await (const page of pages()) {
      for (const item of page) buildFlatExportRow(item, layout, colSet);
    }
  }
  const columns = Array.from(colSet);
  const warnings = [...layout.warnings];
  const summary = {
    fileName,
    filePath,
    format,
    effectiveArrayMode: layout.effectiveArrayMode,
    parentKeyField: layout.parentKeyField,
    totalRows,
  };

  // Pass 3: rows.
  if (format === 'csv') {
    const fh = await fs.promises.open(filePath, 'w');
    try {
      await fh.write('\uFEFF' + columns.map(escapeCsvCell).join(','), null, 'utf8');
      if (totalRows > 0) {
        for await (const page of pages()) {
          let chunk = '';
          for (const item of page) {
            const r = buildFlatExportRow(item, layout, colSet);
            chunk += '\r\n' + columns.map((c) => escapeCsvCell(r[c] ?? '')).join(',');
          }
          if (chunk) await fh.write(chunk, null, 'utf8');
        }
      }
    } finally {
      await fh.close();
    }
    return {
      ...summary,
      sheets: [
        {
          name: layout.masterSheetName,
          kind: 'master',
          rowCount: totalRows,
          columnCount: columns.length,
          csvFileName: fileName,
        },
      ],
      warnings,
    };
  }

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: filePath,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = 'API Ops Flow';
  workbook.created = new Date();
  const ws = workbook.addWorksheet(layout.masterSheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  let truncatedCount = 0;
  if (columns.length > 0) {
    ws.columns = columns.map((col) => ({
      header: neutralizeSpreadsheetFormula(col),
      key: col,
      width: Math.min(44, Math.max(14, col.length + 4)),
    }));
    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    headerRow.commit();

    for await (const page of pages()) {
      for (const item of page) {
        const rowObj = buildFlatExportRow(item, layout, colSet);
        const sanitizedRow: Record<string, ExportCellValue> = {};
        const textCols: number[] = [];
        columns.forEach((col, colIdx) => {
          let val = rowObj[col] ?? '';
          if (typeof val === 'string') {
            val = neutralizeSpreadsheetFormula(val);
            if (val.length > EXCEL_MAX_CELL_CHARS) {
              val = val.slice(0, EXCEL_MAX_CELL_CHARS - 14) + '...[truncated]';
              truncatedCount++;
            }
            if (preserveLeadingZeros && LEADING_ZERO_OR_LONG_DIGITS.test(val)) {
              textCols.push(colIdx + 1);
            }
          }
          sanitizedRow[col] = val;
        });
        const added = ws.addRow(sanitizedRow);
        for (const cIdx of textCols) {
          added.getCell(cIdx).numFmt = '@';
        }
        added.commit();
      }
    }
  }
  ws.commit();
  await workbook.commit();

  if (truncatedCount > 0) {
    warnings.push(
      `${truncatedCount} cell(s) exceeded Excel's 32,767 character limit and were truncated (use CSV or Multi-CSV ZIP for unlimited cell text).`
    );
  }
  return {
    ...summary,
    sheets: [
      {
        name: layout.masterSheetName,
        kind: 'master',
        rowCount: totalRows,
        columnCount: columns.length,
      },
    ],
    warnings,
  };
}
