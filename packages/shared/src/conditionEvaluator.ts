import { resolveTemplatePreservingType } from './expression.js';
import type { ConditionOperator, ConditionRule, IfConditionConfig, SwitchConfig } from './types.js';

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
    case 'gt':
      return Number(leftVal) > Number(rightVal);
    case 'gte':
      return Number(leftVal) >= Number(rightVal);
    case 'lt':
      return Number(leftVal) < Number(rightVal);
    case 'lte':
      return Number(leftVal) <= Number(rightVal);
    case 'contains':
      return String(leftVal ?? '')
        .toLowerCase()
        .includes(String(rightVal ?? '').toLowerCase());
    case 'not_contains':
      return !String(leftVal ?? '')
        .toLowerCase()
        .includes(String(rightVal ?? '').toLowerCase());
    case 'in_range': {
      const num = Number(leftVal);
      if (Number.isNaN(num)) return false;
      const parts = String(rightVal)
        .split(/\.\.|-|,/)
        .map((p) => Number(p.trim()));
      if (parts.length !== 2 || parts.some(Number.isNaN)) return false;
      return num >= parts[0] && num <= parts[1];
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
