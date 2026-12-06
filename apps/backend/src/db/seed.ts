import type { ComponentPort, CustomNodeParam, WorkflowGraph } from '@api-ops/shared';

export const DEMO_CONNECTION_ID = 'conn_demo_lowcode';
export const DEMO_DB_CONNECTION_ID = 'conn_demo_sqlite';
export const DEMO_WORKFLOW_ID = 'wf_demo_add_users';
export const DEMO_PRESET_ID = 'preset_hr_users';
export const DEMO_COMP_ADD_CUSTOMER_ID = 'comp_demo_add_customer';
export const DEMO_COMP_DELETE_CUSTOMER_ID = 'comp_demo_delete_customer';
export const STARTER_LOCAL_FILE_MATCHER_ID = 'cnode_local_file_matcher';
export const DEMO_WIKI_SHELF_ID = 'wiki_shelf_demo_enterprise';
export const DEMO_WIKI_PAGE_CREATE_USER_ID = 'wiki_page_demo_create_user';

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

const LOCAL_FILE_MATCHER_CODE = `const fs = await import('node:fs');
const path = await import('node:path');

const stripQuotes = (s) => {
  const t = String(s ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
};

const folderPath = stripQuotes(params.folderPath);
if (!folderPath) {
  throw new Error('กรุณาระบุ Folder Path (เช่น D:\\\\LegalAdviceFiles หรือ /app/mounted_files)');
}
const rootDir = path.resolve(folderPath);
if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
  throw new Error('ไม่พบโฟลเดอร์บนดิสก์: ' + rootDir);
}

const operationMode = String(params.operationMode || 'match_upstream').trim();
const matchMode = String(params.matchMode || 'exact').trim();
const recursive = params.recursive !== false && String(params.recursive).toLowerCase() !== 'false';
const onlyMatched = params.onlyMatched === true || String(params.onlyMatched).toLowerCase() === 'true';
const defaultRoute = String(params.defaultRoute || 'Attachment_File').trim() || 'Attachment_File';

const extFilter = new Set(
  String(params.extensions || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .map((e) => (e.startsWith('.') ? e : '.' + e))
);

let routingRules = [];
if (params.routingRulesJson) {
  if (Array.isArray(params.routingRulesJson)) {
    routingRules = params.routingRulesJson;
  } else if (typeof params.routingRulesJson === 'string' && params.routingRulesJson.trim()) {
    try {
      const parsed = JSON.parse(params.routingRulesJson);
      if (Array.isArray(parsed)) routingRules = parsed;
    } catch (err) {
      console.warn('Invalid routingRulesJson ignored:', err.message);
    }
  }
}

const isProtectedName = (name) => {
  const lower = name.toLowerCase();
  return (
    lower === '.secret.key' ||
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower === 'api-ops.db' ||
    lower.startsWith('api-ops.db-') ||
    lower === 'api-ops-flow.db' ||
    lower.startsWith('api-ops-flow.db-')
  );
};

// 1. Scan folder metadata only (no binary read into RAM)
const MAX_FILES = 200000;
const scannedFiles = [];
const walk = (dir) => {
  if (scannedFiles.length >= MAX_FILES) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (scannedFiles.length >= MAX_FILES) break;
    if (isProtectedName(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) walk(full);
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (extFilter.size > 0 && !extFilter.has(ext)) continue;
      const st = fs.statSync(full);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      const relFolder = path.dirname(rel) === '.' ? '' : path.dirname(rel);
      scannedFiles.push({
        fileName: ent.name,
        fileNameLower: ent.name.toLowerCase(),
        stem: path.basename(ent.name, ext),
        ext,
        folder: relFolder,
        folderLower: relFolder.toLowerCase(),
        relativePath: rel,
        fullPath: full,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    }
  }
};
walk(rootDir);

const resolveRoute = (fileObj, row) => {
  const hayName = (fileObj?.fileName || '').toLowerCase();
  const hayRel = (fileObj?.relativePath || '').toLowerCase();
  const hayRowName = String(row?.FILE_NAME ?? row?.FileName ?? row?.DESCP ?? row?.Description ?? '').toLowerCase();
  for (const rule of routingRules) {
    if (!rule || typeof rule !== 'object' || !rule.route) continue;
    let ok = true;
    if (rule.ext) {
      const wantExt = String(rule.ext).toLowerCase();
      const normExt = wantExt.startsWith('.') ? wantExt : '.' + wantExt;
      if ((fileObj?.ext || '') !== normExt) ok = false;
    }
    if (ok && rule.keyword) {
      const kw = String(rule.keyword).toLowerCase();
      if (!hayName.includes(kw) && !hayRel.includes(kw) && !hayRowName.includes(kw)) ok = false;
    }
    if (ok && rule.folder) {
      const fld = String(rule.folder).toLowerCase();
      if (!(fileObj?.folderLower || '').includes(fld)) ok = false;
    }
    if (ok && rule.regex) {
      try {
        const re = new RegExp(String(rule.regex), 'i');
        if (!re.test(fileObj?.fileName || '') && !re.test(fileObj?.relativePath || '')) ok = false;
      } catch {
        ok = false;
      }
    }
    if (ok) return String(rule.route);
  }
  return defaultRoute;
};

// Mode A: List all files in folder directly (standalone Input / Scanner)
if (operationMode === 'list_folder_only') {
  const routeStats = {};
  const listOut = scannedFiles.map((f) => {
    const targetRoute = resolveRoute(f, null);
    routeStats[targetRoute] = (routeStats[targetRoute] || 0) + 1;
    return {
      fileName: f.fileName,
      stem: f.stem,
      ext: f.ext,
      folder: f.folder,
      relativePath: f.relativePath,
      fullPath: f.fullPath,
      sizeBytes: f.sizeBytes,
      modifiedAt: f.modifiedAt,
      targetRoute,
    };
  });
  console.log(
    'Listed ' + listOut.length + ' file(s) from ' + rootDir + ' | Routes: ' + JSON.stringify(routeStats)
  );
  return listOut;
}

// Mode B: Match upstream rows (CSV / Field Mapper) against scanned disk files
const byNameExact = new Map();
for (const f of scannedFiles) {
  const list = byNameExact.get(f.fileNameLower);
  if (list) list.push(f);
  else byNameExact.set(f.fileNameLower, [f]);
}

const matchCols = String(
  params.matchColumn || 'REFERENCE_FILE_SERVER,ReferenceFileServer,FILE_NAME,FileName'
)
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);
const subFolderCols = String(params.subFolderColumn || 'path,Path')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);

const pickFirstVal = (row, cols) => {
  if (!row || typeof row !== 'object') return '';
  for (const c of cols) {
    const v = row[c];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
};

let matchedCountTotal = 0;
let missingCountTotal = 0;
const routeStats = {};
const results = [];

for (const rawRow of items) {
  const row = rawRow && typeof rawRow === 'object' ? rawRow : { value: rawRow };
  const key = pickFirstVal(row, matchCols);
  const keyLower = key.toLowerCase();
  const folderHint = pickFirstVal(row, subFolderCols).replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').toLowerCase();

  let candidates = [];
  if (key) {
    if (matchMode === 'exact') {
      candidates = byNameExact.get(keyLower) || [];
    } else if (matchMode === 'starts_with') {
      candidates = scannedFiles.filter((f) => f.fileNameLower.startsWith(keyLower));
    } else if (matchMode === 'contains') {
      candidates = scannedFiles.filter(
        (f) => f.fileNameLower.includes(keyLower) || f.relativePath.toLowerCase().includes(keyLower)
      );
    } else if (matchMode === 'regex') {
      try {
        const re = new RegExp(key, 'i');
        candidates = scannedFiles.filter((f) => re.test(f.fileName) || re.test(f.relativePath));
      } catch {
        candidates = [];
      }
    }
  }

  let best = null;
  if (candidates.length > 0) {
    if (folderHint) {
      best =
        candidates.find((c) => c.folderLower === folderHint || c.folderLower.endsWith('/' + folderHint)) ||
        candidates[0];
    } else {
      best = candidates[0];
    }
  }

  const matched = Boolean(best);
  if (matched) matchedCountTotal++;
  else missingCountTotal++;

  if (onlyMatched && !matched) continue;

  const targetRoute = resolveRoute(best, row);
  routeStats[targetRoute] = (routeStats[targetRoute] || 0) + 1;

  results.push({
    ...row,
    matched,
    matchedCount: candidates.length,
    matchedFileName: best?.fileName ?? '',
    matchedExt: best?.ext ?? '',
    matchedRelativePath: best?.relativePath ?? '',
    matchedFullPath: best?.fullPath ?? '',
    matchedSizeBytes: best?.sizeBytes ?? 0,
    targetRoute,
  });
}

console.log(
  'Scanned ' +
    scannedFiles.length +
    ' disk file(s) in ' +
    rootDir +
    ' | Matched: ' +
    matchedCountTotal +
    '/' +
    items.length +
    ' | Missing: ' +
    missingCountTotal +
    ' | Routes: ' +
    JSON.stringify(routeStats)
);
return results;
`;

