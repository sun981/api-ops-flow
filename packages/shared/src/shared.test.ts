import { describe, expect, it } from 'vitest';
import {
  analyzeLoopScopes,
  analyzeUpstreamContext,
  applyFieldMappings,
  applyMultiTableFieldMappings,
  autoMatchArrayItemColumns,
  autoMatchColumns,
  buildExportTablesFromItems,
  buildSimpleLineDiff,
  computeSqlQueryDiagnostics,
  computeWorkflowChangeDiff,
  deduplicateColumnNames,
  deriveFlowOutput,
  describeExpressionReferences,
  detectCandidateDataPaths,
  evaluateIfCondition,
  evaluateSwitchNode,
  extractFieldsFromJsonSample,
  extractFieldsFromSample,
  FieldMapperConfigSchema,
  generateMigrationSqlTemplate,
  getByPath,
  getNextNodeNumber,
  inferStaticNodeOutput,
  isMutatingDbOperation,
  isMutatingDbSql,
  isValidSqlAlias,
  normalizeJoinKey,
  parseDelimitedText,
  parseDevToolsSnippet,
  parseSqlOutputJsonValues,
  redactSecretsDeep,
  resolveExpressionValue,
  resolveJsonTemplate,
  resolveNodeNumbers,
  resolveTemplatePreservingType,
  resolveTemplateString,
  sanitizeSqlAlias,
  sanitizeWikiHeaders,
  setByPath,
  splitTemplateSegments,
  SqlQueryConfigSchema,
  StickyNoteConfigSchema,
  validateReadOnlySqlQuery,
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

  it('extracts nested array-of-objects and primitive array schemas from Sample JSON and GET responses', () => {
    const sampleJson = JSON.stringify({
      referenceId: 'REF-001',
      title: 'Access request',
      recipients: [
        { name: 'A', contact: { email: 'a@example.com' } },
        { name: 'B', contact: { email: 'b@example.com', phone: '081-000-0000' } },
      ],
      attachments: [{ fileName: 'request.pdf' }],
      tags: ['urgent', 'it'],
    });

    const extracted = extractFieldsFromJsonSample(sampleJson);
    expect(extracted.dataPath).toBe('$');

    const recipientsField = extracted.targetFields.find((f) => f.path === 'recipients');
    expect(recipientsField?.type).toBe('array');
    expect(recipientsField?.itemType).toBe('object');
    expect(recipientsField?.itemFields?.map((i) => i.path)).toEqual([
      'name',
      'contact.email',
      'contact.phone',
    ]);

    const tagsField = extracted.targetFields.find((f) => f.path === 'tags');
    expect(tagsField?.type).toBe('array');
    expect(tagsField?.itemType).toBe('primitive');

    // Static output inference populates array item samples for downstream variable pickers
    const inferred = inferStaticNodeOutput({
      id: 'fm_1',
      type: 'field_mapper',
      label: 'Mapper',
      config: { targetFields: extracted.targetFields },
    }) as { item: { recipients: Array<{ name: unknown; contact: { email: unknown } }> } };
    expect(Array.isArray(inferred.item.recipients)).toBe(true);
    expect(inferred.item.recipients[0]?.contact?.email).toBe('a@example.com');
  });

  it('joins 5 CSV tables by text Reference ID (preserving 00127, no Cartesian product, child reuse + filter, [] vs omit, key & orphan diagnostics)', () => {
    expect(normalizeJoinKey(' 00127 ')).toBe('00127');
    expect(normalizeJoinKey(null)).toBe('');

    const requestsCsv = parseDelimitedText(
      'Reference ID,Title\nREF-001,Access request\n00127,Leading zero request\n127,Numeric lookalike\n'
    );
    const recipientsCsv = parseDelimitedText(
      'Reference ID,Name,Email\nREF-001,A,A@Example.com\nREF-001,B,b@example.com\nREF-001,C,c@example.com\n00127,Zero User,zero@example.com\nREF-ORPHAN,Ghost,ghost@example.com\n,NoKey,nokey@example.com\n'
    );
    const attachmentsCsv = parseDelimitedText(
      'Reference ID,FileName\nREF-001,request.pdf\nREF-001,approval.pdf\n'
    );
    // Reused child table filtered into approvers[] vs cc[]
    const contactsCsv = parseDelimitedText(
      'Reference ID,Role,Email\nREF-001,APPROVER,boss@example.com\nREF-001,CC,audit@example.com\nREF-001,CC,sec@example.com\n'
    );
    const tagsCsv = parseDelimitedText(
      'Reference ID,Tag\nREF-001, urgent \nREF-001, IT \n'
    );

    const cfg = FieldMapperConfigSchema.parse({
      inputPorts: [
        { id: 'requests', label: 'Requests', color: 'emerald' },
        { id: 'recipients', label: 'Recipients', color: 'violet' },
        { id: 'attachments', label: 'Attachments', color: 'sky' },
        { id: 'contacts', label: 'Contacts', color: 'amber' },
        { id: 'tags', label: 'Tags', color: 'cyan' },
      ],
      primaryPortId: 'requests',
      primaryKeyColumn: 'Reference ID',
      targetFields: [
        { path: 'referenceId', type: 'string', required: true, included: true },
        { path: 'title', type: 'string', required: true, included: true },
        {
          path: 'recipients',
          type: 'array',
          required: false,
          included: true,
          itemType: 'object',
          itemFields: [
            { path: 'name', type: 'string', included: true },
            { path: 'email', type: 'string', included: true },
          ],
        },
        {
          path: 'attachments',
          type: 'array',
          required: false,
          included: true,
          itemType: 'object',
          itemFields: [{ path: 'fileName', type: 'string', included: true }],
        },
        {
          path: 'approvers',
          type: 'array',
          required: false,
          included: true,
          itemType: 'object',
          itemFields: [{ path: 'contact.email', type: 'string', included: true }],
        },
        {
          path: 'cc',
          type: 'array',
          required: false,
          included: true,
          itemType: 'object',
          itemFields: [{ path: 'email', type: 'string', included: true }],
        },
        {
          path: 'tags',
          type: 'array',
          required: false,
          included: true,
          itemType: 'primitive',
        },
      ],
      mappings: [
        { targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'Reference ID' },
        { targetPath: 'title', sourceMode: 'column', sourceColumn: 'Title' },
      ],
      arrayMappings: [
        {
          targetPath: 'recipients',
          childPortId: 'recipients',
          childKeyColumn: 'Reference ID',
          emptyBehavior: 'empty_array',
          itemMode: 'object',
          itemMappings: [
            { targetPath: 'name', sourceMode: 'column', sourceColumn: 'Name' },
            {
              targetPath: 'email',
              sourceMode: 'column',
              sourceColumn: 'Email',
              transforms: { trim: true, caseMode: 'lower', castType: 'none', lookupTable: [] },
            },
          ],
        },
        {
          targetPath: 'attachments',
          childPortId: 'attachments',
          childKeyColumn: 'Reference ID',
          emptyBehavior: 'omit',
          itemMode: 'object',
          itemMappings: [{ targetPath: 'fileName', sourceMode: 'column', sourceColumn: 'FileName' }],
        },
        {
          targetPath: 'approvers',
          childPortId: 'contacts',
          childKeyColumn: 'Reference ID',
          emptyBehavior: 'empty_array',
          itemMode: 'object',
          filters: [{ column: 'Role', operator: 'eq', value: 'APPROVER' }],
          itemMappings: [{ targetPath: 'contact.email', sourceMode: 'column', sourceColumn: 'Email' }],
        },
        {
          targetPath: 'cc',
          childPortId: 'contacts',
          childKeyColumn: 'Reference ID',
          emptyBehavior: 'omit',
          itemMode: 'object',
          filters: [{ column: 'Role', operator: 'eq', value: 'CC' }],
          itemMappings: [{ targetPath: 'email', sourceMode: 'column', sourceColumn: 'Email' }],
        },
        {
          targetPath: 'tags',
          childPortId: 'tags',
          childKeyColumn: 'Reference ID',
          emptyBehavior: 'empty_array',
          itemMode: 'primitive',
          primitiveRule: {
            targetPath: 'tags',
            sourceMode: 'column',
            sourceColumn: 'Tag',
            transforms: { trim: true, caseMode: 'lower', castType: 'string', lookupTable: [] },
          },
        },
      ],
    });

    const out = applyMultiTableFieldMappings(
      {
        requests: { portId: 'requests', label: 'Requests', ...requestsCsv },
        recipients: { portId: 'recipients', label: 'Recipients', ...recipientsCsv },
        attachments: { portId: 'attachments', label: 'Attachments', ...attachmentsCsv },
        contacts: { portId: 'contacts', label: 'Contacts', ...contactsCsv },
        tags: { portId: 'tags', label: 'Tags', ...tagsCsv },
      },
      cfg
    );

    expect(out.fatalKeyErrors).toHaveLength(0);
    expect(out.items).toHaveLength(3);

    // 1. REF-001: 3 recipients + 2 attachments (no 3x2 Cartesian product), reused contacts split by filter, primitive tags
    expect(out.items[0]).toEqual({
      referenceId: 'REF-001',
      title: 'Access request',
      recipients: [
        { name: 'A', email: 'a@example.com' },
        { name: 'B', email: 'b@example.com' },
        { name: 'C', email: 'c@example.com' },
      ],
      attachments: [{ fileName: 'request.pdf' }, { fileName: 'approval.pdf' }],
      approvers: [{ contact: { email: 'boss@example.com' } }],
      cc: [{ email: 'audit@example.com' }, { email: 'sec@example.com' }],
      tags: ['urgent', 'it'],
    });

    // 2. Leading zero "00127" preserved as string and distinct from "127"; omit vs []
    expect(out.items[1]).toEqual({
      referenceId: '00127',
      title: 'Leading zero request',
      recipients: [{ name: 'Zero User', email: 'zero@example.com' }],
      approvers: [],
      tags: [],
    });
    expect('attachments' in out.items[1]).toBe(false);
    expect('cc' in out.items[1]).toBe(false);

    // 3. "127" did NOT match "00127" child row -> recipients defaults to []
    expect(out.items[2]).toEqual({
      referenceId: '127',
      title: 'Numeric lookalike',
      recipients: [],
      approvers: [],
      tags: [],
    });

    // Diagnostics capture both missing_parent_key ('REF-ORPHAN') and empty_child_key ('')
    expect(out.diagnostics.orphanChildRows).toHaveLength(2);
    expect(out.diagnostics.orphanChildRows.some((o) => o.key === 'REF-ORPHAN' && o.reason === 'missing_parent_key')).toBe(true);
    expect(out.diagnostics.orphanChildRows.some((o) => o.key === '' && o.reason === 'empty_child_key')).toBe(true);
    expect(out.diagnostics.parentsWithoutChildren.length).toBeGreaterThanOrEqual(4);

    // Auto-match helper for array item columns
    const matchedItems = autoMatchArrayItemColumns(
      ['Name', 'Email'],
      [
        { path: 'name', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false },
        { path: 'email', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false },
      ]
    );
    expect(matchedItems.find((m) => m.targetPath === 'email')?.sourceColumn).toBe('Email');
  });

  it('detects empty and duplicate primary keys in multi-table mode', () => {
    const cfg = FieldMapperConfigSchema.parse({
      inputPorts: [{ id: 'req', label: 'Requests' }],
      primaryPortId: 'req',
      primaryKeyColumn: 'Reference ID',
      targetFields: [{ path: 'referenceId', type: 'string', included: true }],
      mappings: [{ targetPath: 'referenceId', sourceMode: 'column', sourceColumn: 'Reference ID' }],
    });

    const out = applyMultiTableFieldMappings(
      {
        req: {
          portId: 'req',
          label: 'Requests',
          columns: ['Reference ID', 'Title'],
          rows: [
            { 'Reference ID': 'REF-001', Title: 'First' },
            { 'Reference ID': '   ', Title: 'Blank key' },
            { 'Reference ID': 'REF-001', Title: 'Duplicate key' },
          ],
        },
      },
      cfg
    );

    expect(out.diagnostics.emptyPrimaryKeys).toHaveLength(1);
    expect(out.diagnostics.emptyPrimaryKeys[0].rowIndex).toBe(1);
    expect(out.diagnostics.duplicatePrimaryKeys).toHaveLength(1);
    expect(out.diagnostics.duplicatePrimaryKeys[0].rowIndex).toBe(2);
    expect(out.diagnostics.duplicatePrimaryKeys[0].key).toBe('REF-001');
    expect(out.fatalKeyErrors).toHaveLength(2);
  });

  it('builds 1:N export tables across multi_sheet, delimiter, json, and explode modes with leading-zero preservation', () => {
    const sampleItems = [
      {
        _id: 'LGC001',
        RequestNumber: 'LGC001',
        ProjectHead: { _id: '01069638', Name: 'Torboon' },
        LegalSupervisors: ['Joy', 'Chanida'],
        Files: [
          { FileName: 'a.pdf', Size: 100 },
          { FileName: 'b.docx', Size: 200 },
        ],
        NotifyPersons: [
          { _id: '01032469', Name: 'Alice', Email: 'alice@corp.th' },
        ],
      },
      {
        _id: 'LGC002',
        RequestNumber: 'LGC002',
        ProjectHead: { _id: '00127', Name: 'Bob' },
        LegalSupervisors: ['Kititat'],
        Files: [],
        NotifyPersons: [],
      },
    ];

    // 1. Multi-Sheet (Master + 1 Child sheet per object[])
    const multi = buildExportTablesFromItems(sampleItems, {
      format: 'xlsx',
      fileName: 'Requests',
      arrayMode: 'multi_sheet',
      parentKeyField: 'RequestNumber',
      arrayDelimiter: '; ',
      flattenNestedObjects: true,
      includeArrayCounts: true,
    });
    expect(multi.effectiveArrayMode).toBe('multi_sheet');
    expect(multi.sheets.map((s) => s.name)).toEqual(['Requests', 'Files', 'NotifyPersons']);
    expect(multi.sheets[0].rows).toHaveLength(2);
    expect(multi.sheets[0].rows[0]['ProjectHead._id']).toBe('01069638');
    expect(multi.sheets[0].rows[0].LegalSupervisors).toBe('Joy; Chanida');
    expect(multi.sheets[0].rows[0].Files_count).toBe(2);
    expect(multi.sheets[0].rows[1].Files_count).toBe(0);
    expect(multi.sheets[1].columns[0]).toBe('RequestNumber');
    expect(multi.sheets[1].rows).toHaveLength(2);
    expect(multi.sheets[1].rows[0]).toEqual({ RequestNumber: 'LGC001', FileName: 'a.pdf', Size: 100 });
    expect(multi.sheets[2].rows[0]._id).toBe('01032469');

    // 2. Delimiter flat mode (1 row per parent)
    const delim = buildExportTablesFromItems(sampleItems, {
      format: 'csv',
      fileName: 'Flat',
      arrayMode: 'delimiter',
      arrayDelimiter: ' | ',
    });
    expect(delim.sheets).toHaveLength(1);
    expect(delim.sheets[0].rows[0].Files).toBe('a.pdf | b.docx');
    expect(delim.sheets[0].rows[0].NotifyPersons).toBe('Alice (alice@corp.th)');

    // 3. Single CSV fallback when multi_sheet is requested
    const csvFallback = buildExportTablesFromItems(sampleItems, {
      format: 'csv',
      arrayMode: 'multi_sheet',
    });
    expect(csvFallback.effectiveArrayMode).toBe('json');
    expect(csvFallback.warnings.length).toBeGreaterThan(0);
    expect(JSON.parse(String(csvFallback.sheets[0].rows[0].Files))).toHaveLength(2);

    // 4. Single-field Explode mode (LEFT JOIN keeps LGC002, avoids Cartesian with NotifyPersons)
    const exploded = buildExportTablesFromItems(sampleItems, {
      format: 'csv',
      arrayMode: 'explode',
      explodeField: 'Files',
    });
    expect(exploded.sheets).toHaveLength(1);
    expect(exploded.sheets[0].rows).toHaveLength(3); // 2 files for LGC001 + 1 empty-file row for LGC002
    expect(exploded.sheets[0].rows[0]['Files.FileName']).toBe('a.pdf');
    expect(exploded.sheets[0].rows[1]['Files.FileName']).toBe('b.docx');
    expect(exploded.sheets[0].rows[2].RequestNumber).toBe('LGC002');
    expect(JSON.parse(String(exploded.sheets[0].rows[0].NotifyPersons))).toHaveLength(1);
  });

  it('parses legacy and upgraded StickyNoteConfigSchema (Section Frame, badges, sizes, pin/collapse)', () => {
    const legacy = StickyNoteConfigSchema.parse({
      title: 'Old Note',
      text: 'Legacy plain text',
      color: 'violet',
      width: 280,
      height: 170,
    });
    expect(legacy.variant).toBe('note');
    expect(legacy.badge).toBe('note');
    expect(legacy.fontSize).toBe('sm');
    expect(legacy.collapsed).toBe(false);
    expect(legacy.pinned).toBe(false);

    const section = StickyNoteConfigSchema.parse({
      title: '1. Data Sources',
      text: '- [ ] Check CSVs\n- [x] Verify #1',
      color: 'slate',
      variant: 'section',
      badge: 'spec',
      fontSize: 'lg',
      collapsed: false,
      pinned: true,
      width: 1400,
      height: 1200,
    });
    expect(section.variant).toBe('section');
    expect(section.color).toBe('slate');
    expect(section.badge).toBe('spec');
    expect(section.fontSize).toBe('lg');
    expect(section.pinned).toBe(true);
    expect(section.width).toBe(1400);
    expect(section.height).toBe(1200);
  });

  it('parses DevTools Copy as cURL (bash & cmd) and Copy as fetch while auto-masking secrets and browser noise', () => {
    // 1. Chrome Copy as cURL (bash)
    const bashCurl = `curl 'https://app.kissflow.com/process/2/Ac999/admin/PO_Flow/item?page=2&active=true' \\
  -H 'authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig' \\
  -H 'x-access-key-secret: super-secret-kf-key' \\
  -H 'content-type: application/json' \\
  -H 'user-agent: Mozilla/5.0' \\
  -H 'sec-ch-ua: "Chromium";v="130"' \\
  -b 'session_id=raw-cookie-secret' \\
  --data-raw '{"Status":"Approved","Amount":15000}'`;

    const parsedBash = parseDevToolsSnippet(bashCurl);
    expect(parsedBash.detectedFormat).toBe('curl_bash');
    expect(parsedBash.method).toBe('POST');
    expect(parsedBash.baseUrl).toBe('https://app.kissflow.com');
    expect(parsedBash.path).toBe('/process/2/Ac999/admin/PO_Flow/item');
    expect(parsedBash.queryParams.map((q) => `${q.key}=${q.sampleValue}:${q.type}`)).toEqual([
      'page=2:number',
      'active=true:boolean',
    ]);
    expect(JSON.parse(parsedBash.requestSampleJson)).toEqual({ Status: 'Approved', Amount: 15000 });
    expect(parsedBash.redactedHeaders).toEqual(
      expect.arrayContaining(['authorization', 'x-access-key-secret', 'Cookie'])
    );
    expect(parsedBash.ignoredNoiseHeaders).toEqual(expect.arrayContaining(['user-agent', 'sec-ch-ua']));
    const authHdr = parsedBash.headers.find((h) => h.key.toLowerCase() === 'authorization');
    expect(authHdr?.sampleValue).toBe('Bearer <REDACTED_SECRET>');
    expect(JSON.stringify(parsedBash.headers)).not.toContain('super-secret-kf-key');
    expect(JSON.stringify(parsedBash.headers)).not.toContain('raw-cookie-secret');

    // 2. Chrome Copy as cURL (cmd - Windows)
    const cmdCurl = `curl ^"https://erp.internal.th/api/v2/orders/1001^" ^
  -X PATCH ^
  -H ^"X-API-Key: topsecret123^" ^
  -H ^"Content-Type: application/json^" ^
  --data-raw ^"{\\"status\\":\\"PAID\\"}"`;

    const parsedCmd = parseDevToolsSnippet(cmdCurl);
    expect(parsedCmd.detectedFormat).toBe('curl_cmd');
    expect(parsedCmd.method).toBe('PATCH');
    expect(parsedCmd.path).toBe('/api/v2/orders/1001');
    expect(parsedCmd.redactedHeaders).toContain('X-API-Key');
    expect(parsedCmd.headers.find((h) => h.key === 'X-API-Key')?.sampleValue).toBe('<REDACTED_SECRET>');

    // 3. Chrome Copy as fetch
    const fetchSnippet = `fetch("https://app.kissflow.com/dataset/2/Ac999/Vendor/list?limit=50", {
      "headers": {
        "accept": "application/json",
        "x-access-key-id": "AkSecret123",
        "sec-fetch-mode": "cors",
      },
      "body": "{\\"filter\\":{\\"Active\\":true}}",
      "method": "POST"
    });`;

    const parsedFetch = parseDevToolsSnippet(fetchSnippet);
    expect(parsedFetch.detectedFormat).toBe('fetch');
    expect(parsedFetch.method).toBe('POST');
    expect(parsedFetch.path).toBe('/dataset/2/Ac999/Vendor/list');
    expect(parsedFetch.redactedHeaders).toContain('x-access-key-id');
    expect(parsedFetch.ignoredNoiseHeaders).toContain('sec-fetch-mode');
    expect(JSON.parse(parsedFetch.requestSampleJson)).toEqual({ filter: { Active: true } });

    // 4. sanitizeWikiHeaders masks raw secret values
    const sanitized = sanitizeWikiHeaders([
      { key: 'Authorization', required: true, description: '', sampleValue: 'Bearer my-live-jwt' },
      { key: 'X-Tenant', required: true, description: '', sampleValue: 'thai-hq' },
    ]);
    expect(sanitized.redactedKeys).toEqual(['Authorization']);
    expect(sanitized.headers[0].sampleValue).toBe('Bearer <REDACTED_SECRET>');
    expect(sanitized.headers[1].sampleValue).toBe('thai-hq');
  });

  it('validates read-only SQL queries, aliases, JSON value parsing, diagnostics, and CTE template generation', () => {
    // 1. Alias sanitization & validation
    expect(sanitizeSqlAlias('Requests.csv')).toBe('requests');
    expect(sanitizeSqlAlias('01-Recipients.xlsx')).toBe('t_01_recipients');
    expect(sanitizeSqlAlias('sqlite_custom')).toBe('t_sqlite_custom');
    expect(sanitizeSqlAlias('requests', ['requests'])).toBe('requests_2');
    expect(isValidSqlAlias('requests').valid).toBe(true);
    expect(isValidSqlAlias('sqlite_master').valid).toBe(false);
    expect(isValidSqlAlias('123bad').valid).toBe(false);

    // 2. Read-only SQL validator allows CTE/SELECT/scalar REPLACE() and blocks mutations/multi-statements
    expect(
      validateReadOnlySqlQuery(`
        -- Comment with DROP TABLE ignored
        WITH rec AS (
          SELECT reference_id, json_group_array(json_object('name', REPLACE(name, 'old', 'new'))) AS recipients
          FROM recipients GROUP BY reference_id
        )
        SELECT r.reference_id, COALESCE(rec.recipients, json('[]')) AS recipients
        FROM requests r LEFT JOIN rec ON rec.reference_id = r.reference_id;
      `).valid
    ).toBe(true);

    for (const badSql of [
      '',
      'INSERT INTO requests VALUES ("1", "x")',
      'UPDATE requests SET title = "hacked"',
      'DELETE FROM requests',
      'DROP TABLE requests',
      'ATTACH DATABASE "/tmp/evil.db" AS evil',
      'PRAGMA table_info(requests)',
      'SELECT * FROM sqlite_master',
      'SELECT * FROM "sqlite_schema"',
      'REPLACE INTO requests VALUES ("1", "x")',
      'SELECT 1; DROP TABLE requests',
    ]) {
      expect(validateReadOnlySqlQuery(badSql).valid).toBe(false);
    }

    // 3. JSON array/object parsing preserves leading-zero strings like "00127"
    const parsedRows = parseSqlOutputJsonValues(
      [
        {
          referenceId: '00127',
          title: '[DRAFT] Access request',
          recipients: '[{"name":"A","email":"a@example.com"}]',
          meta: '{"source":"csv"}',
          optionalEmpty: null,
        },
      ],
      { parseJsonColumns: true, omitNullFields: true }
    );
    expect(parsedRows[0].referenceId).toBe('00127');
    expect(parsedRows[0].title).toBe('[DRAFT] Access request');
    expect(parsedRows[0].recipients).toEqual([{ name: 'A', email: 'a@example.com' }]);
    expect(parsedRows[0].meta).toEqual({ source: 'csv' });
    expect('optionalEmpty' in parsedRows[0]).toBe(false);

    // 4. Diagnostics catch empty primary key, duplicate primary key, duplicate output key, orphans & missing children
    const cfg = SqlQueryConfigSchema.parse({
      inputPorts: [
        { id: 'p_req', alias: 'requests', label: 'Requests', color: 'emerald' },
        { id: 'p_rec', alias: 'recipients', label: 'Recipients', color: 'cyan', joinKeyColumn: 'reference_id' },
      ],
      primaryPortId: 'p_req',
      primaryKeyColumn: 'reference_id',
    });
    const { diagnostics, fatalKeyErrors } = computeSqlQueryDiagnostics(
      [
        {
          portId: 'p_req',
          alias: 'requests',
          label: 'Requests',
          columns: ['reference_id', 'title'],
          rows: [
            { reference_id: '00127', title: 'First' },
            { reference_id: '00127', title: 'Duplicate' },
            { reference_id: '', title: 'Blank' },
            { reference_id: 'REF-ALONE', title: 'No children' },
          ],
        },
        {
          portId: 'p_rec',
          alias: 'recipients',
          label: 'Recipients',
          columns: ['reference_id', 'name'],
          joinKeyColumn: 'reference_id',
          rows: [
            { reference_id: '00127', name: 'Alice' },
            { reference_id: 'REF-ORPHAN', name: 'Ghost' },
            { reference_id: '', name: 'Blank Child' },
          ],
        },
      ],
      cfg,
      [
        { referenceId: '00127', title: 'First' },
        { referenceId: '00127', title: 'Fan-out dup' },
      ]
    );
    expect(diagnostics.emptyPrimaryKeys).toHaveLength(1);
    expect(diagnostics.duplicatePrimaryKeys).toHaveLength(1);
    expect(diagnostics.duplicatePrimaryKeys[0].key).toBe('00127');
    expect(diagnostics.duplicateOutputKeys).toHaveLength(1);
    expect(diagnostics.orphanChildRows).toHaveLength(2);
    expect(diagnostics.parentsWithoutChildren.map((p) => p.key)).toEqual(['REF-ALONE']);
    expect(fatalKeyErrors).toHaveLength(2);

    // 5. CTE template generator & pre-flight graph validator
    const tpl = generateMigrationSqlTemplate(
      [
        { portId: 'p1', alias: 'requests', label: 'Requests', columns: ['reference_id', 'title'], rows: [] },
        { portId: 'p2', alias: 'recipients', label: 'Recipients', columns: ['reference_id', 'name', 'email'], rows: [] },
      ],
      { primaryPortId: 'p1', primaryKeyColumn: 'reference_id', inputPorts: [] }
    );
    expect(tpl).toContain('WITH "recipients_agg" AS');
    expect(tpl).toContain('json_group_array(json_object(');
    expect(tpl).toContain("COALESCE(\"recipients_agg\".\"recipients\", json('[]'))");
    expect(validateReadOnlySqlQuery(tpl).valid).toBe(true);

    const graphIssues = validateWorkflowGraph(
      [
        {
          id: 'sql_bad',
          type: 'sql_query',
          label: 'Bad SQL',
          config: {
            sql: 'DROP TABLE requests',
            inputPorts: [
              { id: 'p1', alias: 'requests', label: 'R1' },
              { id: 'p2', alias: 'requests', label: 'R2' },
            ],
          },
        },
      ],
      []
    );
    expect(graphIssues.some((i) => i.code === 'invalid_sql')).toBe(true);
    expect(graphIssues.some((i) => i.code === 'duplicate_sql_alias')).toBe(true);
  });

  it('computes secret-safe workflow diffs detecting join key changes, added HTTP nodes, code diffs, and UAT -> PROD escalation', () => {
    const baseSnapshot = {
      name: 'Migration Flow',
      description: 'Base',
      defaultEnv: 'UAT' as const,
      graph: {
        nodes: [
          {
            id: 'fm_1',
            type: 'field_mapper' as const,
            position: { x: 100, y: 100 },
            data: {
              label: 'Join CSVs',
              config: {
                primaryPortId: 'p_req',
                primaryKeyColumn: 'reference_id',
                arrayMappings: [
                  {
                    targetPath: 'recipients',
                    childPortId: 'p_rec',
                    parentKeyColumn: 'reference_id',
                    childKeyColumn: 'reference_id',
                    emptyBehavior: 'empty_array',
                    itemMode: 'object',
                    itemMappings: [],
                    filters: [],
                  },
                ],
                mappings: [],
                targetFields: [],
                inputPorts: [],
              },
            },
          },
          {
            id: 'code_1',
            type: 'code' as const,
            position: { x: 350, y: 100 },
            data: {
              label: 'Normalize',
              config: {
                language: 'javascript',
                mode: 'all_items',
                code: 'return items.map((r) => ({ ...r, v: 1 }));',
              },
            },
          },
        ],
        edges: [{ id: 'e1', source: 'fm_1', target: 'code_1' }],
      },
    };

    const draftSnapshot = {
      name: 'Migration Flow',
      description: 'Updated by AI',
      defaultEnv: 'PROD' as const,
      graph: {
        nodes: [
          {
            id: 'fm_1',
            type: 'field_mapper' as const,
            position: { x: 100, y: 100 },
            data: {
              label: 'Join CSVs',
              config: {
                primaryPortId: 'p_req',
                primaryKeyColumn: 'req_ref_id',
                arrayMappings: [
                  {
                    targetPath: 'recipients',
                    childPortId: 'p_rec',
                    parentKeyColumn: 'req_ref_id',
                    childKeyColumn: 'rec_ref_id',
                    emptyBehavior: 'empty_array',
                    itemMode: 'object',
                    itemMappings: [],
                    filters: [],
                  },
                ],
                mappings: [],
                targetFields: [],
                inputPorts: [],
              },
            },
          },
          {
            id: 'code_1',
            type: 'code' as const,
            position: { x: 350, y: 100 },
            data: {
              label: 'Normalize',
              config: {
                language: 'javascript',
                mode: 'all_items',
                code: 'return items.map((r) => ({ ...r, v: 2, tagged: true }));',
              },
            },
          },
          {
            id: 'http_new',
            type: 'http_request' as const,
            position: { x: 600, y: 100 },
            data: {
              label: 'POST Prod API',
              config: {
                connectionId: 'conn_erp',
                method: 'POST',
                path: '/v1/requests',
                bodyMode: 'mapped',
                bodyExpression: '{{input}}',
                headers: [
                  { key: 'Authorization', value: 'Bearer ultra-secret-jwt-999', isSecret: true, enabled: true },
                  { key: 'X-Tenant', value: 'th-hq', isSecret: false, enabled: true },
                ],
              },
            },
          },
        ],
        edges: [
          { id: 'e1', source: 'fm_1', target: 'code_1' },
          { id: 'e2', source: 'code_1', target: 'http_new' },
        ],
      },
    };

    const diff = computeWorkflowChangeDiff(baseSnapshot, draftSnapshot, {
      connections: [
        {
          id: 'conn_erp',
          name: 'Enterprise ERP',
          kind: 'http',
          envs: {
            DEV: { baseUrl: 'https://dev.erp.local' },
            UAT: { baseUrl: 'https://uat.erp.local' },
            PROD: { baseUrl: 'https://prod.erp.local' },
          },
        },
      ],
      extraSecrets: ['ultra-secret-jwt-999'],
    });

    expect(diff.envChange).toEqual({
      from: 'UAT',
      to: 'PROD',
      changed: true,
      isProdEscalation: true,
    });
    expect(diff.stats.addedNodes).toBe(1);
    expect(diff.stats.modifiedNodes).toBe(2);
    expect(diff.stats.addedEdges).toBe(1);

    const fmDiff = diff.nodeDiffs.find((n) => n.id === 'fm_1')!;
    expect(fmDiff.status).toBe('modified');
    expect(fmDiff.fieldDiffs.some((f) => f.category === 'join_key' && f.before === 'reference_id' && f.after === 'req_ref_id')).toBe(true);

    const codeDiff = diff.nodeDiffs.find((n) => n.id === 'code_1')!;
    expect(codeDiff.fieldDiffs.some((f) => f.category === 'code' && (f.codeDiff?.length ?? 0) > 0)).toBe(true);

    const httpDiff = diff.nodeDiffs.find((n) => n.id === 'http_new')!;
    expect(httpDiff.status).toBe('added');
    expect(httpDiff.isProdEscalation).toBe(true);

    // Secrets MUST NEVER appear anywhere in diff output
    const serialized = JSON.stringify(diff);
    expect(serialized).not.toContain('ultra-secret-jwt-999');
    expect(serialized).toContain('<REDACTED_SECRET>');

    // Standalone redaction + line diff helpers
    expect(redactSecretsDeep({ apiKey: 'secret-abc', note: 'leaked secret-abc here' }, ['secret-abc'])).toEqual({
      apiKey: '<REDACTED_SECRET>',
      note: 'leaked <REDACTED_SECRET> here',
    });
    const lineDiff = buildSimpleLineDiff('const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 3;');
    expect(lineDiff.some((l) => l.kind === 'removed' && l.text === 'const b = 2;')).toBe(true);
    expect(lineDiff.some((l) => l.kind === 'added' && l.text === 'const b = 3;')).toBe(true);
  });
});
