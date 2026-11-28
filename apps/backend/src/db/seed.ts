import type { ComponentPort, CustomNodeParam, WorkflowGraph } from '@api-ops/shared';

export const DEMO_CONNECTION_ID = 'conn_demo_lowcode';
export const DEMO_DB_CONNECTION_ID = 'conn_demo_sqlite';
export const DEMO_WORKFLOW_ID = 'wf_demo_add_users';
export const DEMO_PRESET_ID = 'preset_hr_users';
export const DEMO_COMP_ADD_CUSTOMER_ID = 'comp_demo_add_customer';
export const DEMO_COMP_DELETE_CUSTOMER_ID = 'comp_demo_delete_customer';

export function buildDemoCompositeComponents(): Array<{
  id: string;
  name: string;
  description: string;
  kind: 'composite';
  category: 'Action';
  color: string;
  paramsSchema: CustomNodeParam[];
  inputPorts: ComponentPort[];
  outputPorts: ComponentPort[];
  subGraph: WorkflowGraph;
  sampleInput: unknown[];
}> {
  return [
    {
      id: DEMO_COMP_ADD_CUSTOMER_ID,
      name: 'DB: Add Customer (Safe)',
      description:
        'ComfyUI-style Composite Component: ตรวจสอบว่าอีเมลซ้ำในฐานข้อมูลก่อน หากยังไม่ซ้ำจะ INSERT เข้าตารางและแยกขาออกเป็น Inserted / Duplicate / Error อัตโนมัติ',
      kind: 'composite',
      category: 'Action',
      color: 'emerald',
      paramsSchema: [
        {
          name: 'tableName',
          label: 'Target Table',
          type: 'string',
          required: true,
          defaultValue: 'demo_customers',
          description: 'ชื่อตารางเป้าหมายใน Database',
          options: [],
        },
        {
          name: 'defaultRole',
          label: 'Default Role',
          type: 'select',
          required: false,
          defaultValue: 'MEMBER',
          description: 'สิทธิ์เริ่มต้นเมื่อไม่ได้ส่ง role เข้ามา',
          options: ['MEMBER', 'MANAGER', 'ADMIN'],
        },
      ],
      inputPorts: [
        {
          id: 'in',
          label: 'Customer',
          description: 'Customer payload ({ email, full_name, department, role })',
          color: 'indigo',
        },
      ],
      outputPorts: [
        {
          id: 'success',
          label: 'Inserted',
          description: 'Emitted when the record is inserted successfully',
          color: 'emerald',
        },
        {
          id: 'duplicate',
          label: 'Duplicate',
          description: 'Emitted when the email already exists in DB',
          color: 'amber',
        },
        {
          id: 'error',
          label: 'Error',
          description: 'Emitted when the DB insert fails',
          color: 'rose',
        },
      ],
      sampleInput: [
        {
          email: 'new.customer@company.co.th',
          full_name: 'กิตติ ทดสอบ',
          department: 'DEPT_IT',
          role: 'MEMBER',
        },
      ],
      subGraph: {
        nodes: [
          {
            id: 'cin_1',
            type: 'component_input',
            position: { x: 40, y: 180 },
            data: {
              label: 'Component Input',
              config: {
                ports: [{ id: 'in', label: 'Customer', description: '', color: 'indigo' }],
                sampleInput: {
                  email: 'new.customer@company.co.th',
                  full_name: 'กิตติ ทดสอบ',
                  department: 'DEPT_IT',
                },
              },
            },
          },
          {
            id: 'db_check',
            type: 'db_operation',
            position: { x: 360, y: 180 },
            data: {
              label: 'Check Existing Email',
              config: {
                connectionId: DEMO_DB_CONNECTION_ID,
                operation: 'select',
                table: '{{params.tableName}}',
                selectColumns: '*',
                columns: [],
                where: [{ column: 'email', operator: '=', value: '{{input.email | trim | lower}}', valueType: 'string' }],
                orderBy: '',
                limit: 1,
                returning: false,
                allowBulkWithoutWhere: false,
                rawSql: '',
                rawParams: [],
                timeoutMs: 10000,
              },
            },
          },
          {
            id: 'if_not_exists',
            type: 'if_condition',
            position: { x: 680, y: 180 },
            data: {
              label: 'Email Not Found?',
              config: {
                combinator: 'AND',
                conditions: [{ left: '{{db_check.rowCount}}', operator: 'eq', right: '0' }],
              },
            },
          },
          {
            id: 'db_insert',
            type: 'db_operation',
            position: { x: 1000, y: 60 },
            data: {
              label: 'INSERT Customer Row',
              config: {
                connectionId: DEMO_DB_CONNECTION_ID,
                operation: 'insert',
                table: '{{params.tableName}}',
                selectColumns: '*',
                columns: [
                  { column: 'email', value: '{{ports.in.email | trim | lower}}', valueType: 'string' },
                  { column: 'full_name', value: '{{ports.in.full_name | default:Unknown}}', valueType: 'string' },
                  { column: 'department', value: '{{ports.in.department | default:GENERAL}}', valueType: 'string' },
                  { column: 'role', value: '{{params.defaultRole}}', valueType: 'string' },
                ],
                where: [],
                orderBy: '',
                limit: 100,
                returning: true,
                allowBulkWithoutWhere: false,
                rawSql: '',
                rawParams: [],
                timeoutMs: 10000,
              },
            },
          },
          {
            id: 'if_inserted',
            type: 'if_condition',
            position: { x: 1320, y: 60 },
            data: {
              label: 'Insert OK?',
              config: {
                combinator: 'AND',
                conditions: [{ left: '{{db_insert.ok}}', operator: 'eq', right: 'true' }],
              },
            },
          },
          {
            id: 'cout_success',
            type: 'component_output',
            position: { x: 1640, y: 0 },
            data: {
              label: 'Out: Inserted',
              config: {
                portId: 'success',
                portLabel: 'Inserted',
                color: 'emerald',
                outputExpression: '{{db_insert}}',
              },
            },
          },
          {
            id: 'cout_error',
            type: 'component_output',
            position: { x: 1640, y: 150 },
            data: {
              label: 'Out: Error',
              config: {
                portId: 'error',
                portLabel: 'Error',
                color: 'rose',
                outputExpression: '{{db_insert}}',
              },
            },
          },
          {
            id: 'cout_dup',
            type: 'component_output',
            position: { x: 1000, y: 310 },
            data: {
              label: 'Out: Duplicate',
              config: {
                portId: 'duplicate',
                portLabel: 'Duplicate',
                color: 'amber',
                outputExpression: '{{db_check.item}}',
              },
            },
          },
        ],
        edges: [
          { id: 'ce_1', source: 'cin_1', sourceHandle: 'in', target: 'db_check' },
          { id: 'ce_2', source: 'db_check', target: 'if_not_exists' },
          { id: 'ce_3', source: 'if_not_exists', sourceHandle: 'true', target: 'db_insert', label: 'New' },
          { id: 'ce_4', source: 'if_not_exists', sourceHandle: 'false', target: 'cout_dup', label: 'Exists' },
          { id: 'ce_5', source: 'db_insert', target: 'if_inserted' },
          { id: 'ce_6', source: 'if_inserted', sourceHandle: 'true', target: 'cout_success', label: 'OK' },
          { id: 'ce_7', source: 'if_inserted', sourceHandle: 'false', target: 'cout_error', label: 'Err' },
        ],
      },
    },
    {
      id: DEMO_COMP_DELETE_CUSTOMER_ID,
      name: 'DB: Delete Customer by Email',
      description:
        'ComfyUI-style Composite Component: ลบข้อมูลลูกค้าตามอีเมลจากฐานข้อมูลอย่างปลอดภัย (มี WHERE บังคับ) และแยกขาออก Deleted / Not Found',
      kind: 'composite',
      category: 'Action',
      color: 'rose',
      paramsSchema: [
        {
          name: 'tableName',
          label: 'Target Table',
          type: 'string',
          required: true,
          defaultValue: 'demo_customers',
          description: 'ชื่อตารางเป้าหมายใน Database',
          options: [],
        },
      ],
      inputPorts: [
        {
          id: 'in',
          label: 'Target',
          description: 'Object containing email to delete',
          color: 'indigo',
        },
      ],
      outputPorts: [
        {
          id: 'deleted',
          label: 'Deleted',
          description: 'Emitted when 1 or more rows were deleted',
          color: 'emerald',
        },
        {
          id: 'not_found',
          label: 'Not Found',
          description: 'Emitted when no matching email existed',
          color: 'amber',
        },
      ],
      sampleInput: [{ email: 'suda.demo@company.co.th' }],
      subGraph: {
        nodes: [
          {
            id: 'cin_del',
            type: 'component_input',
            position: { x: 40, y: 160 },
            data: {
              label: 'Component Input',
              config: {
                ports: [{ id: 'in', label: 'Target', description: '', color: 'indigo' }],
                sampleInput: { email: 'suda.demo@company.co.th' },
              },
            },
          },
          {
            id: 'db_del',
            type: 'db_operation',
            position: { x: 360, y: 160 },
            data: {
              label: 'DELETE Customer Row',
              config: {
                connectionId: DEMO_DB_CONNECTION_ID,
                operation: 'delete',
                table: '{{params.tableName}}',
                selectColumns: '*',
                columns: [],
                where: [{ column: 'email', operator: '=', value: '{{input.email | trim | lower}}', valueType: 'string' }],
                orderBy: '',
                limit: 100,
                returning: true,
                allowBulkWithoutWhere: false,
                rawSql: '',
                rawParams: [],
                timeoutMs: 10000,
              },
            },
          },
          {
            id: 'if_del',
            type: 'if_condition',
            position: { x: 680, y: 160 },
            data: {
              label: 'Any Row Deleted?',
              config: {
                combinator: 'AND',
                conditions: [{ left: '{{db_del.affectedRows}}', operator: 'gt', right: '0' }],
              },
            },
          },
          {
            id: 'cout_deleted',
            type: 'component_output',
            position: { x: 1000, y: 60 },
            data: {
              label: 'Out: Deleted',
              config: {
                portId: 'deleted',
                portLabel: 'Deleted',
                color: 'emerald',
                outputExpression: '{{db_del}}',
              },
            },
          },
          {
            id: 'cout_not_found',
            type: 'component_output',
            position: { x: 1000, y: 260 },
            data: {
              label: 'Out: Not Found',
              config: {
                portId: 'not_found',
                portLabel: 'Not Found',
                color: 'amber',
                outputExpression: '{{db_del}}',
              },
            },
          },
        ],
        edges: [
          { id: 'de_1', source: 'cin_del', sourceHandle: 'in', target: 'db_del' },
          { id: 'de_2', source: 'db_del', target: 'if_del' },
          { id: 'de_3', source: 'if_del', sourceHandle: 'true', target: 'cout_deleted', label: 'Deleted' },
          { id: 'de_4', source: 'if_del', sourceHandle: 'false', target: 'cout_not_found', label: 'Not Found' },
        ],
      },
    },
  ];
}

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