export function buildStarterCustomNodes(): Array<{
  id: string;
  name: string;
  description: string;
  kind: 'code';
  category: 'Input' | 'Transform' | 'Action';
  color: string;
  language: 'javascript' | 'python';
  mode: 'all_items' | 'per_item';
  timeoutMs: number;
  paramsSchema: CustomNodeParam[];
  code: string;
  sampleInput: unknown[];
}> {
  return [
    {
      id: STARTER_LOCAL_FILE_MATCHER_ID,
      name: 'Local Folder File Matcher',
      description:
        'สแกนรายชื่อไฟล์ในโฟลเดอร์บนเครื่อง (รองรับ subfolder) เพื่อจับคู่ชื่อไฟล์กับแถว CSV/API หรือลิสต์ไฟล์ทั้งหมด พร้อมกำหนด Routing Rule ตามชื่อ/นามสกุลไฟล์ แล้วส่งต่อ matchedFullPath / matchedRelativePath เข้าโหนด HTTP Request (Form / File → Local Path)',
      kind: 'code',
      category: 'Input',
      color: 'amber',
      language: 'javascript',
      mode: 'all_items',
      timeoutMs: 30000,
      paramsSchema: [
        {
          name: 'folderPath',
          label: 'Source Folder Path',
          type: 'string',
          required: true,
          defaultValue: '',
          description:
            'โฟลเดอร์ไฟล์ต้นทางบนเครื่อง เช่น D:\\LegalAdviceFiles หรือ /app/mounted_files (วางแบบมี "..." จาก Copy as path ได้)',
          options: [],
        },
        {
          name: 'operationMode',
          label: 'Mode',
          type: 'select',
          required: true,
          defaultValue: 'match_upstream',
          description:
            'match_upstream = เทียบชื่อไฟล์กับแถวจาก CSV/Mapper · list_folder_only = ดึงรายชื่อไฟล์ทั้งหมดในโฟลเดอร์ออกมาเป็นแถว',
          options: ['match_upstream', 'list_folder_only'],
        },
        {
          name: 'matchColumn',
          label: 'Match Filename Column(s)',
          type: 'string',
          required: false,
          defaultValue: 'REFERENCE_FILE_SERVER,ReferenceFileServer,FILE_NAME,FileName',
          description:
            'ชื่อคอลัมน์จากต้นน้ำที่ใช้เทียบชื่อไฟล์ (คั่นด้วย , เพื่อตั้งชื่อสำรองหลายคอลัมน์ได้)',
          options: [],
        },
        {
          name: 'subFolderColumn',
          label: 'Subfolder Hint Column',
          type: 'string',
          required: false,
          defaultValue: 'path,Path',
          description:
            'คอลัมน์ระบุโฟลเดอร์ย่อย เช่น ctc (ช่วยแยกกรณีมีชื่อไฟล์ซ้ำคนละโฟลเดอร์)',
          options: [],
        },
        {
          name: 'matchMode',
          label: 'Match Mode',
          type: 'select',
          required: false,
          defaultValue: 'exact',
          description: 'วิธีเทียบชื่อไฟล์ (ไม่สนตัวพิมพ์เล็ก-ใหญ่)',
          options: ['exact', 'starts_with', 'contains', 'regex'],
        },
        {
          name: 'extensions',
          label: 'Filter Extensions (optional)',
          type: 'string',
          required: false,
          defaultValue: '',
          description: 'กรองเฉพาะนามสกุลที่ต้องการ เช่น .pdf,.docx,.doc (เว้นว่าง = ทุกไฟล์)',
          options: [],
        },
        {
          name: 'recursive',
          label: 'Scan Subfolders Recursively',
          type: 'boolean',
          required: false,
          defaultValue: 'true',
          description: 'สแกนเข้าไปในโฟลเดอร์ย่อยทุกชั้น',
          options: [],
        },
        {
          name: 'onlyMatched',
          label: 'Drop Unmatched Rows',
          type: 'boolean',
          required: false,
          defaultValue: 'false',
          description:
            'ปิดไว้ (แนะนำ) จะเก็บทุกแถวพร้อม matched=true/false เพื่อเอาไปแยกสาย If หรือ Export รายชื่อไฟล์หาย',
          options: [],
        },
        {
          name: 'defaultRoute',
          label: 'Default Target Route / Field ID',
          type: 'string',
          required: false,
          defaultValue: 'Attachment_File',
          description: 'ค่า targetRoute เริ่มต้นเมื่อไม่มีกฎใน Routing Rules ตรงเงื่อนไข',
          options: [],
        },
        {
          name: 'routingRulesJson',
          label: 'Routing Rules (JSON, optional)',
          type: 'json',
          required: false,
          defaultValue: '[]',
          description:
            'กำหนดเงื่อนไขแยกปลายทาง เช่น [{"keyword":"สัญญา","route":"Contract_File"},{"ext":".pdf","route":"PDF_File"}]',
          options: [],
        },
      ],
      code: LOCAL_FILE_MATCHER_CODE,
      sampleInput: [
        {
          REQUEST_NO: 'LGC181100274',
          REFERENCE_FILE_SERVER: 'R181100419_สัญญา.doc',
          FILE_NAME: 'สัญญา.doc',
          path: 'ctc',
        },
      ],
    },
  ];
}

