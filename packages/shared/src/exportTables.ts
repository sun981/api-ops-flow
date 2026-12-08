import type { ExportArrayMode, ExportExcelConfig } from './types.js';

export type ExportCellValue = string | number | boolean | null;

export interface ExportTableSheet {
  name: string;
  kind: 'master' | 'child';
  sourceArrayField?: string;
  columns: string[];
  rows: Record<string, ExportCellValue>[];
}

export interface ExportTablePlan {
  parentKeyField: string;
  effectiveArrayMode: ExportArrayMode;
  sheets: ExportTableSheet[];
  warnings: string[];
}

const COMMON_KEY_CANDIDATES = [
  'RequestNumber',
  'REQUEST_NUMBER',
  'requestNumber',
  'referenceId',
  'ReferenceId',
  'REFERENCE_ID',
  'requestNo',
  'REQUEST_NO',
  '_id',
  'id',
  'ID',
  'PrimaryKey',
  'PRIMARY_KEY',
  'code',
  'key',
];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function toScalarCell(v: unknown): ExportCellValue {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString();
  return JSON.stringify(v);
}

/**
 * Sanitize an Excel worksheet / CSV base name:
 * strips characters forbidden by Excel ([]:*?/\) and caps length at 31 chars.
 */
export function sanitizeExportSheetName(raw: string, used: Set<string>, fallback = 'Sheet'): string {
  const cleaned = (raw || fallback)
    .replace(/[\[\]\*\?:\/\\]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const base = (cleaned || fallback).slice(0, 31);
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let i = 2; i < 1000; i++) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `${fallback}_${Date.now()}`.slice(0, 31);
}

function flattenObjectInto(
  obj: Record<string, unknown>,
  prefix: string,
  target: Record<string, ExportCellValue>,
  colOrder: Set<string>,
  flattenNestedObjects: boolean,
  depth = 0
): void {
  for (const [k, v] of Object.entries(obj)) {
    const colKey = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) {
      colOrder.add(colKey);
      target[colKey] = '';
    } else if (Array.isArray(v)) {
      colOrder.add(colKey);
      target[colKey] = JSON.stringify(v);
    } else if (isPlainObject(v)) {
      if (flattenNestedObjects && depth < 5) {
        const entries = Object.entries(v);
        if (entries.length === 0) {
          colOrder.add(colKey);
          target[colKey] = '';
        } else {
          flattenObjectInto(v, colKey, target, colOrder, flattenNestedObjects, depth + 1);
        }
      } else {
        colOrder.add(colKey);
        target[colKey] = JSON.stringify(v);
      }
    } else {
      colOrder.add(colKey);
      target[colKey] = toScalarCell(v);
    }
  }
}

function formatObjectForDelimiter(obj: Record<string, unknown>): string {
  const getStr = (keys: string[]): string => {
    for (const k of keys) {
      const val = obj[k];
      if (val !== null && val !== undefined && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
    return '';
  };

  const name = getStr(['Name', 'name', 'FullName', 'fullName', 'Title', 'title']);
  const email = getStr(['Email', 'email']);
  const fileName = getStr(['FileName', 'fileName', 'filename', 'file_name']);
  const comment = getStr(['Comment', 'comment', 'Message', 'message', 'Description', 'description']);

  if (fileName) return fileName;
  if (name && email && name !== email) return `${name} (${email})`;
  if (name) return name;
  if (email) return email;
  if (comment) return comment;

  const parts: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || String(v).trim() === '') continue;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v).trim();
    parts.push(`${k}: ${s}`);
  }
  return parts.join(', ');
}

function formatArrayAsDelimiter(arr: unknown[], delimiter: string): string {
  return arr
    .map((el) => {
      if (el === null || el === undefined) return '';
      if (isPlainObject(el)) return formatObjectForDelimiter(el);
      if (Array.isArray(el)) return JSON.stringify(el);
      return String(el);
    })
    .filter((s) => s !== '')
    .join(delimiter);
}

