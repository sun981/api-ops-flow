import { getByPath } from './expression.js';
import type { TargetArrayItemField, TargetField, TargetFieldType } from './types.js';

const READ_ONLY_FIELD_NAMES = new Set([
  'id',
  '_id',
  'uuid',
  'createdat',
  'created_at',
  'updatedat',
  'updated_at',
  'deletedat',
  'deleted_at',
  '__v',
  'createdby',
  'created_by',
  'updatedby',
  'updated_by',
  'lastloginat',
  'last_login_at',
]);

function isLikelyReadOnly(fieldPath: string): boolean {
  const leaf = fieldPath.split('.').pop()?.replace(/\[\d+\]/g, '') ?? fieldPath;
  return READ_ONLY_FIELD_NAMES.has(leaf.toLowerCase());
}

export function detectCandidateDataPaths(sample: unknown): string[] {
  const rankedArrayItemPaths: string[] = [];
  const otherObjectPaths: string[] = [];

  function walk(node: unknown, path: string, depth: number) {
    if (depth > 4 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      if (node.length > 0 && typeof node[0] === 'object' && node[0] !== null && !Array.isArray(node[0])) {
        const itemPath = path === '$' ? '[0]' : `${path}[0]`;
        rankedArrayItemPaths.push(itemPath);
      }
      return;
    }
    if (typeof node === 'object') {
      otherObjectPaths.push(path);
      for (const [key, val] of Object.entries(node)) {
        const childPath = path === '$' ? key : `${path}.${key}`;
        walk(val, childPath, depth + 1);
      }
    }
  }

  walk(sample, '$', 0);

  const unique = new Set<string>([...rankedArrayItemPaths, ...otherObjectPaths]);
  if (unique.size === 0) unique.add('$');
  return Array.from(unique);
}

function inferType(val: unknown): TargetFieldType {
  if (val === null || val === undefined) return 'string';
  if (typeof val === 'string') return 'string';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (Array.isArray(val)) return 'array';
  if (typeof val === 'object') return 'object';
  return 'any';
}

function extractArrayItemSchema(arr: unknown[]): {
  itemType: 'object' | 'primitive';
  itemFields: TargetArrayItemField[];
} {
  const sampleObjects = arr
    .filter(
      (el): el is Record<string, unknown> =>
        el !== null && typeof el === 'object' && !Array.isArray(el)
    )
    .slice(0, 5);

  if (sampleObjects.length > 0) {
    const fieldMap = new Map<string, TargetArrayItemField>();

    const walkItemObj = (obj: Record<string, unknown>, prefix: string, depth: number) => {
      if (depth > 4) return;
      for (const [key, val] of Object.entries(obj)) {
        const relPath = prefix ? `${prefix}.${key}` : key;
        if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
          const childKeys = Object.keys(val as Record<string, unknown>);
          if (childKeys.length > 0) {
            walkItemObj(val as Record<string, unknown>, relPath, depth + 1);
            continue;
          }
        }
        const existing = fieldMap.get(relPath);
        if (!existing) {
          const readOnlyHint = isLikelyReadOnly(relPath);
          fieldMap.set(relPath, {
            path: relPath,
            type: inferType(val),
            required: false,
            included: !readOnlyHint,
            isReadOnlyHint: readOnlyHint,
            isCustom: false,
            sampleValue: val,
          });
        } else if (existing.sampleValue === null || existing.sampleValue === undefined) {
          if (val !== null && val !== undefined) {
            existing.sampleValue = val;
            existing.type = inferType(val);
          }
        }
      }
    };

    for (const obj of sampleObjects) {
      walkItemObj(obj, '', 0);
    }

    return {
      itemType: 'object',
      itemFields: Array.from(fieldMap.values()),
    };
  }

  const hasPrimitive = arr.some(
    (el) => typeof el === 'string' || typeof el === 'number' || typeof el === 'boolean'
  );
  if (hasPrimitive) {
    return { itemType: 'primitive', itemFields: [] };
  }

  return { itemType: 'object', itemFields: [] };
}

export function extractFieldsFromSample(sample: unknown, dataPath = '$'): TargetField[] {
  let target = getByPath(sample, dataPath);
  if (Array.isArray(target) && target.length > 0) {
    target = target[0];
  }
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    return [];
  }

  const fields: TargetField[] = [];

  function walkObj(obj: Record<string, unknown>, prefix: string, depth: number) {
    if (depth > 5) return;
    for (const [key, val] of Object.entries(obj)) {
      const fullPath = prefix ? `${prefix}.${key}` : key;
      if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        const childKeys = Object.keys(val as Record<string, unknown>);
        if (childKeys.length > 0) {
          walkObj(val as Record<string, unknown>, fullPath, depth + 1);
        } else {
          const readOnlyHint = isLikelyReadOnly(fullPath);
          fields.push({
            path: fullPath,
            type: 'object',
            required: false,
            included: !readOnlyHint,
            isReadOnlyHint: readOnlyHint,
            isCustom: false,
            sampleValue: val,
          });
        }
      } else if (Array.isArray(val)) {
        const readOnlyHint = isLikelyReadOnly(fullPath);
        const { itemType, itemFields } = extractArrayItemSchema(val);
        fields.push({
          path: fullPath,
          type: 'array',
          required: false,
          included: !readOnlyHint,
          isReadOnlyHint: readOnlyHint,
          isCustom: false,
          sampleValue: val,
          itemType,
          itemFields,
        });
      } else {
        const readOnlyHint = isLikelyReadOnly(fullPath);
        fields.push({
          path: fullPath,
          type: inferType(val),
          required: false,
          included: !readOnlyHint,
          isReadOnlyHint: readOnlyHint,
          isCustom: false,
          sampleValue: val,
        });
      }
    }
  }

  walkObj(target as Record<string, unknown>, '', 0);
  return fields;
}

export function extractFieldsFromJsonSample(
  rawJson: string,
  requestedDataPath?: string
): {
  sampleResponse: unknown;
  candidatePaths: string[];
  dataPath: string;
  targetFields: TargetField[];
} {
  const parsed = JSON.parse(rawJson) as unknown;
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Sample JSON must be an object or an array of objects');
  }

  const candidatePaths = detectCandidateDataPaths(parsed);
  // If user pasted a direct payload object like { referenceId, title, recipients: [...] },
  // prefer '$' over picking a nested array like 'recipients[0]' unless the root is an array or wrapper!
  let dataPath = requestedDataPath;
  if (!dataPath) {
    if (Array.isArray(parsed)) {
      dataPath = candidatePaths[0] ?? '$';
    } else {
      const rootKeys = Object.keys(parsed as Record<string, unknown>);
      const looksLikeEnvelope =
        rootKeys.length <= 4 &&
        rootKeys.some((k) => ['data', 'items', 'results', 'records'].includes(k.toLowerCase())) &&
        candidatePaths.some((p) => p !== '$' && p.endsWith('[0]'));
      dataPath = looksLikeEnvelope ? candidatePaths[0] : '$';
    }
  }

  const targetFields = extractFieldsFromSample(parsed, dataPath);
  return {
    sampleResponse: parsed,
    candidatePaths,
    dataPath,
    targetFields,
  };
}
