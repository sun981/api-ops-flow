import { parseBooleanValue, setByPath } from './expression.js';
import type {
  ArrayChildFilter,
  ArrayFieldMappingRule,
  FieldMapperConfig,
  FieldMappingRule,
  FieldTransformConfig,
  TargetArrayItemField,
  TargetField,
} from './types.js';

const SYNONYM_GROUPS: string[][] = [
  ['email', 'mail', 'e-mail', 'emailaddress', 'อีเมล', 'เมล'],
  ['firstname', 'fname', 'first', 'givenname', 'ชื่อ', 'ชื่อจริง'],
  ['lastname', 'lname', 'last', 'surname', 'familyname', 'นามสกุล'],
  ['fullname', 'name', 'displayname', 'ชื่อนามสกุล', 'ชื่อเต็ม'],
  ['phone', 'tel', 'telephone', 'mobile', 'phonenumber', 'เบอร์โทร', 'โทรศัพท์', 'เบอร์'],
  ['role', 'roles', 'rolecode', 'position', 'ตำแหน่ง', 'สิทธิ์'],
  ['department', 'dept', 'departmentcode', 'deptcode', 'แผนก', 'ฝ่าย'],
  ['username', 'user', 'userid', 'login', 'ชื่อผู้ใช้'],
  ['employeeid', 'empid', 'empcode', 'staffid', 'รหัสพนักงาน'],
  ['status', 'state', 'active', 'isactive', 'สถานะ'],
  ['referenceid', 'refid', 'refno', 'requestid', 'รหัสอ้างอิง', 'เลขอ้างอิง'],
  ['filename', 'file', 'documentname', 'attachmentname', 'ชื่อไฟล์', 'เอกสาร'],
  ['title', 'subject', 'หัวข้อ', 'เรื่อง'],
];

function normalizeName(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\s_\-./()]+/g, '')
    .trim();
}

function findSynonymGroup(normalized: string): number {
  for (let i = 0; i < SYNONYM_GROUPS.length; i++) {
    if (SYNONYM_GROUPS[i].some((s) => normalizeName(s) === normalized)) {
      return i;
    }
  }
  return -1;
}

/**
 * Strictly normalizes a join key as trimmed text without numeric coercion
 * so leading zeros (e.g. "00127") are always preserved.
 */
export function normalizeJoinKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

export function autoMatchColumns(
  sourceColumns: string[],
  targetFields: Array<Pick<TargetField, 'path' | 'type' | 'included'>>,
  existingMappings: FieldMappingRule[] = []
): FieldMappingRule[] {
  const existingByTarget = new Map(existingMappings.map((m) => [m.targetPath, m]));
  const normalizedSources = sourceColumns.map((col) => ({
    col,
    norm: normalizeName(col),
    group: findSynonymGroup(normalizeName(col)),
  }));

  return targetFields
    .filter((f) => f.included)
    .map((field) => {
      const existing = existingByTarget.get(field.path);
      if (
        existing &&
        (existing.sourceColumn ||
          existing.staticValue !== undefined ||
          existing.concatColumns.length > 0 ||
          existing.splitColumn)
      ) {
        return existing;
      }

      const leaf = field.path.split('.').pop() ?? field.path;
      const targetNorm = normalizeName(leaf);
      const targetFullNorm = normalizeName(field.path);
      const targetGroup = findSynonymGroup(targetNorm);

      // 1. Exact normalized match
      let match = normalizedSources.find(
        (s) => s.norm === targetNorm || s.norm === targetFullNorm
      );

      // 2. Synonym group match
      if (!match && targetGroup !== -1) {
        match = normalizedSources.find((s) => s.group === targetGroup);
      }

      // 3. Substring inclusion match
      if (!match && targetNorm.length >= 3) {
        match = normalizedSources.find(
          (s) => s.norm.includes(targetNorm) || targetNorm.includes(s.norm)
        );
      }

      const castType: FieldTransformConfig['castType'] =
        field.type === 'number'
          ? 'number'
          : field.type === 'boolean'
            ? 'boolean'
            : field.type === 'array'
              ? 'array'
              : field.type === 'object'
                ? 'json'
                : 'none';

      return {
        targetPath: field.path,
        sourceMode: 'column',
        sourceColumn: match?.col,
        concatColumns: [],
        concatSeparator: ' ',
        splitDelimiter: ' ',
        splitIndex: 0,
        transforms: {
          trim: true,
          caseMode: 'none',
          castType,
          lookupTable: [],
        },
      };
    });
}