function detectParentKeyField(
  records: Record<string, unknown>[],
  configuredKey: string
): string {
  const trimmed = configuredKey.trim();
  if (trimmed) return trimmed;

  const sample = records.slice(0, 50);
  const scalarKeys = new Set<string>();
  for (const rec of sample) {
    for (const [k, v] of Object.entries(rec)) {
      if (v !== null && v !== undefined && !Array.isArray(v) && !isPlainObject(v)) {
        scalarKeys.add(k);
      }
    }
  }

  for (const cand of COMMON_KEY_CANDIDATES) {
    if (scalarKeys.has(cand)) return cand;
  }
  const firstScalar = Array.from(scalarKeys)[0];
  return firstScalar ?? '_row_index';
}

function readNestedScalar(rec: Record<string, unknown>, keyPath: string, rowIndex: number): ExportCellValue {
  if (keyPath === '_row_index') return rowIndex + 1;
  if (keyPath in rec) return toScalarCell(rec[keyPath]);
  const parts = keyPath.split('.');
  let cur: unknown = rec;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return rowIndex + 1;
    }
  }
  return cur === undefined || cur === null || cur === '' ? rowIndex + 1 : toScalarCell(cur);
}

export type ExportFieldKind = 'scalar_or_obj' | 'primitive_array' | 'object_array' | 'empty_array';

function toExportRecord(it: unknown): Record<string, unknown> {
  return isPlainObject(it) ? it : { value: it };
}

/** Effective array mode for a format (single CSV cannot hold child sheets) plus its warning. */
export function resolveExportArrayMode(partialConfig?: Partial<ExportExcelConfig>): {
  effectiveArrayMode: ExportArrayMode;
  warnings: string[];
} {
  const format = partialConfig?.format ?? 'xlsx';
  const requestedArrayMode: ExportArrayMode = partialConfig?.arrayMode ?? 'multi_sheet';
  const warnings: string[] = [];
  let effectiveArrayMode: ExportArrayMode = requestedArrayMode;
  if (format === 'csv' && requestedArrayMode === 'multi_sheet') {
    effectiveArrayMode = 'json';
    warnings.push(
      'Single CSV (.csv) supports 1 table only; multi_sheet fell back to json-in-cell. Use Format "csv_zip" for Master + Child CSVs.'
    );
  }
  if (format === 'csv_zip' && requestedArrayMode !== 'multi_sheet') {
    effectiveArrayMode = 'multi_sheet';
  }
  return { effectiveArrayMode, warnings };
}

function classifyExportRecordFields(
  rec: Record<string, unknown>,
  fieldKinds: Map<string, ExportFieldKind>,
  orderedTopKeys: string[]
): void {
  for (const [k, v] of Object.entries(rec)) {
    if (!fieldKinds.has(k)) {
      orderedTopKeys.push(k);
      fieldKinds.set(k, 'scalar_or_obj');
    }
    if (Array.isArray(v)) {
      const cur = fieldKinds.get(k)!;
      if (v.length === 0) {
        if (cur === 'scalar_or_obj') fieldKinds.set(k, 'empty_array');
      } else if (v.some((el) => isPlainObject(el))) {
        fieldKinds.set(k, 'object_array');
      } else if (cur !== 'object_array') {
        fieldKinds.set(k, 'primitive_array');
      }
    }
  }
}

/**
 * Layout of a flat single-table export (`json` / `delimiter` array modes): what a full scan of
 * the items decides before any row can be built.
 */
export interface FlatExportLayout {
  effectiveArrayMode: ExportArrayMode;
  parentKeyField: string;
  masterSheetName: string;
  warnings: string[];
  orderedTopKeys: string[];
  fieldKinds: Map<string, ExportFieldKind>;
  flattenNestedObjects: boolean;
  delimiter: string;
}

/**
 * Issue #8: builds a flat export over items that arrive in pages, so a bulk export never holds
 * every item or row. Feed every page to `add()` (pass 1), then call `finish()` for the layout;
 * build rows with {@link buildFlatExportRow} in a second pass to learn the columns and a third
 * to write them. The result equals {@link buildExportTablesFromItems} for the same items.
 * Returns null from `finish()` when the config does not use a flat mode.
 */
