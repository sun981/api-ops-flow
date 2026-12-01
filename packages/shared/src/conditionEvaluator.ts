import { resolveTemplatePreservingType } from './expression.js';
import type { ConditionOperator, ConditionRule, IfConditionConfig, SwitchConfig } from './types.js';

/**
 * Parses numeric condition operands consistently with the `| number` pipe:
 * - Rejects `null`, `undefined`, booleans, empty/whitespace strings (never coerces `""` or `null` to `0`).
 * - Strips thousands commas (e.g. `"1,000"` -> `1000`).
 */
function parseNumericOperand(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'object') return null;
  const cleaned = String(val).replace(/,/g, '').trim();
  if (cleaned === '') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parses inclusive range bounds supporting negative numbers across `..`, `,`, and `-` separators:
 * - `-5..5`, `-10..-1`, `200..299`, `-1,000..1,000`
 * - `-5, 5`, `200,299`
 * - `-5-5`, `-10--1`, `200-299`
 * Never misparses a standalone negative number like `"-5"` as `[0, 5]`.
 */
function parseRangeBounds(rightVal: unknown): [number, number] | null {
  if (rightVal === null || rightVal === undefined) return null;
  const raw = String(rightVal).trim();
  if (!raw) return null;

  // 1. Explicit `..` range (handles negatives and commas unambiguously)
  if (raw.includes('..')) {
    const parts = raw.split('..');
    if (parts.length !== 2) return null;
    const lo = parseNumericOperand(parts[0]);
    const hi = parseNumericOperand(parts[1]);
    return lo !== null && hi !== null ? [lo, hi] : null;
  }

  // 2. Comma-separated plain numbers (e.g. `-5, 5`, `200,299`)
  const commaMatch = /^\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*$/.exec(raw);
  if (commaMatch) {
    const lo = parseNumericOperand(commaMatch[1]);
    const hi = parseNumericOperand(commaMatch[2]);
    return lo !== null && hi !== null ? [lo, hi] : null;
  }

  // 3. Hyphen-separated range (unary sign allowed on both bounds, e.g. `-5-5`, `-10--1`, `200-299`)
  const dashMatch =
    /^\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*-\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*$/.exec(raw);
  if (dashMatch) {
    const lo = parseNumericOperand(dashMatch[1]);
    const hi = parseNumericOperand(dashMatch[2]);
    return lo !== null && hi !== null ? [lo, hi] : null;
  }

  return null;
}

export function compareConditionValues(
  leftVal: unknown,
  operator: ConditionOperator,
  rightVal: unknown
): boolean {
  switch (operator) {
    case 'is_empty':
      return (
        leftVal === undefined ||
        leftVal === null ||
        String(leftVal).trim() === '' ||
        (Array.isArray(leftVal) && leftVal.length === 0)
      );
    case 'is_not_empty':
      return !(
        leftVal === undefined ||
        leftVal === null ||
        String(leftVal).trim() === '' ||
        (Array.isArray(leftVal) && leftVal.length === 0)
      );
    case 'eq':
      return String(leftVal ?? '') === String(rightVal ?? '');
    case 'neq':
      return String(leftVal ?? '') !== String(rightVal ?? '');
    case 'gt': {
      const l = parseNumericOperand(leftVal);
      const r = parseNumericOperand(rightVal);
      return l !== null && r !== null && l > r;
    }
    case 'gte': {
      const l = parseNumericOperand(leftVal);
      const r = parseNumericOperand(rightVal);
      return l !== null && r !== null && l >= r;
    }
    case 'lt': {
      const l = parseNumericOperand(leftVal);
      const r = parseNumericOperand(rightVal);
      return l !== null && r !== null && l < r;
    }
    case 'lte': {
      const l = parseNumericOperand(leftVal);
      const r = parseNumericOperand(rightVal);
      return l !== null && r !== null && l <= r;
    }
    case 'contains':
      return String(leftVal ?? '')
        .toLowerCase()
        .includes(String(rightVal ?? '').toLowerCase());
    case 'not_contains':
      return !String(leftVal ?? '')
        .toLowerCase()
        .includes(String(rightVal ?? '').toLowerCase());
    case 'in_range': {
      const num = parseNumericOperand(leftVal);
      if (num === null) return false;
      const bounds = parseRangeBounds(rightVal);
      if (!bounds) return false;
      return num >= bounds[0] && num <= bounds[1];
    }
    default:
      return false;
  }
}

function evaluateSingleRule(rule: ConditionRule, context: Record<string, unknown>): boolean {
  const leftVal = resolveTemplatePreservingType(rule.left, context);
  const rightRaw = rule.right ?? '';
  const rightVal = rightRaw.includes('{{')
    ? resolveTemplatePreservingType(rightRaw, context)
    : rightRaw;
  return compareConditionValues(leftVal, rule.operator, rightVal);
}

export function evaluateIfCondition(
  config: IfConditionConfig,
  context: Record<string, unknown>
): boolean {
  if (!config.conditions || config.conditions.length === 0) return true;
  if (config.combinator === 'OR') {
    return config.conditions.some((rule) => evaluateSingleRule(rule, context));
  }
  return config.conditions.every((rule) => evaluateSingleRule(rule, context));
}

export function evaluateSwitchNode(
  config: SwitchConfig,
  context: Record<string, unknown>
): { matchedHandle: string; matchedLabel: string; evaluatedValue: unknown } {
  const evaluatedValue = resolveTemplatePreservingType(config.valueExpression, context);
  for (const c of config.cases ?? []) {
    const rightVal = c.value.includes('{{')
      ? resolveTemplatePreservingType(c.value, context)
      : c.value;
    if (compareConditionValues(evaluatedValue, c.operator, rightVal)) {
      return {
        matchedHandle: c.id,
        matchedLabel: c.label || c.id,
        evaluatedValue,
      };
    }
  }
  return {
    matchedHandle: 'default',
    matchedLabel: 'Default',
    evaluatedValue,
  };
}