export function buildStarterWikiData() {
  return {
    shelf: {
      id: DEMO_WIKI_SHELF_ID,
      name: 'Mock Enterprise API (:4100)',
      slug: 'mock-enterprise-api',
      description:
        'ชั้นหนังสือตัวอย่างสำหรับ Mock Low-code / Enterprise API (:4100) รวมทั้งเอกสารทางการและข้อควรระวังที่ได้จากการแกะ Network Tab',
      color: 'sky' as const,
      icon: 'book',
      connectionId: DEMO_CONNECTION_ID,
      overviewNotes:
        'ทุก Endpoint ต้องส่ง Header `X-API-Key` และ `X-Platform-Tenant` (ตั้งค่าไว้แล้วใน Connection "Demo Low-code Platform") — ระวัง Optimistic Lock (`expectedVersion` จากฟิลด์ `version` ของ GET) เวลาทำ PUT อัปเดตข้อมูล',
    },
    pages: [
      {
        id: 'wiki_page_demo_auth_guide',
        shelfId: DEMO_WIKI_SHELF_ID,
        title: 'Authentication, Headers & Optimistic Lock Guide',
        section: 'Overview',
        pageType: 'guide' as const,
        source: 'official_docs' as const,
        httpMethod: null,
        path: '',
        queryParams: [],
        requiredHeaders: [
          {
            key: 'X-API-Key',
            required: true,
            description: 'Secret API key configured inside Connection headers (never hardcode in Wiki)',
            sampleValue: '<REDACTED_SECRET>',
          },
          {
            key: 'X-Platform-Tenant',
            required: true,
            description: 'Tenant identifier, e.g. thai-hq',
            sampleValue: 'thai-hq',
          },
        ],
        requestSampleJson: '',
        responseSampleJson: '',
        tags: ['auth', 'headers', 'optimistic-lock', 'guide'],
        content: [
          '# Mock Enterprise API — Quick Guide',
          '',
          '## 1. Required Headers',
          '- `X-API-Key`: จัดการผ่าน **Connections → Demo Low-code Platform** (เข้ารหัส AES-256-GCM)',
          '- `X-Platform-Tenant`: ระบุรหัสสาขา/Tenant เช่น `thai-hq`',
          '',
          '## 2. Common Quirks & Gotchas',
          '- **Response Envelope:** ทุก endpoint คืนรูป `{ "status": "ok", "data": ... }` (รายการ list อยู่ใน `data.items` + `data.total`)',
          '- **Optimistic Locking:** การเรียก `PUT /api/v1/users/:id` สามารถแนบ `expectedVersion` (ตัวเลขจากฟิลด์ `version` ล่าสุดของ `GET`) — หาก version ไม่ตรงจะคืน `409 VERSION_CONFLICT`',
          '- **Idempotent Retry:** หากส่งอีเมลซ้ำเข้า `POST /api/v1/users` จะคืน `409 DUPLICATE_EMAIL` — แนะนำให้เช็กด้วย `GET /api/v1/users` ก่อน หรือใช้ Node `If Condition` ดัก',
          '',
          '## 3. Recommended Agent Workflow',
          '1. อ่านหน้า Endpoint ในชั้นหนังสือนี้ก่อนสร้าง Workflow เสมอ',
          '2. ผูก `config.wikiPageId` บนโหนด `http_request` เพื่อเชื่อมเอกสารกับกราฟ',
          '3. รันทดสอบบน `DEV` ด้วย `run_workflow_dev` ก่อนส่งให้คนตรวจ',
        ].join('\n'),
        verificationStatus: 'verified' as const,
      },
      {
        id: 'wiki_page_demo_list_users',
        shelfId: DEMO_WIKI_SHELF_ID,
        title: 'List Users (Pagination & Search)',
        section: 'Users',
        pageType: 'endpoint' as const,
        source: 'official_docs' as const,
        httpMethod: 'GET' as const,
        path: '/api/v1/users',
        queryParams: [
          { key: 'limit', required: false, type: 'number' as const, description: 'Max rows per page (default 20)', sampleValue: '50' },
          { key: 'search', required: false, type: 'string' as const, description: 'Filter by email or name', sampleValue: 'admin' },
        ],
        requiredHeaders: [
          { key: 'X-API-Key', required: true, description: 'Injected by Connection', sampleValue: '<REDACTED_SECRET>' },
          { key: 'X-Platform-Tenant', required: true, description: 'Tenant code', sampleValue: 'thai-hq' },
        ],
        requestSampleJson: '',
        responseSampleJson: JSON.stringify(
          {
            status: 'ok',
            data: {
              total: 1,
              items: [
                {
                  id: 'usr_seed_001',
                  email: 'admin.demo@lowcode.local',
                  profile: { firstName: 'Nattapong', lastName: 'Admin', phone: '081-234-5678' },
                  roles: ['ROLE_ADMIN'],
                  departmentCode: 'DEPT_IT',
                  tier: 'ENTERPRISE',
                  status: 'ACTIVE',
                  creditLimit: 250000,
                  balance: 250000,
                  version: 1,
                  isActive: true,
                },
              ],
            },
          },
          null,
          2
        ),
        tags: ['users', 'get', 'schema-discovery'],
        content: [
          'ใช้ดึงรายชื่อผู้ใช้งานทั้งหมด หรือใช้กับ **Field Mapper → GET Schema Discovery** (`dataPath: "data.items[0]"`)',
          '',
          '> 💡 Tip: ส่ง `?limit=1` เพื่อให้ Response เบาและดึงโครงสร้างฟิลด์ได้เร็วขึ้น',
        ].join('\n'),
        verificationStatus: 'verified' as const,
      },
      {
        id: DEMO_WIKI_PAGE_CREATE_USER_ID,
        shelfId: DEMO_WIKI_SHELF_ID,
        title: 'Create User Account',
        section: 'Users',
        pageType: 'endpoint' as const,
        source: 'official_docs' as const,
        httpMethod: 'POST' as const,
        path: '/api/v1/users',
        queryParams: [],
        requiredHeaders: [
          { key: 'Content-Type', required: true, description: 'Must be application/json', sampleValue: 'application/json' },
          { key: 'X-API-Key', required: true, description: 'Injected by Connection', sampleValue: '<REDACTED_SECRET>' },
        ],
        requestSampleJson: JSON.stringify(
          {
            email: 'new.hire@company.co.th',
            profile: {
              firstName: 'Nattapong',
              lastName: 'Srisuk',
              phone: '081-234-5678',
            },
            departmentCode: 'DEPT_IT',
            roles: ['ROLE_USER'],
            creditLimit: 50000,
            tier: 'STANDARD',
            isActive: true,
          },
          null,
          2
        ),
        responseSampleJson: JSON.stringify(
          {
            status: 'ok',
            message: 'User created',
            data: {
              id: 'usr_2042',
              email: 'new.hire@company.co.th',
              profile: { firstName: 'Nattapong', lastName: 'Srisuk', phone: '081-234-5678' },
              roles: ['ROLE_USER'],
              departmentCode: 'DEPT_IT',
              tier: 'STANDARD',
              status: 'ACTIVE',
              creditLimit: 50000,
              version: 1,
              isActive: true,
              createdAt: '2026-11-29T10:00:00.000Z',
            },
          },
          null,
          2
        ),
        tags: ['users', 'post', 'bulk-create'],
        content: [
          'สร้างผู้ใช้งานใหม่ทีละรายการภายใน Loop (คืน HTTP `201 Created` ในรูป `{ status: "ok", message, data }`)',
          '',
          '### ข้อควรระวัง',
          '- ฟิลด์ `email` (required) และ `profile.firstName` (required) ต้องไม่ว่าง; หากอีเมลซ้ำจะคืน `409 DUPLICATE_EMAIL`',
          '- ใช้ `departmentCode` (ระดับ root เช่น `DEPT_IT`, `DEPT_FIN`, `DEPT_HR`, `DEPT_SALES`) และ `roles` เป็น array (เช่น `["ROLE_ADMIN"]`, `["ROLE_MANAGER"]`, `["ROLE_USER"]`)',
          '- รองรับ `creditLimit` (number), `tier` (`STANDARD` | `VIP` | `ENTERPRISE`), `status` (`ACTIVE` | `SUSPENDED` | `TERMINATED` | `ARCHIVED`)',
        ].join('\n'),
        verificationStatus: 'verified' as const,
      },
      {
        id: 'wiki_page_demo_update_user_quirk',
        shelfId: DEMO_WIKI_SHELF_ID,
        title: 'Update User (Optimistic Lock — Network Capture)',
        section: 'Users',
        pageType: 'endpoint' as const,
        source: 'network_capture' as const,
        httpMethod: 'PUT' as const,
        path: '/api/v1/users/{{input.id}}',
        queryParams: [],
        requiredHeaders: [
          { key: 'Content-Type', required: true, description: 'JSON payload', sampleValue: 'application/json' },
          { key: 'X-API-Key', required: true, description: 'Injected by Connection', sampleValue: '<REDACTED_SECRET>' },
        ],
        requestSampleJson: JSON.stringify(
          {
            email: 'admin.demo@lowcode.local',
            profile: {
              firstName: 'Nattapong',
              lastName: 'Admin',
              phone: '081-234-5678',
            },
            departmentCode: 'DEPT_FIN',
            roles: ['ROLE_ADMIN'],
            creditLimit: 250000,
            status: 'ACTIVE',
            expectedVersion: 1,
          },
          null,
          2
        ),
        responseSampleJson: JSON.stringify(
          {
            status: 'ok',
            message: 'User replaced (v2)',
            data: {
              id: 'usr_seed_001',
              email: 'admin.demo@lowcode.local',
              departmentCode: 'DEPT_FIN',
              version: 2,
              updateCount: 1,
              updatedAt: '2026-11-29T10:05:00.000Z',
            },
          },
          null,
          2
        ),
        tags: ['users', 'put', 'network-capture', 'optimistic-lock'],
        content: [
          '### แกะมาจาก Browser DevTools Network Tab',
          'หน้า Admin Portal ส่งฟิลด์ `expectedVersion` (ตัวเลข) ไปด้วยทุกครั้งเพื่อป้องกันการเขียนทับข้อมูลเก่า:',
          '',
          '1. ยิง `GET /api/v1/users` หรือ `GET /api/v1/users/:id` ก่อนเพื่อเอาค่า `version` ล่าสุดของ user นั้น',
          '2. ส่ง `expectedVersion: <user.version>` ใน JSON body ของ `PUT` — หากเลข version ไม่ตรงกับในระบบจะโดนดีด `409 VERSION_CONFLICT` ทันที',
          '3. หากต้องการแก้แค่บางฟิลด์โดยไม่เขียนทับทั้งก้อน ให้ใช้ `PATCH /api/v1/users/:id` แทน',
        ].join('\n'),
        verificationStatus: 'verified' as const,
      },
    ],
  };
}