export function createFlatExportScanner(partialConfig?: Partial<ExportExcelConfig>) {
  const { effectiveArrayMode, warnings } = resolveExportArrayMode(partialConfig);
  const fieldKinds = new Map<string, ExportFieldKind>();
  const orderedTopKeys: string[] = [];
  const parentKeySample: Record<string, unknown>[] = [];
  let count = 0;
  return {
    get count() {
      return count;
    },
    add(items: readonly unknown[]): void {
      for (const it of items) {
        const rec = toExportRecord(it);
        if (parentKeySample.length < 50) parentKeySample.push(rec);
        classifyExportRecordFields(rec, fieldKinds, orderedTopKeys);
        count += 1;
      }
    },
    finish(): FlatExportLayout | null {
      if (!isFlatExportArrayMode(effectiveArrayMode)) return null;
      return {
        effectiveArrayMode,
        parentKeyField: detectParentKeyField(parentKeySample, partialConfig?.parentKeyField ?? ''),
        masterSheetName: sanitizeExportSheetName(partialConfig?.fileName || 'Main', new Set(), 'Main'),
        warnings: [...warnings],
        orderedTopKeys,
        fieldKinds,
        flattenNestedObjects: partialConfig?.flattenNestedObjects ?? true,
        delimiter: partialConfig?.arrayDelimiter ?? '; ',
      };
    },
  };
}

export function isFlatExportArrayMode(mode: ExportArrayMode): boolean {
  return mode === 'json' || mode === 'delimiter';
}

/** One row of a flat single-table export; adds the row's columns to `colSet` in table order. */
export function buildFlatExportRow(
  item: unknown,
  layout: FlatExportLayout,
  colSet: Set<string>
): Record<string, ExportCellValue> {
  const rec = toExportRecord(item);
  const { fieldKinds, effectiveArrayMode, delimiter, flattenNestedObjects } = layout;
  const outRow: Record<string, ExportCellValue> = {};
  for (const k of layout.orderedTopKeys) {
    const kind = fieldKinds.get(k)!;
    const val = rec[k];
    if (kind === 'primitive_array' || kind === 'object_array' || kind === 'empty_array') {
      colSet.add(k);
      if (Array.isArray(val)) {
        outRow[k] =
          effectiveArrayMode === 'json'
            ? JSON.stringify(val)
            : formatArrayAsDelimiter(val, delimiter);
      } else {
        outRow[k] = toScalarCell(val);
      }
    } else if (isPlainObject(val)) {
      if (flattenNestedObjects) {
        flattenObjectInto(val, k, outRow, colSet, true);
      } else {
        colSet.add(k);
        outRow[k] = JSON.stringify(val);
      }
    } else {
      colSet.add(k);
      outRow[k] = toScalarCell(val);
    }
  }
  return outRow;
}

/**
 * Normalize an arbitrary array of mapped JSON payloads (including nested objects and 1:N child arrays)
 * into clean 2D tabular sheet(s) for Excel (.xlsx), flat CSV (.csv), or Multi-CSV ZIP (.zip) export.
 */
