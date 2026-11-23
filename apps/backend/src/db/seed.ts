import type { WorkflowGraph } from '@api-ops/shared';

export const DEMO_CONNECTION_ID = 'conn_demo_lowcode';
export const DEMO_WORKFLOW_ID = 'wf_demo_add_users';
export const DEMO_PRESET_ID = 'preset_hr_users';

export function buildDemoWorkflowGraph(): WorkflowGraph {
  return {
    nodes: [
      {
        id: 'excel_1',
        type: 'excel_input',
        position: { x: 40, y: 180 },
        data: {
          label: 'HR User List (Excel)',
          config: {
            fileName: 'hr_new_hires_sample.xlsx',
            sheetName: 'NewUsers',
            sheets: ['NewUsers'],
            columns: ['ชื่อ-นามสกุล', 'อีเมลบริษัท', 'เบอร์โทร', 'ตำแหน่ง', 'แผนก'],
            hasHeader: true,
            rows: [
              {
                'ชื่อ-นามสกุล': '  สมชาย ใจดี  ',
                'อีเมลบริษัท': 'Somchai.J@company.co.th',
                'เบอร์โทร': '081-111-2222',
                'ตำแหน่ง': 'แอดมิน',
                'แผนก': 'ไอที',
              },
              {
                'ชื่อ-นามสกุล': 'สุดา สุขใจ',
                'อีเมลบริษัท': 'suda.s@company.co.th',
                'เบอร์โทร': '082-333-4444',
                'ตำแหน่ง': 'พนักงานทั่วไป',
                'แผนก': 'ฝ่ายขาย',
              },
              {
                'ชื่อ-นามสกุล': 'วิชัย มั่นคง',
                'อีเมลบริษัท': 'wichai-invalid-email',
                'เบอร์โทร': '083-555-6666',
                'ตำแหน่ง': 'หัวหน้างาน',
                'แผนก': 'บัญชี',
              },
              {
                'ชื่อ-นามสกุล': 'นภา สายลม',
                'อีเมลบริษัท': 'napa.s@company.co.th',
                'เบอร์โทร': '084-777-8888',
                'ตำแหน่ง': 'พนักงานทั่วไป',
                'แผนก': 'ฝ่ายบุคคล',
              },
            ],
          },
        },
      },
      {
        id: 'mapper_1',
        type: 'field_mapper',
        position: { x: 340, y: 180 },
        data: {
          label: 'Map to Platform User API',
          config: {
            schemaSource: {
              connectionId: DEMO_CONNECTION_ID,
              path: '/api/v1/users?limit=1',
              dataPath: 'data.items[0]',
              candidatePaths: ['data.items[0]', 'data', '$'],
              lastFetchedAt: new Date().toISOString(),
              sampleResponse: {
                status: 'ok',
                data: {
                  total: 1,
                  items: [
                    {
                      id: 'usr_seed_001',
                      email: 'admin.demo@lowcode.local',
                      profile: {
                        firstName: 'Nattapong',
                        lastName: 'Admin',
                        phone: '081-234-5678',
                      },
                      roles: ['ROLE_ADMIN'],
                      departmentCode: 'DEPT_IT',
                      isActive: true,
                      createdAt: '2026-01-10T08:00:00.000Z',
                      updatedAt: '2026-01-10T08:00:00.000Z',
                    },
                  ],
                },
              },
            },
            targetFields: [
              { path: 'id', type: 'string', required: false, included: false, isReadOnlyHint: true, isCustom: false, sampleValue: 'usr_seed_001' },
              { path: 'email', type: 'string', required: true, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: 'admin.demo@lowcode.local' },
              { path: 'profile.firstName', type: 'string', required: true, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: 'Nattapong' },
              { path: 'profile.lastName', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: 'Admin' },
              { path: 'profile.phone', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: '081-234-5678' },
              { path: 'roles', type: 'array', required: false, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: ['ROLE_ADMIN'] },
              { path: 'departmentCode', type: 'string', required: false, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: 'DEPT_IT' },
              { path: 'isActive', type: 'boolean', required: false, included: true, isReadOnlyHint: false, isCustom: false, sampleValue: true },
              { path: 'createdAt', type: 'string', required: false, included: false, isReadOnlyHint: true, isCustom: false, sampleValue: '2026-01-10T08:00:00.000Z' },
              { path: 'updatedAt', type: 'string', required: false, included: false, isReadOnlyHint: true, isCustom: false, sampleValue: '2026-01-10T08:00:00.000Z' },
            ],
            mappings: [
              {
                targetPath: 'email',
                sourceMode: 'column',
                sourceColumn: 'อีเมลบริษัท',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: { trim: true, caseMode: 'lower', castType: 'none', lookupTable: [] },
              },
              {
                targetPath: 'profile.firstName',
                sourceMode: 'split',
                splitColumn: 'ชื่อ-นามสกุล',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: { trim: true, caseMode: 'none', castType: 'none', lookupTable: [] },
              },
              {
                targetPath: 'profile.lastName',
                sourceMode: 'split',
                splitColumn: 'ชื่อ-นามสกุล',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 1,
                transforms: { trim: true, caseMode: 'none', castType: 'none', lookupTable: [] },
              },
              {
                targetPath: 'profile.phone',
                sourceMode: 'column',
                sourceColumn: 'เบอร์โทร',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: { trim: true, caseMode: 'none', castType: 'string', lookupTable: [] },
              },
              {
                targetPath: 'roles',
                sourceMode: 'column',
                sourceColumn: 'ตำแหน่ง',
                defaultValue: 'ROLE_USER',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: {
                  trim: true,
                  caseMode: 'none',
                  castType: 'array',
                  lookupTable: [
                    { from: 'แอดมิน', to: 'ROLE_ADMIN' },
                    { from: 'หัวหน้างาน', to: 'ROLE_MANAGER' },
                    { from: 'พนักงานทั่วไป', to: 'ROLE_USER' },
                  ],
                },
              },
              {
                targetPath: 'departmentCode',
                sourceMode: 'column',
                sourceColumn: 'แผนก',
                defaultValue: 'DEPT_GENERAL',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: {
                  trim: true,
                  caseMode: 'none',
                  castType: 'none',
                  lookupTable: [
                    { from: 'ไอที', to: 'DEPT_IT' },
                    { from: 'ฝ่ายขาย', to: 'DEPT_SALES' },
                    { from: 'บัญชี', to: 'DEPT_ACC' },
                    { from: 'ฝ่ายบุคคล', to: 'DEPT_HR' },
                  ],
                },
              },
              {
                targetPath: 'isActive',
                sourceMode: 'static',
                staticValue: 'true',
                concatColumns: [],
                concatSeparator: ' ',
                splitDelimiter: ' ',
                splitIndex: 0,
                transforms: { trim: true, caseMode: 'none', castType: 'boolean', lookupTable: [] },
              },
            ],
            presetId: DEMO_PRESET_ID,
          },
        },
      },
      {
        id: 'loop_1',
        type: 'loop',
        position: { x: 640, y: 180 },
        data: {
          label: 'Loop Each User',
          config: {
            sourceExpression: '',
            concurrency: 1,
            delayMs: 150,
            stopOnConsecutiveErrors: 5,
            continueOnError: true,
          },
        },
      },
      {
        id: 'http_create_user',
        type: 'http_request',
        position: { x: 960, y: 60 },
        data: {
          label: 'POST Add User',
          config: {
            connectionId: DEMO_CONNECTION_ID,
            method: 'POST',
            path: '/api/v1/users',
            queryParams: [],
            headers: [],
            bodyMode: 'mapped',
            bodyExpression: '{{loop.item}}',
            rawBody: '{}',
            timeoutMs: 15000,
            retries: 0,
            retryDelayMs: 1000,
          },
        },
      },
      {
        id: 'if_1',
        type: 'if_condition',
        position: { x: 1260, y: 60 },
        data: {
          label: 'Created OK?',
          config: {
            combinator: 'AND',
            conditions: [
              { left: '{{http_create_user.status}}', operator: 'in_range', right: '200..299' },
            ],
          },
        },
      },
      {
        id: 'merge_1',
        type: 'merge',
        position: { x: 1620, y: 120 },
        data: {
          label: 'Collect Result',
          config: {
            mode: 'collect',
            includeOriginalRow: true,
            extraFields: [
              { key: 'createdUserId', expression: '{{http_create_user.body.data.id}}' },
            ],
          },
        },
      },
      {
        id: 'export_1',
        type: 'export_excel',
        position: { x: 960, y: 310 },
        data: {
          label: 'Export User Report (.xlsx)',
          config: {
            format: 'xlsx',
            fileName: 'add-users-result',
            includeOriginalFields: true,
            includeMetaColumns: true,
            extractResponseFields: [
              { columnName: 'Created User ID', path: 'body.data.id' },
            ],
          },
        },
      },
    ],
    edges: [
      { id: 'e_excel_mapper', source: 'excel_1', target: 'mapper_1' },
      { id: 'e_mapper_loop', source: 'mapper_1', target: 'loop_1' },
      { id: 'e_loop_http', source: 'loop_1', sourceHandle: 'item', target: 'http_create_user', label: 'Each Item' },
      { id: 'e_http_if', source: 'http_create_user', target: 'if_1' },
      { id: 'e_if_true_merge', source: 'if_1', sourceHandle: 'true', target: 'merge_1', label: 'Success' },
      { id: 'e_if_false_merge', source: 'if_1', sourceHandle: 'false', target: 'merge_1', label: 'Failed' },
      { id: 'e_loop_export', source: 'loop_1', sourceHandle: 'done', target: 'export_1', label: 'Done' },
    ],
  };
}
