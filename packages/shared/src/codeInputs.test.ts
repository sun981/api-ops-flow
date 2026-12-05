import { describe, expect, it } from 'vitest';
import {
  CodeNodeConfigSchema,
  computeWorkflowChangeDiff,
  DEFAULT_JS_ALL_ITEMS_CODE,
  DEFAULT_JS_CODE,
  DEFAULT_PY_CODE,
  formatCodeInputAccessor,
  isDefaultCodeTemplate,
  isLegacyPerItemCodeConfig,
  parseCodePreviewSampleValue,
  resolveCodeInputs,
  type WorkflowGraph,
} from './index.js';

describe('Kissflow-style Code node inputs helpers', () => {
  it('resolves explicit inputs preserving types and leading-zero string IDs', () => {
    const context = {
      loop: {
        item: {
          id: '00127',
          name: 'Ada',
          amount: 1200,
        },
      },
      excel_1: {
        rows: [
          { id: '00127', name: 'Ada' },
          { id: '00128', name: 'Grace' },
          { id: '00129', name: 'Linus' },
          { id: '00130', name: 'Margaret' },
        ],
      },
    };

    const res = resolveCodeInputs(
      [
        { name: 'id', value: '{{loop.item.id}}' },
        { name: 'name', value: '{{loop.item.name}}' },
        { name: 'amount', value: '{{loop.item.amount}}' },
        { name: 'rows', value: '{{excel_1.rows}}' },
        { name: 'literalId', value: '00999' },
        { name: 'literalJson', value: '[{"k":"v"}]' },
      ],
      context,
      { arrayItemLimit: 2 }
    );

    expect(res.inputs.id).toBe('00127');
    expect(typeof res.inputs.id).toBe('string');
    expect(res.inputs.name).toBe('Ada');
    expect(res.inputs.amount).toBe(1200);
    expect(res.inputs.literalId).toBe('00999');
    expect(typeof res.inputs.literalId).toBe('string');
    expect(res.inputs.literalJson).toEqual([{ k: 'v' }]);
    expect(res.inputs.rows).toEqual([
      { id: '00127', name: 'Ada' },
      { id: '00128', name: 'Grace' },
    ]);
    const rowsEntry = res.entries.find((e) => e.name === 'rows');
    expect(rowsEntry?.truncatedFrom).toBe(4);
    expect(res.duplicateNames).toEqual([]);
  });

  it('returns empty inputs object with no upstream fallback when bindings are empty', () => {
    const res = resolveCodeInputs([], {
      input: { id: '00127', name: 'Ada' },
      excel_1: { rows: [{ id: '00127' }] },
    });
    expect(res.inputs).toEqual({});
    expect(res.entries).toEqual([]);
  });

  it('tracks duplicate binding names cleanly', () => {
    const res = resolveCodeInputs(
      [
        { name: 'id', value: '001' },
        { name: 'id', value: '002' },
      ],
      {}
    );
    expect(res.inputs.id).toBe('002');
    expect(res.duplicateNames).toEqual(['id']);
  });

  it('parses preview sample values without corrupting leading-zero string IDs', () => {
    expect(parseCodePreviewSampleValue('00127')).toEqual({ value: '00127', valueType: 'string' });
    expect(parseCodePreviewSampleValue('"00127"')).toEqual({ value: '00127', valueType: 'string' });
    expect(parseCodePreviewSampleValue('34.5')).toEqual({ value: 34.5, valueType: 'number' });
    expect(parseCodePreviewSampleValue('true')).toEqual({ value: true, valueType: 'boolean' });
    expect(parseCodePreviewSampleValue('null')).toEqual({ value: null, valueType: 'null' });
    expect(parseCodePreviewSampleValue('{"id":"00127","name":"Ada"}')).toEqual({
      value: { id: '00127', name: 'Ada' },
      valueType: 'object',
    });
    const bad = parseCodePreviewSampleValue('{bad json');
    expect(bad.error).toBeTruthy();
  });

  it('detects legacy per_item mode only when no explicit inputs exist', () => {
    expect(isLegacyPerItemCodeConfig({ mode: 'per_item', inputs: [] })).toBe(true);
    expect(isLegacyPerItemCodeConfig({ mode: 'per_item' })).toBe(true);
    expect(
      isLegacyPerItemCodeConfig({
        mode: 'per_item',
        inputs: [{ name: 'id', value: '{{loop.item.id}}' }],
      })
    ).toBe(false);
    expect(isLegacyPerItemCodeConfig({ mode: 'all_items', inputs: [] })).toBe(false);
  });

  it('formats JS and Python accessors safely and detects default code templates', () => {
    expect(formatCodeInputAccessor('customerId', 'javascript')).toBe('inputs.customerId');
    expect(formatCodeInputAccessor('full name', 'javascript')).toBe('inputs["full name"]');
    expect(formatCodeInputAccessor('customerId', 'python')).toBe('inputs.get("customerId")');

    expect(isDefaultCodeTemplate(DEFAULT_JS_CODE)).toBe(true);
    expect(isDefaultCodeTemplate(DEFAULT_PY_CODE)).toBe(true);
    expect(isDefaultCodeTemplate(DEFAULT_JS_ALL_ITEMS_CODE)).toBe(true);
    expect(isDefaultCodeTemplate('return { custom: inputs.id };')).toBe(false);
  });

  it('defaults new CodeNodeConfig to Kissflow inputs array and DEFAULT_JS_CODE', () => {
    const cfg = CodeNodeConfigSchema.parse({});
    expect(cfg.inputs).toEqual([]);
    expect(cfg.language).toBe('javascript');
    expect(cfg.code).toBe(DEFAULT_JS_CODE);
  });

  it('diffs Code node inputs bindings cleanly in computeWorkflowDiff', () => {
    const baseGraph: WorkflowGraph = {
      nodes: [
        {
          id: 'code_1',
          type: 'code',
          position: { x: 0, y: 0 },
          data: {
            label: 'Map User',
            config: {
              language: 'javascript',
              inputs: [{ name: 'id', value: '{{loop.item.id}}' }],
              code: 'return { id: inputs.id };',
            },
          },
        },
      ],
      edges: [],
    };
    const draftGraph: WorkflowGraph = {
      nodes: [
        {
          id: 'code_1',
          type: 'code',
          position: { x: 0, y: 0 },
          data: {
            label: 'Map User',
            config: {
              language: 'javascript',
              inputs: [
                { name: 'id', value: '{{loop.item.emp_id}}' },
                { name: 'name', value: '{{loop.item.full_name}}' },
              ],
              code: 'return { id: inputs.id, name: inputs.name };',
            },
          },
        },
      ],
      edges: [],
    };

    const diff = computeWorkflowChangeDiff(
      { name: 'WF', description: '', defaultEnv: 'DEV', graph: baseGraph },
      { name: 'WF', description: '', defaultEnv: 'DEV', graph: draftGraph }
    );
    const codeDiff = diff.nodeDiffs.find((n) => n.id === 'code_1');
    expect(codeDiff).toBeDefined();
    expect(codeDiff?.fieldDiffs.some((f) => f.path === 'inputs.id' && f.after === '{{loop.item.emp_id}}')).toBe(true);
    expect(codeDiff?.fieldDiffs.some((f) => f.path === 'inputs.name' && f.after === '{{loop.item.full_name}}')).toBe(true);
  });
});