export function buildExportTablesFromItems(
  rawItems: unknown[],
  partialConfig?: Partial<ExportExcelConfig>
): ExportTablePlan {
  const delimiter = partialConfig?.arrayDelimiter ?? '; ';
  const flattenNestedObjects = partialConfig?.flattenNestedObjects ?? true;
  const includeArrayCounts = partialConfig?.includeArrayCounts ?? true;
  const explodeFieldCfg = (partialConfig?.explodeField ?? '').trim();
  const { effectiveArrayMode, warnings } = resolveExportArrayMode(partialConfig);

  // Normalize non-object items into `{ value: item }` records
  const records: Record<string, unknown>[] = rawItems.map(toExportRecord);

  const parentKeyField = detectParentKeyField(records, partialConfig?.parentKeyField ?? '');
  const usedSheetNames = new Set<string>();
  const masterSheetName = sanitizeExportSheetName(
    partialConfig?.fileName || 'Main',
    usedSheetNames,
    'Main'
  );

  if (records.length === 0) {
    return {
      parentKeyField,
      effectiveArrayMode,
      sheets: [{ name: masterSheetName, kind: 'master', columns: [], rows: [] }],
      warnings,
    };
  }

  // Classify every top-level key across ALL records
  const fieldKinds = new Map<string, ExportFieldKind>();
  const orderedTopKeys: string[] = [];
  for (const rec of records) classifyExportRecordFields(rec, fieldKinds, orderedTopKeys);

  // --- Mode A: multi_sheet (1 Master sheet + 1 Child sheet per object[] field) ---
  if (effectiveArrayMode === 'multi_sheet') {
    const objectArrayFields = orderedTopKeys.filter((k) => fieldKinds.get(k) === 'object_array');
    const emptyArrayFields = orderedTopKeys.filter((k) => fieldKinds.get(k) === 'empty_array');

    const masterColSet = new Set<string>();
    const masterRows: Record<string, ExportCellValue>[] = [];

    const childCollectors = new Map<
      string,
      {
        sheetName: string;
        parentLinkCol: string;
        colSet: Set<string>;
        rows: Record<string, ExportCellValue>[];
      }
    >();

    for (const field of objectArrayFields) {
      const sheetName = sanitizeExportSheetName(field, usedSheetNames, field);
      // Detect if child objects already contain a key identical to parentKeyField
      let childHasSameKey = false;
      for (const rec of records) {
        const arr = rec[field];
        if (!Array.isArray(arr)) continue;
        for (const el of arr) {
          if (isPlainObject(el) && parentKeyField in el) {
            childHasSameKey = true;
            break;
          }
        }
        if (childHasSameKey) break;
      }
      const parentLinkCol = childHasSameKey ? `_parent_${parentKeyField}` : parentKeyField;
      const colSet = new Set<string>([parentLinkCol]);
      childCollectors.set(field, { sheetName, parentLinkCol, colSet, rows: [] });
    }

    records.forEach((rec, rowIdx) => {
      const masterRow: Record<string, ExportCellValue> = {};
      const parentKeyVal = readNestedScalar(rec, parentKeyField, rowIdx);

      for (const k of orderedTopKeys) {
        const kind = fieldKinds.get(k)!;
        const val = rec[k];

        if (kind === 'object_array') {
          const arr = Array.isArray(val) ? val : [];
          if (includeArrayCounts) {
            const cntCol = `${k}_count`;
            masterColSet.add(cntCol);
            masterRow[cntCol] = arr.length;
          }
          const collector = childCollectors.get(k)!;
          for (const el of arr) {
            const childRow: Record<string, ExportCellValue> = {
              [collector.parentLinkCol]: parentKeyVal,
            };
            if (isPlainObject(el)) {
              flattenObjectInto(el, '', childRow, collector.colSet, flattenNestedObjects);
            } else {
              collector.colSet.add('value');
              childRow.value = toScalarCell(el);
            }
            collector.rows.push(childRow);
          }
        } else if (kind === 'empty_array') {
          if (includeArrayCounts) {
            const cntCol = `${k}_count`;
            masterColSet.add(cntCol);
            masterRow[cntCol] = 0;
          }
        } else if (kind === 'primitive_array') {
          masterColSet.add(k);
          masterRow[k] = Array.isArray(val) ? formatArrayAsDelimiter(val, delimiter) : toScalarCell(val);
        } else if (isPlainObject(val)) {
          if (flattenNestedObjects) {
            flattenObjectInto(val, k, masterRow, masterColSet, true);
          } else {
            masterColSet.add(k);
            masterRow[k] = JSON.stringify(val);
          }
        } else {
          masterColSet.add(k);
          masterRow[k] = toScalarCell(val);
        }
      }
      masterRows.push(masterRow);
    });

    if (emptyArrayFields.length > 0) {
      warnings.push(
        `Empty array field(s) across all rows skipped as child sheets: ${emptyArrayFields.join(', ')}`
      );
    }

    const sheets: ExportTableSheet[] = [
      {
        name: masterSheetName,
        kind: 'master',
        columns: Array.from(masterColSet),
        rows: masterRows,
      },
    ];

    for (const [field, collector] of childCollectors.entries()) {
      sheets.push({
        name: collector.sheetName,
        kind: 'child',
        sourceArrayField: field,
        columns: Array.from(collector.colSet),
        rows: collector.rows,
      });
    }

    return { parentKeyField, effectiveArrayMode, sheets, warnings };
  }

  // --- Mode B: explode (Repeat parent row per item of ONE selected array field) ---
  if (effectiveArrayMode === 'explode') {
    const arrayCandidates = orderedTopKeys.filter(
      (k) => fieldKinds.get(k) === 'object_array' || fieldKinds.get(k) === 'primitive_array'
    );
    const targetExplodeField =
      explodeFieldCfg && orderedTopKeys.includes(explodeFieldCfg)
        ? explodeFieldCfg
        : arrayCandidates[0] ?? '';

    if (!targetExplodeField) {
      warnings.push('No array field found to explode; exported as flat single table.');
    } else if (!explodeFieldCfg) {
      warnings.push(
        `Auto-selected "${targetExplodeField}" as the single explode field (other arrays stay collapsed to avoid Cartesian row explosion).`
      );
    }

    const colSet = new Set<string>();
    const outRows: Record<string, ExportCellValue>[] = [];

    for (const rec of records) {
      const baseRow: Record<string, ExportCellValue> = {};
      for (const k of orderedTopKeys) {
        if (k === targetExplodeField) continue;
        const kind = fieldKinds.get(k)!;
        const val = rec[k];
        if (kind === 'primitive_array') {
          colSet.add(k);
          baseRow[k] = Array.isArray(val) ? formatArrayAsDelimiter(val, delimiter) : toScalarCell(val);
        } else if (kind === 'object_array' || kind === 'empty_array') {
          colSet.add(k);
          baseRow[k] = Array.isArray(val) ? JSON.stringify(val) : toScalarCell(val);
        } else if (isPlainObject(val)) {
          if (flattenNestedObjects) {
            flattenObjectInto(val, k, baseRow, colSet, true);
          } else {
            colSet.add(k);
            baseRow[k] = JSON.stringify(val);
          }
        } else {
          colSet.add(k);
          baseRow[k] = toScalarCell(val);
        }
      }

      if (!targetExplodeField) {
        outRows.push(baseRow);
        continue;
      }

      const arr = Array.isArray(rec[targetExplodeField]) ? (rec[targetExplodeField] as unknown[]) : [];
      if (arr.length === 0) {
        // LEFT JOIN semantics: keep parent row with empty child cells
        outRows.push({ ...baseRow });
      } else {
        for (const el of arr) {
          const rowCopy: Record<string, ExportCellValue> = { ...baseRow };
          if (isPlainObject(el)) {
            flattenObjectInto(el, targetExplodeField, rowCopy, colSet, flattenNestedObjects);
          } else {
            colSet.add(targetExplodeField);
            rowCopy[targetExplodeField] = toScalarCell(el);
          }
          outRows.push(rowCopy);
        }
      }
    }

    return {
      parentKeyField,
      effectiveArrayMode,
      sheets: [
        {
          name: masterSheetName,
          kind: 'master',
          columns: Array.from(colSet),
          rows: outRows,
        },
      ],
      warnings,
    };
  }

  // --- Mode C: Flat single table (`delimiter` or `json`) ---
  const colSet = new Set<string>();
  const layout: FlatExportLayout = {
    effectiveArrayMode,
    parentKeyField,
    masterSheetName,
    warnings,
    orderedTopKeys,
    fieldKinds,
    flattenNestedObjects,
    delimiter,
  };
  const outRows: Record<string, ExportCellValue>[] = records.map((rec) =>
    buildFlatExportRow(rec, layout, colSet)
  );

  return {
    parentKeyField,
    effectiveArrayMode,
    sheets: [
      {
        name: masterSheetName,
        kind: 'master',
        columns: Array.from(colSet),
        rows: outRows,
      },
    ],
    warnings,
  };
}
