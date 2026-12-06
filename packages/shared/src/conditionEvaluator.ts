import { resolveTemplatePreservingType } from './expression.js';
import { compareConditionValues } from './codeSdk/core/compare.js';
import type { ConditionRule, IfConditionConfig, SwitchConfig } from './types.js';

export { compareConditionValues };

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
