import { describe, expect, it } from 'vitest';
import {
  analyzeUpstreamContext,
  applyFieldMappings,
  applyMultiTableFieldMappings,
  compareConditionValues,
  deriveFlowOutput,
  describeExpressionReferences,
  getByPath,
  getNextNodeNumber,
  parseDelimitedText,
  parseDevToolsSnippet,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveNodeNumbers,
  resolveTemplatePreservingType,
  resolveTemplateString,
  splitTemplateSegments,
  validateWorkflowGraph,
} from './index.js';

describe('Issue #6 regressions — @api-ops/shared', () => {
  it('Item 7: resolves mixed quoted "{{a}}" and unquoted {{b}} JSON templates without double-quoting', () => {
    const ctx = {
      input: {
        email: 'alice@corp.th',
        age: 30,
        active: true,
        name: 'Alice "A"\nLead',
        nested: { dept: 'OPS' },
      },
    };
    const raw = `{
      "email": "{{input.email}}",
      "age": {{input.age}},
      "active": {{input.active}},
      "greeting": "Hi {{input.name}}",
      "meta": {{input.nested}},
      "fallback": "{{input.missing | default('}')}}",
      "missingUnquoted": {{input.missing}}
    }`;

    const resolved = resolveJsonTemplate(raw, ctx);
    expect(resolved).toEqual({
      email: 'alice@corp.th',
      age: 30,
      active: true,
      greeting: 'Hi Alice "A"\nLead',
      meta: { dept: 'OPS' },
      fallback: '}',
      missingUnquoted: null,
    });
  });

  it('Item 8: deriveFlowOutput unwraps set_fields so {{input}} never carries junk item/items/rows keys', () => {
    const cleanRecord = { email: 'clean@corp.th', tag: 'VIP' };
    const topSetFieldsOutput = {
      ...cleanRecord,
      item: cleanRecord,
      items: [cleanRecord],
      rows: [cleanRecord],
    };

    expect(deriveFlowOutput('set_fields', topSetFieldsOutput, { insideLoop: false })).toEqual({
      email: 'clean@corp.th',
      tag: 'VIP',
    });
    expect(deriveFlowOutput('set_fields', cleanRecord, { insideLoop: false })).toEqual({
      email: 'clean@corp.th',
      tag: 'VIP',
    });
  });

  it('Item 9: resolveNodeNumbers preserves persisted nodeNumber across layout moves and node insertions', () => {
    const initialNodes = [
      { id: 'n_a', type: 'manual_form', nodeNumber: 1, position: { x: 0, y: 0 } },
      { id: 'n_b', type: 'http_request', nodeNumber: 2, position: { x: 200, y: 0 } },
      { id: 'n_c', type: 'http_request', nodeNumber: 3, position: { x: 400, y: 0 } },
    ];
    const initialEdges = [
      { source: 'n_a', target: 'n_b' },
      { source: 'n_b', target: 'n_c' },
    ];
    expect(resolveNodeNumbers(initialNodes, initialEdges)).toEqual({
      n_a: 1,
      n_b: 2,
      n_c: 3,
    });

    // Dragging nodes to reverse x/y positions must NOT change #1/#2/#3!
    const movedNodes = [
      { id: 'n_a', type: 'manual_form', nodeNumber: 1, position: { x: 800, y: 400 } },
      { id: 'n_b', type: 'http_request', nodeNumber: 2, position: { x: 100, y: 900 } },
      { id: 'n_c', type: 'http_request', nodeNumber: 3, position: { x: 50, y: 10 } },
    ];
    expect(resolveNodeNumbers(movedNodes, initialEdges)).toEqual({
      n_a: 1,
      n_b: 2,
      n_c: 3,
    });

    // Inserting a new node between #1 and #2 assigns #4 without shifting #2 or #3!
    const insertedNodes = [
      ...initialNodes,
      { id: 'n_mid', type: 'set_fields', position: { x: 100, y: 0 } },
    ];
    const insertedEdges = [
      { source: 'n_a', target: 'n_mid' },
      { source: 'n_mid', target: 'n_b' },
      { source: 'n_b', target: 'n_c' },
    ];
    expect(resolveNodeNumbers(insertedNodes, insertedEdges)).toEqual({
      n_a: 1,
      n_b: 2,
      n_c: 3,
      n_mid: 4,
    });

    // Deleting #2 keeps #1 and #3 intact, and getNextNodeNumber allocates #4 (never colliding with #3)
    const afterDelete = initialNodes.filter((n) => n.id !== 'n_b');
    expect(resolveNodeNumbers(afterDelete, [{ source: 'n_a', target: 'n_c' }])).toEqual({
      n_a: 1,
      n_c: 3,
    });
    expect(getNextNodeNumber(afterDelete)).toBe(4);
  });

  it('Item 10: duplicate labels resolve to nearest upstream in preview & validator without false broken_variable, and emit duplicate_label warning', () => {
    // Sibling branch node appears FIRST in nodes array, sharing label "HTTP Request 2" with upstream node
    const nodes = [
      {
        id: 'http_sibling',
        type: 'http_request' as const,
        label: 'HTTP Request 2',
        position: { x: 0, y: 200 },
        config: { method: 'GET', path: '/sibling', connectionId: 'c1' },
      },
      {
        id: 'http_upstream',
        type: 'http_request' as const,
        label: 'HTTP Request 2',
        position: { x: 0, y: 0 },
        config: { method: 'GET', path: '/upstream', connectionId: 'c1' },
      },
      {
        id: 'http_consumer',
        type: 'http_request' as const,
        label: 'Consumer',
        position: { x: 300, y: 0 },
        config: {
          method: 'POST',
          path: '/target/{{$("HTTP Request 2").body.id}}',
          connectionId: 'c1',
          bodyMode: 'none',
        },
      },
    ];
    const edges = [{ source: 'http_upstream', target: 'http_consumer' }];

    const analysis = analyzeUpstreamContext(nodes, edges, 'http_consumer', {
      http_sibling: { body: { id: 'wrong_sibling' } },
      http_upstream: { body: { id: 'right_upstream' } },
    });

    const refs = describeExpressionReferences('/target/{{$("HTTP Request 2").body.id}}', analysis);
    expect(refs).toHaveLength(1);
    expect(refs[0].isUnknownNode).toBe(false);
    expect(refs[0].sourceNodeId).toBe('http_upstream');
    expect(refs[0].resolvedValue).toBe('right_upstream');

    const issues = validateWorkflowGraph(nodes, edges, { connectionIds: new Set(['c1']) });
    expect(issues.some((i) => i.code === 'broken_variable')).toBe(false);
    expect(issues.filter((i) => i.code === 'duplicate_label').length).toBe(2);
  });

  it('Item 11: validateWorkflowGraph flags unsupported node types in loop body and composite subgraphs', () => {
    const loopGraphNodes = [
      { id: 'ex1', type: 'excel_input' as const, label: 'Excel', config: {} },
      { id: 'lp1', type: 'loop' as const, label: 'Loop', config: {} },
      { id: 'exp_bad', type: 'export_excel' as const, label: 'Bad Export', config: {} },
    ];
    const loopGraphEdges = [
      { source: 'ex1', target: 'lp1' },
      { source: 'lp1', sourceHandle: 'item', target: 'exp_bad' },
    ];
    const loopIssues = validateWorkflowGraph(loopGraphNodes, loopGraphEdges);
    expect(
      loopIssues.some((i) => i.nodeId === 'exp_bad' && i.code === 'unsupported_node_context')
    ).toBe(true);

    const compNodes = [
      { id: 'cin', type: 'component_input' as const, label: 'In', config: {} },
      { id: 'lp_bad', type: 'loop' as const, label: 'Nested Loop', config: {} },
      { id: 'cout', type: 'component_output' as const, label: 'Out', config: {} },
    ];
    const compEdges = [
      { source: 'cin', target: 'lp_bad' },
      { source: 'lp_bad', sourceHandle: 'done', target: 'cout' },
    ];
    const compIssues = validateWorkflowGraph(compNodes, compEdges);
    expect(
      compIssues.some((i) => i.nodeId === 'lp_bad' && i.code === 'unsupported_node_context')
    ).toBe(true);
  });

  it('Tier 3 #1: bool cast in expression pipe and field mapper treats off/f/-/N/A as false', () => {
    for (const falsy of ['off', 'f', '-', 'false', '0', 'no', 'n', 'inactive', 'disabled', 'N/A', '']) {
      expect(resolveTemplatePreservingType('{{input.v | bool}}', { input: { v: falsy } })).toBe(false);
    }
    for (const truthy of ['true', '1', 'yes', 'y', 'on', 'active', 'ใช่']) {
      expect(resolveTemplatePreservingType('{{input.v | bool}}', { input: { v: truthy } })).toBe(true);
    }

    const mapped = applyFieldMappings(
      [{ flag: 'off' }, { flag: 'f' }, { flag: '-' }, { flag: 'active' }],
      {
        targetFields: [
          { path: 'flag', type: 'boolean', required: false, included: true, isReadOnlyHint: false },
        ],
        mappings: [
          {
            targetPath: 'flag',
            sourceMode: 'column',
            sourceColumn: 'flag',
            transforms: { trim: true, caseMode: 'none', castType: 'boolean' },
          },
        ],
      }
    );
    expect(mapped.items.map((x) => x.flag)).toEqual([false, false, false, true]);
  });

  it('Tier 3 #2 & #3: in_range supports negative bounds and gt/lt reject empty/null while stripping commas', () => {
    // Negative ranges across .., -, and ,
    expect(compareConditionValues(0, 'in_range', '-5..5')).toBe(true);
    expect(compareConditionValues(-5, 'in_range', '-5..5')).toBe(true);
    expect(compareConditionValues(-6, 'in_range', '-5..5')).toBe(false);
    expect(compareConditionValues(-3, 'in_range', '-10..-1')).toBe(true);
    expect(compareConditionValues(0, 'in_range', '-5-5')).toBe(true);
    expect(compareConditionValues(-3, 'in_range', '-10--1')).toBe(true);
    expect(compareConditionValues(0, 'in_range', '-5, 5')).toBe(true);
    // Standalone negative number must NOT be misparsed as [0, 5]
    expect(compareConditionValues(3, 'in_range', '-5')).toBe(false);

    // gt/gte/lt/lte reject empty/null and strip commas
    expect(compareConditionValues('', 'lt', 5)).toBe(false);
    expect(compareConditionValues('   ', 'lt', 5)).toBe(false);
    expect(compareConditionValues(null, 'lt', 5)).toBe(false);
    expect(compareConditionValues('', 'lte', 0)).toBe(false);
    expect(compareConditionValues('', 'in_range', '0..10')).toBe(false);
    expect(compareConditionValues('1,000', 'gt', 500)).toBe(true);
    expect(compareConditionValues('1,000', 'lt', '2,000')).toBe(true);
  });

  it('Tier 3 #4: field mapper number cast records validation errors for non-numeric strings', () => {
    const flat = applyFieldMappings([{ amount: 'not-a-number' }, { amount: '1,250.5' }], {
      targetFields: [
        { path: 'amount', type: 'number', required: false, included: true, isReadOnlyHint: false },
      ],
      mappings: [
        {
          targetPath: 'amount',
          sourceMode: 'column',
          sourceColumn: 'amount',
          transforms: { trim: true, caseMode: 'none', castType: 'number' },
        },
      ],
    });
    expect(flat.validationErrors).toHaveLength(1);
    expect(flat.validationErrors[0]).toContain('expects a number');
    expect(flat.items[1].amount).toBe(1250.5);

    const multi = applyMultiTableFieldMappings(
      {
        p: {
          portId: 'p',
          label: 'Orders',
          columns: ['ref'],
          rows: [{ ref: 'R1' }],
        },
        c: {
          portId: 'c',
          label: 'Lines',
          columns: ['ref', 'qty'],
          rows: [{ ref: 'R1', qty: 'bad_qty' }],
        },
      },
      {
        primaryPortId: 'p',
        primaryKeyColumn: 'ref',
        targetFields: [
          { path: 'ref', type: 'string', required: true, included: true, isReadOnlyHint: false },
          { path: 'lines', type: 'array', required: false, included: true, isReadOnlyHint: false },
        ],
        mappings: [{ targetPath: 'ref', sourceMode: 'column', sourceColumn: 'ref' }],
        arrayMappings: [
          {
            id: 'am1',
            targetPath: 'lines',
            childPortId: 'c',
            childKeyColumn: 'ref',
            itemMode: 'object',
            emptyBehavior: 'empty_array',
            filters: [],
            itemMappings: [
              {
                targetPath: 'qty',
                sourceMode: 'column',
                sourceColumn: 'qty',
                transforms: { trim: true, caseMode: 'none', castType: 'number' },
              },
            ],
          },
        ],
      }
    );
    expect(multi.validationErrors.some((e) => e.includes('expects a number'))).toBe(true);
  });

  it('Tier 3 #5: date pipe formats deterministically in UTC by default and supports explicit timezone', () => {
    const ctx = { input: { ts: '2026-06-15T18:00:00Z' } };
    expect(resolveTemplateString('{{input.ts | date("YYYY-MM-DD HH:mm")}}', ctx)).toBe(
      '2026-06-15 18:00'
    );
    expect(resolveTemplateString('{{input.ts | date("YYYY-MM-DD HH:mm", "+07:00")}}', ctx)).toBe(
      '2026-06-16 01:00'
    );
    expect(resolveTemplateString('{{input.ts | date("YYYY-MM-DD HH:mm", "Asia/Bangkok")}}', ctx)).toBe(
      '2026-06-16 01:00'
    );
  });

  it('Tier 3 #6: unescapeCmdCurl handles Chrome Copy as cURL (cmd) carets before \\ [ ] @', () => {
    const chromeCmd = [
      'curl ^"https://api.example.com/v1/orders^" ^',
      '  -H ^"content-type: application/json^" ^',
      '  --data-raw ^"^{^\\^"status^\\^":^\\^"PAID^\\^",^\\^"items^\\^":^[1,2^],^\\^"email^\\^":^\\^"a^@b.com^\\^",^\\^"note^\\^":^\\^"x^^y^\\^"^}^"',
    ].join('\r\n');

    const parsed = parseDevToolsSnippet(chromeCmd);
    expect(parsed.detectedFormat).toBe('curl_cmd');
    expect(parsed.warnings).toEqual([]);
    expect(JSON.parse(parsed.requestSampleJson)).toEqual({
      status: 'PAID',
      items: [1, 2],
      email: 'a@b.com',
      note: 'x^y',
    });
  });

  it('Tier 3 #7: template scanner handles } and }} inside quoted pipe arguments', () => {
    const ctx = { input: { x: '' } };
    expect(resolveTemplateString('{{input.x | default("}")}}', ctx)).toBe('}');
    expect(resolveTemplateString('{{input.x | default("{}")}}', ctx)).toBe('{}');
    expect(resolveTemplateString('{{input.x | default("}}")}}', ctx)).toBe('}}');
    expect(resolveTemplatePreservingType('{{input.x | default("}")}}', ctx)).toBe('}');
    expect(resolveExpressionValue('{{input.x | default("}")}}', ctx)).toBe('}');
    const segs = splitTemplateSegments('pre {{input.x | default("}")}} post');
    expect(segs).toHaveLength(3);
    expect(segs[1]).toMatchObject({ type: 'expr', raw: 'input.x | default("}")' });
  });

  it('Tier 3 #8: getByPath blocks inherited prototype properties and supports string.length', () => {
    expect(getByPath({ x: {} }, 'x.toString')).toBeUndefined();
    expect(getByPath({ x: {} }, 'x.valueOf')).toBeUndefined();
    expect(getByPath({ arr: [1, 2] }, 'arr.push')).toBeUndefined();
    expect(getByPath({ str: 'hello' }, 'str.length')).toBe(5);
    expect(getByPath({ arr: [1, 2, 3] }, 'arr.length')).toBe(3);
    expect(resolveTemplateString('{{x.toString}}', { x: {} })).toBe('');
    expect(resolveTemplateString('{{str.length}}', { str: 'hello' })).toBe('5');
  });

  it('Tier 3 #9: parseDelimitedText preserves __proto__ header as an own enumerable property safely', () => {
    const parsed = parseDelimitedText('__proto__,name\nfoo,Alice\n');
    expect(parsed.columns).toEqual(['__proto__', 'name']);
    expect(parsed.rows).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(parsed.rows[0], '__proto__')).toBe(true);
    expect(parsed.rows[0]['__proto__']).toBe('foo');
    expect(parsed.rows[0].name).toBe('Alice');
    expect(Object.getPrototypeOf(parsed.rows[0])).toBe(Object.prototype);
  });
});
