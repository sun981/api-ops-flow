import { setByPath } from './expression.js';
import type {
  FieldMapperConfig,
  FieldMappingRule,
  FieldTransformConfig,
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

export function autoMatchColumns(
  sourceColumns: string[],
  targetFields: TargetField[],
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
    case 'boolean': {
      if (typeof val === 'boolean') return val;
      const str = String(val).trim().toLowerCase();
      if (['true', '1', 'yes', 'y', 'active', 'ใช่'].includes(str)) return true;
      if (['false', '0', 'no', 'n', 'inactive', 'ไม่ใช่'].includes(str)) return false;
      return Boolean(val);
    }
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
    case 'none':
    default:
      return val;
  }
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
  config: FieldMapperConfig
): MappedRowResult {
  const payload: Record<string, unknown> = {};
  const validationErrors: string[] = [];
  const includedTargets = config.targetFields.filter((f) => f.included);
  const mappingByTarget = new Map(config.mappings.map((m) => [m.targetPath, m]));

  for (const field of includedTargets) {
    const rule = mappingByTarget.get(field.path);
    let value: unknown = undefined;

    if (rule) {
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
    }

    const isMissingAfterTransform =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0);

    if (field.required && isMissingAfterTransform) {
      validationErrors.push(`Row ${rowIndex + 1}: Missing required field "${field.path}"`);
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
  config: FieldMapperConfig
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
