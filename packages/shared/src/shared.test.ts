import { describe, expect, it } from 'vitest';
import {
  analyzeLoopScopes,
  analyzeUpstreamContext,
  applyFieldMappings,
  autoMatchColumns,
  deduplicateColumnNames,
  deriveFlowOutput,
  describeExpressionReferences,
  detectCandidateDataPaths,
  evaluateIfCondition,
  evaluateSwitchNode,
  extractFieldsFromSample,
  getByPath,
  getNextNodeNumber,
  isMutatingDbOperation,
  isMutatingDbSql,
  parseDelimitedText,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveNodeNumbers,
  resolveTemplatePreservingType,
  resolveTemplateString,
  setByPath,
  splitTemplateSegments,
  validateWorkflowGraph,
} from './index.js';

describe('@api-ops/shared', () => {
  it('detects nested data paths and extracts schema with read-only hints', () => {
    const sample = {
      status: 'ok',
      data: {
        items: [
          {
            id: 'usr_01',
            email: 'alice@example.com',
            profile: { firstName: 'Alice', lastName: 'Wong' },
            roles: ['USER'],
            isActive: true,
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    };

    const candidates = detectCandidateDataPaths(sample);
    expect(candidates[0]).toBe('data.items[0]');

    const fields = extractFieldsFromSample(sample, candidates[0]);
    const idField = fields.find((f) => f.path === 'id');
    const createdField = fields.find((f) => f.path === 'createdAt');
    const firstNameField = fields.find((f) => f.path === 'profile.firstName');

    expect(idField?.isReadOnlyHint).toBe(true);
    expect(idField?.included).toBe(false);
    expect(createdField?.included).toBe(false);
    expect(firstNameField?.included).toBe(true);
    expect(firstNameField?.type).toBe('string');
  });

  it('maps Excel rows into nested JSON with split, lookup, default, and type casts', () => {
    const rows = [
      {
        'ชื่อ-นามสกุล': '  สมชาย ใจดี  ',
        'อีเมล': '  Somchai@Company.COM ',
        'ตำแหน่ง': 'แอดมิน',
        'อายุ': '32',
      },
      {
        'ชื่อ-นามสกุล': 'สุดา สุขใจ',
        'อีเมล': '',
        'ตำแหน่ง': 'ทั่วไป',
        'อายุ': '28',
      },
    ];

    const config = {
      schemaSource: { path: '/api/v1/users', dataPath: 'data.items[0]', candidatePaths: ['data.items[0]'] },
      targetFields: [
        { path: 'email', type: 'string' as const, required: true, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'profile.firstName', type: 'string' as const, required: true, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'profile.lastName', type: 'string' as const, required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'roles', type: 'array' as const, required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'age', type: 'number' as const, required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'isActive', type: 'boolean' as const, required: false, included: true, isReadOnlyHint: false, isCustom: true },
      ],
      mappings: [
        {
          targetPath: 'email',
          sourceMode: 'column' as const,
          sourceColumn: 'อีเมล',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: { trim: true, caseMode: 'lower' as const, castType: 'none' as const, lookupTable: [] },
        },
        {
          targetPath: 'profile.firstName',
          sourceMode: 'split' as const,
          splitColumn: 'ชื่อ-นามสกุล',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: { trim: true, caseMode: 'none' as const, castType: 'none' as const, lookupTable: [] },
        },
        {
          targetPath: 'profile.lastName',
          sourceMode: 'split' as const,
          splitColumn: 'ชื่อ-นามสกุล',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 1,
          transforms: { trim: true, caseMode: 'none' as const, castType: 'none' as const, lookupTable: [] },
        },
        {
          targetPath: 'roles',
          sourceMode: 'column' as const,
          sourceColumn: 'ตำแหน่ง',
          defaultValue: 'ROLE_USER',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: {
            trim: true,
            caseMode: 'none' as const,
            castType: 'array' as const,
            lookupTable: [
              { from: 'แอดมิน', to: 'ROLE_ADMIN' },
              { from: 'ทั่วไป', to: 'ROLE_USER' },
            ],
          },
        },
        {
          targetPath: 'age',
          sourceMode: 'column' as const,
          sourceColumn: 'อายุ',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: { trim: true, caseMode: 'none' as const, castType: 'number' as const, lookupTable: [] },
        },
        {
          targetPath: 'isActive',
          sourceMode: 'static' as const,
          staticValue: 'true',
          concatColumns: [],
          concatSeparator: ' ',
          splitDelimiter: ' ',
          splitIndex: 0,
          transforms: { trim: true, caseMode: 'none' as const, castType: 'boolean' as const, lookupTable: [] },
        },
      ],
    };

    const out = applyFieldMappings(rows, config);
    expect(out.items[0]).toEqual({
      email: 'somchai@company.com',
      profile: { firstName: 'สมชาย', lastName: 'ใจดี' },
      roles: ['ROLE_ADMIN'],
      age: 32,
      isActive: true,
    });
    expect(out.validationErrors).toHaveLength(1);
    expect(out.validationErrors[0]).toContain('email');
  });

  it('auto-matches Thai and English column names via synonyms', () => {
    const matched = autoMatchColumns(
      ['อีเมล', 'ชื่อจริง', 'นามสกุล', 'แผนก'],
      [
        { path: 'email', type: 'string', required: true, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'profile.firstName', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'profile.lastName', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'departmentCode', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false },
      ]
    );

    expect(matched.find((m) => m.targetPath === 'email')?.sourceColumn).toBe('อีเมล');
    expect(matched.find((m) => m.targetPath === 'profile.firstName')?.sourceColumn).toBe('ชื่อจริง');
    expect(matched.find((m) => m.targetPath === 'departmentCode')?.sourceColumn).toBe('แผนก');
  });

  it('resolves cross-node expressions and evaluates If conditions', () => {
    const ctx = {
      loop: { item: { email: 'a@b.com', role: 'ADMIN' }, index: 0 },
      http_1: { status: 201, body: { data: { id: 'usr_99' } } },
    };

    expect(resolveTemplateString('/api/v1/users/{{http_1.body.data.id}}/roles', ctx)).toBe(
      '/api/v1/users/usr_99/roles'
    );
    expect(resolveJsonTemplate('{"userId":"{{http_1.body.data.id}}","role":"{{loop.item.role}}"}', ctx)).toEqual({
      userId: 'usr_99',
      role: 'ADMIN',
    });
    expect(
      evaluateIfCondition(
        {
          combinator: 'AND',
          conditions: [
            { left: '{{http_1.status}}', operator: 'in_range', right: '200..299' },
            { left: '{{http_1.body.data.id}}', operator: 'is_not_empty', right: '' },
          ],
        },
        ctx
      )
    ).toBe(true);

    const obj: Record<string, unknown> = {};
    setByPath(obj, 'a.b.c', 42);
    expect(getByPath(obj, 'a.b.c')).toBe(42);
  });

  it('analyzes loop scope boundaries (start, body, end, done)', () => {
    const nodes = [
      { id: 'excel', type: 'excel_input', label: 'Excel' },
      { id: 'loop1', type: 'loop', label: 'Batch Loop', config: { concurrency: 4 } },
      { id: 'post1', type: 'http_request', label: 'POST User' },
      { id: 'if1', type: 'if_condition', label: '201?' },
      { id: 'patch1', type: 'http_request', label: 'PATCH User' },
      { id: 'merge1', type: 'merge', label: 'Collect' },
      { id: 'export1', type: 'export_excel', label: 'Export' },
    ];
    const edges = [
      { source: 'excel', target: 'loop1' },
      { source: 'loop1', target: 'post1', sourceHandle: 'item' },
      { source: 'post1', target: 'if1' },
      { source: 'if1', target: 'patch1', sourceHandle: 'true' },
      { source: 'if1', target: 'merge1', sourceHandle: 'false' },
      { source: 'patch1', target: 'merge1' },
      { source: 'loop1', target: 'export1', sourceHandle: 'done' },
    ];

    const scopes = analyzeLoopScopes(nodes, edges);
    expect(scopes).toHaveLength(1);
    expect(scopes[0].loopNodeId).toBe('loop1');
    expect(scopes[0].concurrency).toBe(4);
    expect(scopes[0].startNodeIds).toEqual(['post1']);
    expect(scopes[0].endNodeIds).toEqual(['merge1']);
    expect(scopes[0].bodyNodeIds).toEqual(['post1', 'if1', 'patch1', 'merge1']);
    expect(scopes[0].directBodyNodeIds).toEqual(['post1', 'if1', 'patch1', 'merge1']);
    expect(scopes[0].doneNodeIds).toEqual(['export1']);
    expect(scopes[0].depth).toBe(0);
    expect(scopes[0].parentLoopId).toBeNull();
  });

  it('analyzes nested loops (L0 -> L1) with distinct colors, directBodyNodeIds, and inner Done isolation', () => {
    const nodes = [
      { id: 'gen', type: 'code', label: 'Gen Users' },
      { id: 'loop_outer', type: 'loop', label: 'Outer Users', config: { concurrency: 2 } },
      { id: 'post_u', type: 'http_request', label: 'POST User' },
      { id: 'loop_inner', type: 'loop', label: 'Inner Roles', config: { concurrency: 2 } },
      { id: 'post_r', type: 'http_request', label: 'POST Role' },
      { id: 'patch_u', type: 'http_request', label: 'PATCH Activate' },
      { id: 'merge_u', type: 'merge', label: 'Collect User' },
      { id: 'export_all', type: 'export_excel', label: 'Export All' },
    ];
    const edges = [
      { source: 'gen', target: 'loop_outer' },
      { source: 'loop_outer', target: 'post_u', sourceHandle: 'item' },
      { source: 'post_u', target: 'loop_inner' },
      { source: 'loop_inner', target: 'post_r', sourceHandle: 'item' },
      { source: 'loop_inner', target: 'patch_u', sourceHandle: 'done' },
      { source: 'patch_u', target: 'merge_u' },
      { source: 'loop_outer', target: 'export_all', sourceHandle: 'done' },
    ];

    const scopes = analyzeLoopScopes(nodes, edges);
    expect(scopes).toHaveLength(2);

    const outer = scopes.find((s) => s.loopNodeId === 'loop_outer')!;
    const inner = scopes.find((s) => s.loopNodeId === 'loop_inner')!;

    expect(outer.depth).toBe(0);
    expect(outer.parentLoopId).toBeNull();
    expect(outer.childLoopIds).toEqual(['loop_inner']);
    expect(outer.directBodyNodeIds).toEqual(['post_u', 'loop_inner', 'patch_u', 'merge_u']);
    expect(outer.bodyNodeIds).toContain('post_r');
    expect(outer.startNodeIds).toEqual(['post_u']);
    expect(outer.endNodeIds).toEqual(['merge_u']);
    expect(outer.doneNodeIds).toEqual(['export_all']);

    expect(inner.depth).toBe(1);
    expect(inner.parentLoopId).toBe('loop_outer');
    expect(inner.directBodyNodeIds).toEqual(['post_r']);
    expect(inner.startNodeIds).toEqual(['post_r']);
    expect(inner.endNodeIds).toEqual(['post_r']);
    expect(inner.doneNodeIds).toEqual(['patch_u', 'merge_u']);
    expect(inner.colorIndex).not.toBe(outer.colorIndex);
  });

  it('supports quoted bracket keys and n8n-style $("Node Label") expressions', () => {
    const ctx = {
      excel_1: { rows: [{ 'อีเมล (บริษัท)': 'boss@corp.th', 'user.code': 'EMP-01' }] },
      $node: {
        'Login API': { status: 200, body: { token: 'tok_xyz' } },
      },
    };

    expect(
      resolveTemplateString('Bearer {{$("Login API").body.token}}', ctx)
    ).toBe('Bearer tok_xyz');
    expect(
      resolveTemplateString("Bearer {{$node['Login API'].body.token}}", ctx)
    ).toBe('Bearer tok_xyz');
    expect(
      resolveJsonTemplate(
        '{"email":"{{excel_1.rows[0][\\"อีเมล (บริษัท)\\"]}}","code":"{{excel_1.rows[0][\\"user.code\\"]}}"}',
        ctx
      )
    ).toEqual({
      email: 'boss@corp.th',
      code: 'EMP-01',
    });
  });

  it('analyzes upstream chains A -> B -> C without leaking downstream nodes or fake loop.item', () => {
    const nodes = [
      {
        id: 'form_a',
        type: 'manual_form' as const,
        label: 'Node A (Input)',
        config: {
          mode: 'form',
          fields: [{ name: 'email', label: 'Email', type: 'string', value: 'alice@corp.th' }],
        },
      },
      { id: 'http_b', type: 'http_request' as const, label: 'Node B (Create User)', config: {} },
      { id: 'http_c', type: 'http_request' as const, label: 'Node C (Assign Role)', config: {} },
      { id: 'http_d', type: 'http_request' as const, label: 'Node D (Downstream)', config: {} },
    ];
    const edges = [
      { id: 'e1', source: 'form_a', target: 'http_b' },
      { id: 'e2', source: 'http_b', target: 'http_c' },
      { id: 'e3', source: 'http_c', target: 'http_d' },
    ];
    const liveOutputs = {
      http_b: { ok: true, status: 201, body: { data: { id: 'usr_77' } } },
    };

    const analysis = analyzeUpstreamContext(nodes, edges, 'http_c', liveOutputs);

    // Must NOT include loop group (not inside a loop!) and must NOT include downstream Node D
    expect(analysis.groups.some((g) => g.kind === 'loop')).toBe(false);
    expect(analysis.upstreamNodeIds).toEqual(['http_b', 'form_a']);
    expect(analysis.upstreamNodeIds).not.toContain('http_d');

    // Previous Input should mirror Node B's live output, while Node A is also accessible!
    expect(getByPath(analysis.previewContext, 'input.body.data.id')).toBe('usr_77');
    expect(getByPath(analysis.previewContext, 'http_b.body.data.id')).toBe('usr_77');
    expect(getByPath(analysis.previewContext, 'form_a.email')).toBe('alice@corp.th');
    expect(getByPath(analysis.previewContext, '$("Node B (Create User)").body.data.id')).toBe('usr_77');

    // Expression attribution maps raw node IDs back to readable labels!
    const refs = describeExpressionReferences(
      '/users/{{http_b.body.data.id}}?email={{form_a.email}}',
      analysis
    );
    expect(refs).toHaveLength(2);
    expect(refs[0].sourceLabel).toBe('Node B (Create User)');
    expect(refs[0].resolvedValue).toBe('usr_77');
    expect(refs[0].isUnknownNode).toBe(false);
    expect(refs[1].sourceLabel).toBe('Node A (Input)');
    expect(refs[1].resolvedValue).toBe('alice@corp.th');
  });

  it('passes input through If Condition inside Loop and exposes enclosing loop scope', () => {
    const nodes = [
      {
        id: 'excel_1',
        type: 'excel_input' as const,
        label: 'HR Sheet',
        config: { columns: ['email'], rows: [{ email: 'bob@corp.th' }] },
      },
      { id: 'loop_1', type: 'loop' as const, label: 'Users Loop', config: {} },
      { id: 'http_a', type: 'http_request' as const, label: 'POST User', config: {} },
      { id: 'if_1', type: 'if_condition' as const, label: '201?', config: {} },
      { id: 'http_b', type: 'http_request' as const, label: 'POST Role', config: {} },
    ];
    const edges = [
      { id: 'e1', source: 'excel_1', target: 'loop_1' },
      { id: 'e2', source: 'loop_1', sourceHandle: 'item', target: 'http_a' },
      { id: 'e3', source: 'http_a', target: 'if_1' },
      { id: 'e4', source: 'if_1', sourceHandle: 'true', target: 'http_b' },
    ];
    const liveOutputs = {
      http_a: { ok: true, status: 201, body: { data: { id: 'usr_901' } } },
    };

    const analysis = analyzeUpstreamContext(nodes, edges, 'http_b', liveOutputs);
    expect(analysis.enclosingLoops).toHaveLength(1);
    expect(analysis.groups.some((g) => g.kind === 'loop')).toBe(true);
    // Input transparently passes through `if_1` from `http_a`
    expect(getByPath(analysis.previewContext, 'input.body.data.id')).toBe('usr_901');
    expect(getByPath(analysis.previewContext, 'loop.item.email')).toBe('bob@corp.th');
    expect(getByPath(analysis.previewContext, 'http_a.body.data.id')).toBe('usr_901');
    // Permanent #N node number shorthand also resolves identically!
    expect(getByPath(analysis.previewContext, '#3.body.data.id')).toBe('usr_901');
  });

  it('numbers nodes dynamically in nested-loop execution flow order and renumbers cleanly when a node is deleted', () => {
    const nodes = [
      { id: 'export_all', type: 'export_excel', position: { x: 400, y: 400 } },
      { id: 'gen', type: 'code', position: { x: 0, y: 100 } },
      { id: 'loop_outer', type: 'loop', position: { x: 200, y: 100 } },
      { id: 'post_u', type: 'http_request', position: { x: 400, y: 100 } },
      { id: 'loop_inner', type: 'loop', position: { x: 600, y: 100 } },
      { id: 'post_r', type: 'http_request', position: { x: 800, y: 50 } },
      { id: 'patch_u', type: 'http_request', position: { x: 800, y: 200 } },
      { id: 'merge_u', type: 'merge', position: { x: 1000, y: 200 } },
      { id: 'post_outer', type: 'code', position: { x: 200, y: 400 } },
    ];
    const edges = [
      { source: 'gen', target: 'loop_outer' },
      { source: 'loop_outer', target: 'post_u', sourceHandle: 'item' },
      { source: 'post_u', target: 'loop_inner' },
      { source: 'loop_inner', target: 'post_r', sourceHandle: 'item' },
      { source: 'loop_inner', target: 'patch_u', sourceHandle: 'done' },
      { source: 'patch_u', target: 'merge_u' },
      { source: 'loop_outer', target: 'post_outer', sourceHandle: 'done' },
      { source: 'post_outer', target: 'export_all' },
    ];

    // Full flow order: gen(1) -> outer(2) -> post_u(3) -> inner(4) -> post_r(5) -> patch_u(6) -> merge_u(7) -> post_outer(8) -> export(9)
    expect(resolveNodeNumbers(nodes, edges)).toEqual({
      gen: 1,
      loop_outer: 2,
      post_u: 3,
      loop_inner: 4,
      post_r: 5,
      patch_u: 6,
      merge_u: 7,
      post_outer: 8,
      export_all: 9,
    });

    // After deleting #3 (`post_u`) and rewiring outer -> inner, numbers compact contiguously 1..8!
    const afterDeleteNodes = nodes.filter((n) => n.id !== 'post_u');
    const afterDeleteEdges = [
      { source: 'gen', target: 'loop_outer' },
      { source: 'loop_outer', target: 'loop_inner', sourceHandle: 'item' },
      { source: 'loop_inner', target: 'post_r', sourceHandle: 'item' },
      { source: 'loop_inner', target: 'patch_u', sourceHandle: 'done' },
      { source: 'patch_u', target: 'merge_u' },
      { source: 'loop_outer', target: 'post_outer', sourceHandle: 'done' },
      { source: 'post_outer', target: 'export_all' },
    ];
    expect(resolveNodeNumbers(afterDeleteNodes, afterDeleteEdges)).toEqual({
      gen: 1,
      loop_outer: 2,
      loop_inner: 3,
      post_r: 4,
      patch_u: 5,
      merge_u: 6,
      post_outer: 7,
      export_all: 8,
    });

    expect(getNextNodeNumber(afterDeleteNodes)).toBe(9);

    const segs = splitTemplateSegments('/api/v1/users/{{#2.body.data.id}}/roles?dept={{#1.dept}}');
    expect(segs).toEqual([
      { type: 'text', value: '/api/v1/users/', start: 0, end: 14 },
      { type: 'expr', raw: '#2.body.data.id', expression: '{{#2.body.data.id}}', start: 14, end: 33 },
      { type: 'text', value: '/roles?dept=', start: 33, end: 45 },
      { type: 'expr', raw: '#1.dept', expression: '{{#1.dept}}', start: 45, end: 56 },
    ]);

    const ctx = {
      $node: {
        '#1': { dept: 'IT' },
        '#2': { body: { data: { id: 'usr_55' } } },
      },
    };
    expect(
      resolveTemplateString('/api/v1/users/{{#2.body.data.id}}/roles?dept={{#1.dept}}', ctx)
    ).toBe('/api/v1/users/usr_55/roles?dept=IT');
  });

  it('evaluates expression pipe filters, {{now}}, Switch routing, StickyNote exclusion, and Pre-Flight Graph Validation', () => {
    const ctx = {
      input: {
        email: '  Alice.Wong@CORP.TH  ',
        tags: 'admin,ops,lead',
        emptyField: '',
        amountStr: '42.5',
        createdAt: '2026-06-15T14:30:00Z',
        role: 'ROLE_OPS',
      },
    };

    expect(resolveTemplateString('{{input.email | trim | lower}}', ctx)).toBe('alice.wong@corp.th');
    expect(resolveTemplateString('{{input.email | trim | upper}}', ctx)).toBe('ALICE.WONG@CORP.TH');
    expect(resolveTemplateString('{{input.emptyField | default("N/A")}}', ctx)).toBe('N/A');
    expect(resolveTemplatePreservingType('{{input.amountStr | number}}', ctx)).toBe(42.5);
    expect(resolveExpressionValue('{{input.tags | split(",") | length}}', ctx)).toBe(3);
    expect(resolveExpressionValue('{{input.tags | split(",") | first | upper}}', ctx)).toBe('ADMIN');
    expect(resolveExpressionValue('{{input.tags | split(",") | join(" | ")}}', ctx)).toBe(
      'admin | ops | lead'
    );
    expect(resolveTemplateString('{{input.createdAt | date("YYYY-MM-DD")}}', ctx)).toBe('2026-06-15');
    expect(resolveTemplateString('{{now | date("YYYY")}}', ctx)).toMatch(/^\d{4}$/);

    // Switch multi-branch router
    const swMatched = evaluateSwitchNode(
      {
        valueExpression: '{{input.role}}',
        cases: [
          { id: 'case_1', label: 'Admin', operator: 'eq', value: 'ROLE_ADMIN' },
          { id: 'case_2', label: 'Ops', operator: 'eq', value: 'ROLE_OPS' },
        ],
      },
      ctx
    );
    expect(swMatched.matchedHandle).toBe('case_2');
    expect(swMatched.matchedLabel).toBe('Ops');

    const swFallback = evaluateSwitchNode(
      {
        valueExpression: '{{input.role}}',
        cases: [{ id: 'case_1', label: 'Admin', operator: 'eq', value: 'ROLE_ADMIN' }],
      },
      ctx
    );
    expect(swFallback.matchedHandle).toBe('default');

    // Sticky notes are excluded from #1..#N numbering
    const numbered = resolveNodeNumbers(
      [
        { id: 'note_1', type: 'sticky_note', position: { x: 0, y: 0 } },
        { id: 'form_1', type: 'manual_form', position: { x: 100, y: 0 } },
        { id: 'http_1', type: 'http_request', position: { x: 300, y: 0 } },
      ],
      [{ source: 'form_1', target: 'http_1' }]
    );
    expect(numbered.note_1).toBeUndefined();
    expect(numbered.form_1).toBe(1);
    expect(numbered.http_1).toBe(2);

    // Pre-Flight Graph Validation detects broken variables, missing connection, unbound custom node, empty loop
    const issues = validateWorkflowGraph(
      [
        { id: 'note_1', type: 'sticky_note', label: 'Doc', config: { text: '{{ghost_node.x}}' } },
        {
          id: 'http_bad',
          type: 'http_request',
          label: 'Bad HTTP',
          config: {
            connectionId: 'missing_conn',
            method: 'POST',
            path: '/users/{{non_existent_node.id}}',
            bodyMode: 'none',
          },
        },
        {
          id: 'loop_empty',
          type: 'loop',
          label: 'Empty Loop',
          config: {},
        },
        {
          id: 'cnode_empty',
          type: 'custom_node',
          label: 'Unbound Custom',
          config: { customNodeId: '' },
        },
      ],
      [],
      { connectionIds: new Set(['conn_demo']) }
    );
    const codes = new Set(issues.map((i) => i.code));
    expect(codes.has('missing_connection')).toBe(true);
    expect(codes.has('broken_variable')).toBe(true);
    expect(codes.has('missing_loop_body')).toBe(true);
    expect(codes.has('unbound_custom_node')).toBe(true);
    // Sticky notes must never trigger validation errors
    expect(issues.some((i) => i.nodeId === 'note_1')).toBe(false);
  });

  it('parses RFC 4180 CSV/TSV with multi-line quotes, mid-field quotes, JSON, sep=, and duplicate headers', () => {
    // 1. Multi-line quoted Thai text + blank line inside quotes + commas + escaped quotes + JSON
    const csvMulti = [
      '\uFEFFid,"Customer\nName",address,payload,price',
      '1,"สมชาย, ใจดี","123 ถ.สุขุมวิท\r\n\r\nแขวงคลองเตย, กทม. 10110","{""role"":""Admin"",""note"":""A, B""}","1,250.00"',
      '2,TV 55" Smart,จอ 27" IPS 4K,"  keep spaces  ",15000',
      '3, "Quoted with outer spaces" , "Line 1\rLine 2" ,"""" ,0',
    ].join('\r\n');

    const parsed = parseDelimitedText(csvMulti);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.columns).toEqual(['id', 'Customer Name', 'address', 'payload', 'price']);
    expect(parsed.rows).toHaveLength(3);

    expect(parsed.rows[0]).toEqual({
      id: '1',
      'Customer Name': 'สมชาย, ใจดี',
      address: '123 ถ.สุขุมวิท\n\nแขวงคลองเตย, กทม. 10110',
      payload: '{"role":"Admin","note":"A, B"}',
      price: '1,250.00',
    });

    // Unquoted mid-field quotes must NOT swallow following commas or columns
    expect(parsed.rows[1]).toEqual({
      id: '2',
      'Customer Name': 'TV 55" Smart',
      address: 'จอ 27" IPS 4K',
      payload: '  keep spaces  ',
      price: '15000',
    });

    // Spaces outside quotes are stripped; standalone \r inside quotes normalized to \n; """" -> "
    expect(parsed.rows[2]).toEqual({
      id: '3',
      'Customer Name': 'Quoted with outer spaces',
      address: 'Line 1\nLine 2',
      payload: '"',
      price: '0',
    });

    // 2. Excel sep=; directive and regional semicolon CSV
    const semiCsv = 'sep=;\nid;name;amount\n1;"บริษัท เอ; บี";1,500\n';
    const semiParsed = parseDelimitedText(semiCsv);
    expect(semiParsed.delimiter).toBe(';');
    expect(semiParsed.columns).toEqual(['id', 'name', 'amount']);
    expect(semiParsed.rows[0]).toEqual({ id: '1', name: 'บริษัท เอ; บี', amount: '1,500' });

    // Single-column CSV with semicolons inside data must NOT split on ;
    const oneCol = 'note\nfoo; bar\nbaz; qux\n';
    const oneColParsed = parseDelimitedText(oneCol);
    expect(oneColParsed.columns).toEqual(['note']);
    expect(oneColParsed.rows).toEqual([{ note: 'foo; bar' }, { note: 'baz; qux' }]);

    // 3. Clipboard Paste (TSV from Excel with multi-line cell and commas inside cells)
    const excelPaste = 'id\tname\taddress\n1\t"สมชาย\nใจดี"\t123 Main St, Bangkok\n';
    const pasted = parseDelimitedText(excelPaste, { preferTab: true });
    expect(pasted.delimiter).toBe('\t');
    expect(pasted.rows[0]).toEqual({
      id: '1',
      name: 'สมชาย\nใจดี',
      address: '123 Main St, Bangkok',
    });

    // 4. Duplicate column names & extra cells past header width
    expect(deduplicateColumnNames(['name', 'email', 'name', '', 'name'])).toEqual([
      'name',
      'email',
      'name_2',
      'Column_4',
      'name_3',
    ]);
    const extraColCsv = 'a,b\n1,2,extra_val\n3,4,\n';
    const extraParsed = parseDelimitedText(extraColCsv);
    expect(extraParsed.columns).toEqual(['a', 'b', 'Column_3']);
    expect(extraParsed.rows).toEqual([
      { a: '1', b: '2', Column_3: 'extra_val' },
      { a: '3', b: '4', Column_3: '' },
    ]);
  });

  it('classifies mutating DB operations, validates DB safety rules, and resolves component params/ports', () => {
    expect(isMutatingDbSql('SELECT * FROM users WHERE id = :id')).toBe(false);
    expect(isMutatingDbSql('WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe(false);
    expect(isMutatingDbSql('INSERT INTO users (email) VALUES (:email)')).toBe(true);
    expect(isMutatingDbSql('DELETE FROM users WHERE id = 1')).toBe(true);
    expect(isMutatingDbSql('SELECT 1; DROP TABLE users')).toBe(true);
    expect(isMutatingDbSql('-- sneaky comment\nUPDATE users SET role = :r')).toBe(true);

    expect(isMutatingDbOperation({ operation: 'select' })).toBe(false);
    expect(isMutatingDbOperation({ operation: 'insert' })).toBe(true);
    expect(isMutatingDbOperation({ operation: 'delete' })).toBe(true);

    // Pre-flight graph validator catches unsafe bulk DELETE and accepts Component params/ports
    const compNodes = [
      {
        id: 'cin_1',
        type: 'component_input' as const,
        label: 'Component Input',
        config: {
          ports: [{ id: 'in', label: 'Customer', description: '', color: 'indigo' }],
          sampleInput: { email: 'alice@corp.th' },
        },
      },
      {
        id: 'db_del_unsafe',
        type: 'db_operation' as const,
        label: 'Unsafe Delete',
        config: {
          connectionId: 'conn_db',
          operation: 'delete',
          table: '{{params.tableName}}',
          where: [],
          allowBulkWithoutWhere: false,
        },
      },
      {
        id: 'db_del_safe',
        type: 'db_operation' as const,
        label: 'Safe Delete',
        config: {
          connectionId: 'conn_db',
          operation: 'delete',
          table: '{{params.tableName}}',
          where: [{ column: 'email', operator: '=', value: '{{ports.in.email}}', valueType: 'string' }],
          allowBulkWithoutWhere: false,
        },
      },
    ];
    const compEdges = [
      { id: 'e1', source: 'cin_1', sourceHandle: 'in', target: 'db_del_unsafe' },
      { id: 'e2', source: 'cin_1', sourceHandle: 'in', target: 'db_del_safe' },
    ];
    const paramsSchema = [
      {
        name: 'tableName',
        label: 'Table',
        type: 'string' as const,
        required: true,
        defaultValue: 'demo_customers',
        description: '',
        options: [],
      },
    ];

    const issues = validateWorkflowGraph(compNodes, compEdges, {
      connectionIds: new Set(['conn_db']),
      componentParamsSchema: paramsSchema,
    });
    expect(issues.some((i) => i.nodeId === 'db_del_unsafe' && i.code === 'unsafe_bulk_db')).toBe(true);
    expect(issues.some((i) => i.nodeId === 'db_del_safe')).toBe(false);

    const analysis = analyzeUpstreamContext(compNodes, compEdges, 'db_del_safe', {}, {
      componentParamsSchema: paramsSchema,
    });
    const refs = describeExpressionReferences('{{params.tableName}} / {{ports.in.email}}', analysis);
    expect(refs).toHaveLength(2);
    expect(refs[0].isUnknownNode).toBe(false);
    expect(refs[0].resolvedValue).toBe('demo_customers');
    expect(refs[1].isUnknownNode).toBe(false);
    expect(refs[1].resolvedValue).toBe('alice@corp.th');

    // Port-aware flow output on composite custom_node
    const portFlow = deriveFlowOutput(
      'custom_node',
      {
        activePorts: ['duplicate'],
        portOutputs: { duplicate: { existingId: 7 }, success: { insertedId: 99 } },
        item: { existingId: 7 },
      },
      { viaHandle: 'duplicate', insideLoop: true }
    );
    expect(portFlow).toEqual({ existingId: 7 });
  });
});
