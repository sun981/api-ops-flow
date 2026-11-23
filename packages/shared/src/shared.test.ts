import { describe, expect, it } from 'vitest';
import {
  analyzeLoopScopes,
  applyFieldMappings,
  autoMatchColumns,
  detectCandidateDataPaths,
  evaluateIfCondition,
  extractFieldsFromSample,
  getByPath,
  resolveJsonTemplate,
  resolveTemplateString,
  setByPath,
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
});