export function autoMatchArrayItemColumns(
  childColumns: string[],
  itemFields: TargetArrayItemField[],
  existingMappings: FieldMappingRule[] = []
): FieldMappingRule[] {
  return autoMatchColumns(childColumns, itemFields, existingMappings);
}

function applyTransforms(rawValue: unknown, transforms?: FieldTransformConfig): unknown {
  if (rawValue === undefined || rawValue === null) return rawValue;
  const t: FieldTransformConfig = transforms ?? {
    trim: true,
    caseMode: 'none',
    castType: 'none',
    lookupTable: [],
  };

  let val: unknown = rawValue;

  if (typeof val === 'string') {
    if (t.trim) val = val.trim();

    // Lookup table runs before case/type transform (case-insensitive trimmed match)
    if (t.lookupTable && t.lookupTable.length > 0) {
      const cmp = String(val).trim().toLowerCase();
      const found = t.lookupTable.find((entry) => entry.from.trim().toLowerCase() === cmp);
      if (found) {
        val = found.to;
      }
    }

    if (typeof val === 'string') {
      if (t.caseMode === 'lower') val = val.toLowerCase();
      else if (t.caseMode === 'upper') val = val.toUpperCase();
    }
  } else if (t.lookupTable && t.lookupTable.length > 0) {
    const cmp = String(val).trim().toLowerCase();
    const found = t.lookupTable.find((entry) => entry.from.trim().toLowerCase() === cmp);
    if (found) val = found.to;
  }

  switch (t.castType) {
    case 'string':
      return val === undefined || val === null ? '' : String(val);
    case 'number': {
      if (typeof val === 'number') return val;
      const str = String(val).replace(/,/g, '').trim();
      if (str === '') return undefined;
      const num = Number(str);
      return Number.isNaN(num) ? val : num;
    }
    case 'boolean':
      return parseBooleanValue(val);
    case 'array': {
      if (Array.isArray(val)) return val;
      const str = String(val).trim();
      if (!str) return [];
      if (str.startsWith('[') && str.endsWith(']')) {
        try {
          const parsed = JSON.parse(str);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          // fallback to comma split
        }
      }
      return str
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    case 'json': {
      if (typeof val === 'object' && val !== null) return val;
      const str = String(val).trim();
      if (!str) return undefined;
      try {
        return JSON.parse(str);
      } catch {
        return val;
      }
    }
    case 'none':
    default:
      return val;
  }
}

export function evaluateMappingRule(
  row: Record<string, unknown>,
  rule: FieldMappingRule | undefined
): unknown {
  if (!rule) return undefined;
  let value: unknown = undefined;

  if (rule.sourceMode === 'static') {
    value = rule.staticValue ?? '';
  } else if (rule.sourceMode === 'column') {
    if (rule.sourceColumn && rule.sourceColumn in row) {
      value = row[rule.sourceColumn];
    }
  } else if (rule.sourceMode === 'concat') {
    const parts = (rule.concatColumns ?? [])
      .map((col) => {
        const cell = row[col];
        return cell === undefined || cell === null ? '' : String(cell).trim();
      })
      .filter((part) => part.length > 0);
    value = parts.join(rule.concatSeparator ?? ' ');
  } else if (rule.sourceMode === 'split') {
    if (rule.splitColumn && rule.splitColumn in row) {
      const rawStr = String(row[rule.splitColumn] ?? '').trim();
      if (rawStr) {
        const delim = rule.splitDelimiter ?? ' ';
        const parts = delim === ' ' ? rawStr.split(/\s+/) : rawStr.split(delim);
        value = parts[rule.splitIndex ?? 0] ?? '';
      }
    }
  }

  const isEmpty =
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '');

  if (isEmpty && rule.defaultValue !== undefined && rule.defaultValue !== '') {
    value = rule.defaultValue;
  }

  if (value !== undefined && value !== null) {
    value = applyTransforms(value, rule.transforms);
  }

  return value;
}

function isMissingValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function matchesChildRowFilters(
  row: Record<string, unknown>,
  filters?: ArrayChildFilter[]
): boolean {
  if (!filters || filters.length === 0) return true;
  for (const filter of filters) {
    const col = filter.column?.trim();
    if (!col) continue;
    const raw = row[col];
    const text = normalizeJoinKey(raw);
    const cmp = (filter.value ?? '').trim();

    switch (filter.operator) {
      case 'eq':
        if (text !== cmp) return false;
        break;
      case 'neq':
        if (text === cmp) return false;
        break;
      case 'contains':
        if (!text.toLowerCase().includes(cmp.toLowerCase())) return false;
        break;
      case 'not_contains':
        if (text.toLowerCase().includes(cmp.toLowerCase())) return false;
        break;
      case 'is_empty':
        if (text !== '') return false;
        break;
      case 'is_not_empty':
        if (text === '') return false;
        break;
    }
  }
  return true;
}

export interface MappedRowResult {
  rowIndex: number;
  originalRow: Record<string, unknown>;
  payload: Record<string, unknown>;
  validationErrors: string[];
}

export function applyFieldMappingToRow(
  row: Record<string, unknown>,
  rowIndex: number,
  config: Pick<FieldMapperConfig, 'targetFields' | 'mappings'>,
  skipTargetPaths?: Set<string>
): MappedRowResult {
  const payload: Record<string, unknown> = {};
  const validationErrors: string[] = [];
  const includedTargets = config.targetFields.filter((f) => f.included);
  const mappingByTarget = new Map(config.mappings.map((m) => [m.targetPath, m]));

  for (const field of includedTargets) {
    if (skipTargetPaths?.has(field.path)) continue;
    const rule = mappingByTarget.get(field.path);
    const value = evaluateMappingRule(row, rule);

    if (field.required && isMissingValue(value)) {
      validationErrors.push(`Row ${rowIndex + 1}: Missing required field "${field.path}"`);
    } else if (
      rule?.transforms?.castType === 'number' &&
      !isMissingValue(value) &&
      (typeof value !== 'number' || !Number.isFinite(value))
    ) {
      validationErrors.push(
        `Row ${rowIndex + 1}: Field "${field.path}" expects a number but got "${String(value)}"`
      );
    }

    if (value !== undefined) {
      setByPath(payload, field.path, value);
    }
  }

  return {
    rowIndex,
    originalRow: row,
    payload,
    validationErrors,
  };
}

export function applyFieldMappings(
  rows: Record<string, unknown>[],
  config: Pick<FieldMapperConfig, 'targetFields' | 'mappings'>
): {
  items: Record<string, unknown>[];
  results: MappedRowResult[];
  validationErrors: string[];
} {
  const results = rows.map((row, idx) => applyFieldMappingToRow(row, idx, config));
  const validationErrors = results.flatMap((r) => r.validationErrors);
  return {
    items: results.map((r) => r.payload),
    results,
    validationErrors,
  };
}

// =========================================================================
// Multi-Table (Multi-CSV) Join & Nested Array Payload Mapping Engine
// =========================================================================

