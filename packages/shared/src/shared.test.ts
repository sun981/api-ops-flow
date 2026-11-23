import { describe, expect, it } from 'vitest';
import {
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
});