export interface MapperTableInput {
  portId: string;
  label: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface MultiTableKeyIssue {
  rowIndex: number;
  key: string;
  reason: 'empty_primary_key' | 'duplicate_primary_key';
  firstSeenRowIndex?: number;
  row: Record<string, unknown>;
}

export interface MultiTableOrphanRow {
  targetPath: string;
  childPortId: string;
  childPortLabel: string;
  childKeyColumn: string;
  rowIndex: number;
  key: string;
  reason: 'missing_parent_key' | 'empty_child_key';
  row: Record<string, unknown>;
}

export interface MultiTableParentWithoutChildren {
  rowIndex: number;
  key: string;
  targetPath: string;
  behavior: 'empty_array' | 'omit';
}

export interface MultiTableChildStat {
  targetPath: string;
  childPortId: string;
  childPortLabel: string;
  totalChildRows: number;
  filteredChildRows: number;
  matchedChildRows: number;
  orphanChildRows: number;
  parentsWithMatches: number;
  parentsWithoutMatches: number;
}

export interface MultiTableDiagnostics {
  isMultiTable: boolean;
  primaryPortId: string | null;
  primaryPortLabel: string | null;
  primaryKeyColumn: string | null;
  primaryRowCount: number;
  payloadCount: number;
  emptyPrimaryKeys: MultiTableKeyIssue[];
  duplicatePrimaryKeys: MultiTableKeyIssue[];
  orphanChildRows: MultiTableOrphanRow[];
  parentsWithoutChildren: MultiTableParentWithoutChildren[];
  childStats: MultiTableChildStat[];
}

export interface MultiTableMappedRowResult extends MappedRowResult {
  primaryKey: string;
  arrayCounts: Record<string, number>;
}

export interface MultiTableMappedResult {
  items: Record<string, unknown>[];
  primaryRows: Record<string, unknown>[];
  results: MultiTableMappedRowResult[];
  validationErrors: string[];
  fatalKeyErrors: string[];
  diagnostics: MultiTableDiagnostics;
}

export function applyMultiTableFieldMappings(
  tables: Record<string, MapperTableInput>,
  config: FieldMapperConfig
): MultiTableMappedResult {
  const inputPorts = config.inputPorts ?? [];
  const tableKeys = Object.keys(tables);

  // Resolve primary table port
  let primaryPortId: string | null = null;
  if (config.primaryPortId && tables[config.primaryPortId]) {
    primaryPortId = config.primaryPortId;
  } else if (inputPorts.length > 0) {
    primaryPortId =
      inputPorts.find((p) => p.id === config.primaryPortId)?.id ??
      inputPorts.find((p) => Boolean(tables[p.id]))?.id ??
      inputPorts[0].id;
  } else if (tableKeys.length > 0) {
    primaryPortId = tableKeys[0];
  }

  const primaryTable = primaryPortId ? tables[primaryPortId] : undefined;
  const primaryRows = primaryTable?.rows ?? [];

  const targetFieldByPath = new Map(config.targetFields.map((f) => [f.path, f]));
  const activeArrayMappings: ArrayFieldMappingRule[] = (config.arrayMappings ?? []).filter((ar) => {
    const tf = targetFieldByPath.get(ar.targetPath);
    if (tf && !tf.included) return false;
    return Boolean(ar.childPortId && ar.childPortId.trim());
  });

  const isMultiTable =
    inputPorts.length > 1 || activeArrayMappings.length > 0 || Boolean(config.primaryKeyColumn?.trim());

  // Resolve effective primary key column
  const explicitPrimaryKey = config.primaryKeyColumn?.trim() || '';
  const inferredParentKey =
    explicitPrimaryKey ||
    activeArrayMappings.find((ar) => ar.parentKeyColumn?.trim())?.parentKeyColumn?.trim() ||
    '';
  const primaryKeyColumn = inferredParentKey || null;

  // 1. Validate primary keys (strict text normalization — preserves leading zeros like "00127")
  const emptyPrimaryKeys: MultiTableKeyIssue[] = [];
  const duplicatePrimaryKeys: MultiTableKeyIssue[] = [];
  const fatalKeyErrors: string[] = [];
  const seenPrimaryKeyRow = new Map<string, number>();

  if (isMultiTable && primaryKeyColumn && primaryRows.length > 0) {
    for (let idx = 0; idx < primaryRows.length; idx++) {
      const row = primaryRows[idx];
      const key = normalizeJoinKey(row[primaryKeyColumn]);
      if (key === '') {
        emptyPrimaryKeys.push({
          rowIndex: idx,
          key: '',
          reason: 'empty_primary_key',
          row,
        });
        fatalKeyErrors.push(
          `Row ${idx + 1}: Empty primary key in column "${primaryKeyColumn}"`
        );
      } else {
        const firstIdx = seenPrimaryKeyRow.get(key);
        if (firstIdx !== undefined) {
          duplicatePrimaryKeys.push({
            rowIndex: idx,
            key,
            reason: 'duplicate_primary_key',
            firstSeenRowIndex: firstIdx,
            row,
          });
          fatalKeyErrors.push(
            `Row ${idx + 1}: Duplicate primary key "${key}" in column "${primaryKeyColumn}" (first seen at Row ${firstIdx + 1})`
          );
        } else {
          seenPrimaryKeyRow.set(key, idx);
        }
      }
    }
  }

  // 2. Pre-group each child table independently by join key (avoids Cartesian products!)
  const orphanChildRows: MultiTableOrphanRow[] = [];
  const parentsWithoutChildren: MultiTableParentWithoutChildren[] = [];
  const childStats: MultiTableChildStat[] = [];

  interface PreparedArrayGroup {
    rule: ArrayFieldMappingRule;
    targetField?: TargetField;
    parentKeyCol: string;
    childKeyCol: string;
    grouped: Map<string, Array<{ row: Record<string, unknown>; rowIndex: number }>>;
    stat: MultiTableChildStat;
  }

  const preparedGroups: PreparedArrayGroup[] = [];
  const handledArrayPaths = new Set<string>();

  for (const rule of activeArrayMappings) {
    handledArrayPaths.add(rule.targetPath);
    const parentKeyCol = rule.parentKeyColumn?.trim() || primaryKeyColumn || '';
    const childKeyCol = rule.childKeyColumn?.trim() || '';
    const childTable = tables[rule.childPortId];
    const childPortLabel =
      childTable?.label ||
      inputPorts.find((p) => p.id === rule.childPortId)?.label ||
      rule.childPortId;
    const allChildRows = childTable?.rows ?? [];

    // Valid non-empty keys in primary table for this join column
    const validParentKeys = new Set<string>();
    if (parentKeyCol) {
      for (const pRow of primaryRows) {
        const pk = normalizeJoinKey(pRow[parentKeyCol]);
        if (pk !== '') validParentKeys.add(pk);
      }
    }

    const grouped = new Map<string, Array<{ row: Record<string, unknown>; rowIndex: number }>>();
    let filteredChildCount = 0;
    let matchedChildCount = 0;
    let orphanCount = 0;

    for (let cIdx = 0; cIdx < allChildRows.length; cIdx++) {
      const cRow = allChildRows[cIdx];
      if (!matchesChildRowFilters(cRow, rule.filters)) continue;
      filteredChildCount += 1;

      if (!childKeyCol) continue;
      const childKey = normalizeJoinKey(cRow[childKeyCol]);
      if (childKey === '') {
        orphanCount += 1;
        orphanChildRows.push({
          targetPath: rule.targetPath,
          childPortId: rule.childPortId,
          childPortLabel,
          childKeyColumn: childKeyCol,
          rowIndex: cIdx,
          key: '',
          reason: 'empty_child_key',
          row: cRow,
        });
        continue;
      }

      if (!validParentKeys.has(childKey)) {
        orphanCount += 1;
        orphanChildRows.push({
          targetPath: rule.targetPath,
          childPortId: rule.childPortId,
          childPortLabel,
          childKeyColumn: childKeyCol,
          rowIndex: cIdx,
          key: childKey,
          reason: 'missing_parent_key',
          row: cRow,
        });
        continue;
      }

      matchedChildCount += 1;
      const bucket = grouped.get(childKey);
      if (bucket) {
        bucket.push({ row: cRow, rowIndex: cIdx });
      } else {
        grouped.set(childKey, [{ row: cRow, rowIndex: cIdx }]);
      }
    }

    const stat: MultiTableChildStat = {
      targetPath: rule.targetPath,
      childPortId: rule.childPortId,
      childPortLabel,
      totalChildRows: allChildRows.length,
      filteredChildRows: filteredChildCount,
      matchedChildRows: matchedChildCount,
      orphanChildRows: orphanCount,
      parentsWithMatches: 0,
      parentsWithoutMatches: 0,
    };
    childStats.push(stat);

    preparedGroups.push({
      rule,
      targetField: targetFieldByPath.get(rule.targetPath),
      parentKeyCol,
      childKeyCol,
      grouped,
      stat,
    });
  }

  // 3. Assemble 1 JSON payload per primary table row
  const results: MultiTableMappedRowResult[] = [];
  const emptyKeySet = new Set(emptyPrimaryKeys.map((k) => k.rowIndex));
  const dupKeyByRowIdx = new Map(duplicatePrimaryKeys.map((k) => [k.rowIndex, k]));

  for (let pIdx = 0; pIdx < primaryRows.length; pIdx++) {
    const pRow = primaryRows[pIdx];
    const base = applyFieldMappingToRow(pRow, pIdx, config, handledArrayPaths);
    const primaryKey = primaryKeyColumn ? normalizeJoinKey(pRow[primaryKeyColumn]) : '';
    const arrayCounts: Record<string, number> = {};

    if (emptyKeySet.has(pIdx) && primaryKeyColumn) {
      base.validationErrors.push(
        `Row ${pIdx + 1}: Empty primary key in column "${primaryKeyColumn}"`
      );
    }
    const dupIssue = dupKeyByRowIdx.get(pIdx);
    if (dupIssue && primaryKeyColumn) {
      base.validationErrors.push(
        `Row ${pIdx + 1}: Duplicate primary key "${dupIssue.key}" in column "${primaryKeyColumn}" (first seen at Row ${(dupIssue.firstSeenRowIndex ?? 0) + 1})`
      );
    }

    for (const group of preparedGroups) {
      const { rule, targetField, parentKeyCol, grouped, stat } = group;
      const joinKey = parentKeyCol ? normalizeJoinKey(pRow[parentKeyCol]) : '';
      const matchedEntries = joinKey ? (grouped.get(joinKey) ?? []) : [];
      arrayCounts[rule.targetPath] = matchedEntries.length;

      if (matchedEntries.length === 0) {
        stat.parentsWithoutMatches += 1;
        parentsWithoutChildren.push({
          rowIndex: pIdx,
          key: joinKey || primaryKey,
          targetPath: rule.targetPath,
          behavior: rule.emptyBehavior,
        });

        if (rule.emptyBehavior !== 'omit') {
          setByPath(base.payload, rule.targetPath, []);
        }
        if (targetField?.required) {
          base.validationErrors.push(
            `Row ${pIdx + 1}: Missing required array field "${rule.targetPath}"`
          );
        }
        continue;
      }

      stat.parentsWithMatches += 1;

      if (rule.itemMode === 'primitive') {
        const primitiveItems: unknown[] = [];
        for (const entry of matchedEntries) {
          const val = evaluateMappingRule(entry.row, rule.primitiveRule);
          if (val !== undefined) {
            primitiveItems.push(val);
          }
        }
        setByPath(base.payload, rule.targetPath, primitiveItems);
        if (targetField?.required && primitiveItems.length === 0) {
          base.validationErrors.push(
            `Row ${pIdx + 1}: Missing required array field "${rule.targetPath}"`
          );
        }
      } else {
        const itemRuleByPath = new Map((rule.itemMappings ?? []).map((m) => [m.targetPath, m]));
        const configuredItemFields = (targetField?.itemFields ?? []).filter((f) => f.included);
        const effectiveItemFields: TargetArrayItemField[] =
          configuredItemFields.length > 0
            ? configuredItemFields
            : (rule.itemMappings ?? []).map((m) => ({
                path: m.targetPath,
                type: 'string',
                required: false,
                included: true,
                isReadOnlyHint: false,
                isCustom: true,
              }));

        const builtItems: Record<string, unknown>[] = [];
        for (let itemIdx = 0; itemIdx < matchedEntries.length; itemIdx++) {
          const entry = matchedEntries[itemIdx];
          const itemObj: Record<string, unknown> = {};
          for (const itemField of effectiveItemFields) {
            const itemRule = itemRuleByPath.get(itemField.path);
            const val = evaluateMappingRule(entry.row, itemRule);
            if (itemField.required && isMissingValue(val)) {
              base.validationErrors.push(
                `Row ${pIdx + 1} (${rule.targetPath}[${itemIdx}]): Missing required field "${itemField.path}"`
              );
            } else if (
              itemRule?.transforms?.castType === 'number' &&
              !isMissingValue(val) &&
              (typeof val !== 'number' || !Number.isFinite(val))
            ) {
              base.validationErrors.push(
                `Row ${pIdx + 1} (${rule.targetPath}[${itemIdx}]): Field "${itemField.path}" expects a number but got "${String(val)}"`
              );
            }
            if (val !== undefined) {
              setByPath(itemObj, itemField.path, val);
            }
          }
          builtItems.push(itemObj);
        }
        setByPath(base.payload, rule.targetPath, builtItems);
      }
    }

    results.push({
      ...base,
      primaryKey,
      arrayCounts,
    });
  }

  const validationErrors = results.flatMap((r) => r.validationErrors);
  const diagnostics: MultiTableDiagnostics = {
    isMultiTable,
    primaryPortId,
    primaryPortLabel:
      primaryTable?.label ||
      inputPorts.find((p) => p.id === primaryPortId)?.label ||
      primaryPortId,
    primaryKeyColumn,
    primaryRowCount: primaryRows.length,
    payloadCount: results.length,
    emptyPrimaryKeys,
    duplicatePrimaryKeys,
    orphanChildRows,
    parentsWithoutChildren,
    childStats,
  };

  return {
    items: results.map((r) => r.payload),
    primaryRows,
    results,
    validationErrors,
    fatalKeyErrors,
    diagnostics,
  };
}
