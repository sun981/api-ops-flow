import Fastify from 'fastify';
import cors from '@fastify/cors';
import ExcelJS from 'exceljs';

const PORT = Number(process.env.MOCK_PORT ?? 4100);
const VALID_API_KEY = process.env.MOCK_API_KEY ?? 'demo-secret-key-2026';

type LatencyProfile = 'instant' | 'realistic' | 'slow_erp' | 'extreme_chaos';

interface AuditEntry {
  at: string;
  method: string;
  summary: string;
}

interface MockUser {
  id: string;
  email: string;
  profile: {
    firstName: string;
    lastName: string;
    phone?: string;
  };
  roles: string[];
  departmentCode: string;
  tier: 'STANDARD' | 'VIP' | 'ENTERPRISE';
  status: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED' | 'ARCHIVED';
  creditLimit: number;
  balance: number;
  riskScore: number;
  version: number;
  updateCount: number;
  lastMethod: 'SEED' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  isActive: boolean;
  tags: string[];
  auditTrail: AuditEntry[];
  createdAt: string;
  updatedAt: string;
}

interface LedgerTransaction {
  txId: string;
  idempotencyKey?: string;
  userId: string;
  email: string;
  amount: number;
  type: 'DEBIT' | 'CREDIT' | 'SETTLEMENT';
  signature?: string;
  balanceBefore: number;
  balanceAfter: number;
  status: 'SETTLED' | 'REJECTED';
  createdAt: string;
}

interface RequestLogEntry {
  id: number;
  time: string;
  method: string;
  url: string;
  status: number;
  latencyMs: number;
  summary: string;
}

const DEPARTMENTS = [
  { code: 'DEPT_IT', name: 'Information Technology', thaiName: 'ไอที' },
  { code: 'DEPT_SALES', name: 'Sales', thaiName: 'ฝ่ายขาย' },
  { code: 'DEPT_ACC', name: 'Accounting', thaiName: 'บัญชี' },
  { code: 'DEPT_HR', name: 'Human Resources', thaiName: 'ฝ่ายบุคคล' },
  { code: 'DEPT_OPS', name: 'Operations', thaiName: 'ปฏิบัติการ' },
];

const LATENCY_RANGES: Record<
  LatencyProfile,
  Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'SETTLE', [number, number]>
> = {
  instant: {
    GET: [0, 0],
    POST: [0, 0],
    PUT: [0, 0],
    PATCH: [0, 0],
    DELETE: [0, 0],
    SETTLE: [0, 0],
  },
  realistic: {
    GET: [160, 340],
    POST: [420, 780],
    PATCH: [350, 680],
    PUT: [520, 980],
    DELETE: [450, 850],
    SETTLE: [550, 1050],
  },
  slow_erp: {
    GET: [420, 760],
    POST: [900, 1550],
    PATCH: [780, 1350],
    PUT: [1100, 1900],
    DELETE: [920, 1600],
    SETTLE: [1200, 2100],
  },
  extreme_chaos: {
    GET: [550, 1150],
    POST: [1200, 2400],
    PATCH: [1000, 2100],
    PUT: [1400, 2700],
    DELETE: [1100, 2300],
    SETTLE: [1500, 2900],
  },
};

function createSeedUsers(): MockUser[] {
  return [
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
      tier: 'ENTERPRISE',
      status: 'ACTIVE',
      creditLimit: 250000,
      balance: 250000,
      riskScore: 12,
      version: 1,
      updateCount: 0,
      lastMethod: 'SEED',
      isActive: true,
      tags: ['seed', 'platform-admin'],
      auditTrail: [{ at: '2026-01-10T08:00:00.000Z', method: 'SEED', summary: 'Initial seed user' }],
      createdAt: '2026-01-10T08:00:00.000Z',
      updatedAt: '2026-01-10T08:00:00.000Z',
    },
  ];
}

let users: MockUser[] = createSeedUsers();
let deletedCount = 0;
let ledger: LedgerTransaction[] = [];
const idempotencyCache = new Map<string, { status: number; payload: unknown }>();
const requestLogs: RequestLogEntry[] = [];
let logSeq = 1;

// Default to realistic slow enterprise latency so live workflow flow is clearly visible!
const initialProfile = (process.env.MOCK_LATENCY_PROFILE as LatencyProfile | undefined) ?? 'realistic';
let latencyProfile: LatencyProfile =
  initialProfile in LATENCY_RANGES ? initialProfile : 'realistic';
let customFixedDelayMs: number | null = null;
let simulateRandom429 = false;

// Live metrics telemetry
let inFlight = 0;
let peakInFlight = 0;
let totalRequests = 0;
const methodCounts: Record<string, number> = {
  GET: 0,
  POST: 0,
  PUT: 0,
  PATCH: 0,
  DELETE: 0,
};
const statusBuckets = { '2xx': 0, '4xx': 0, '5xx': 0 };
const latencySamples: number[] = [];

function resetMetricsAndData() {
  users = createSeedUsers();
  deletedCount = 0;
  ledger = [];
  idempotencyCache.clear();
  requestLogs.length = 0;
  inFlight = 0;
  peakInFlight = 0;
  totalRequests = 0;
  for (const k of Object.keys(methodCounts)) methodCounts[k] = 0;
  statusBuckets['2xx'] = 0;
  statusBuckets['4xx'] = 0;
  statusBuckets['5xx'] = 0;
  latencySamples.length = 0;
}

function computeLatencyStats() {
  if (latencySamples.length === 0) {
    return { avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...latencySamples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50 = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
  const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0;
  return {
    avgMs: Math.round(sum / sorted.length),
    p50Ms: p50,
    p95Ms: p95,
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

function pickSimulatedDelayMs(method: string, url: string, headerOverride?: string): number {
  if (headerOverride !== undefined && headerOverride !== '') {
    const parsed = Number(headerOverride);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.min(10000, Math.round(parsed));
  }
  if (customFixedDelayMs !== null) {
    return customFixedDelayMs;
  }
  const table = LATENCY_RANGES[latencyProfile];
  const key: keyof typeof table = url.includes('/transactions/settle')
    ? 'SETTLE'
    : method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
      ? method
      : 'GET';
  const [minMs, maxMs] = table[key];
  if (maxMs <= 0) return 0;
  return Math.round(minMs + Math.random() * (maxMs - minMs));
}

function recordLog(
  method: string,
  url: string,
  status: number,
  latencyMs: number,
  summary: string
) {
  totalRequests += 1;
  methodCounts[method] = (methodCounts[method] ?? 0) + 1;
  if (status >= 500) statusBuckets['5xx'] += 1;
  else if (status >= 400) statusBuckets['4xx'] += 1;
  else statusBuckets['2xx'] += 1;

  latencySamples.push(latencyMs);
  if (latencySamples.length > 500) latencySamples.shift();

  requestLogs.unshift({
    id: logSeq++,
    time: new Date().toLocaleTimeString('th-TH', { hour12: false }),
    method,
    url,
    status,
    latencyMs,
    summary,
  });
  if (requestLogs.length > 80) requestLogs.pop();
}

function buildMetricsSnapshot() {
  const totalSettledAmount = ledger
    .filter((t) => t.status === 'SETTLED')
    .reduce((acc, t) => acc + t.amount, 0);
  return {
    inFlight,
    peakInFlight,
    totalRequests,
    byMethod: { ...methodCounts },
    byStatus: { ...statusBuckets },
    latency: computeLatencyStats(),
    usersCount: users.length,
    deletedCount,
    ledgerCount: ledger.length,
    totalSettledAmount: Math.round(totalSettledAmount * 100) / 100,
    latencyProfile,
    customFixedDelayMs,
    simulateRandom429,
  };
}

const app = Fastify({ logger: false });
await app.register(cors, { origin: true });

// Public endpoints (dashboard, health, sample.xlsx, internal dashboard controls)
const PUBLIC_PATHS = new Set([
  '/',
  '/health',
  '/sample.xlsx',
  '/api/v1/metrics',
  '/_dashboard/state',
  '/_dashboard/reset',
  '/_dashboard/config',
]);

app.addHook('preHandler', async (req, reply) => {
  const pathname = req.url.split('?')[0];
  if (PUBLIC_PATHS.has(pathname)) return;

  const startedAt = Date.now();
  (req as unknown as { _startedAt: number; _tracked: boolean })._startedAt = startedAt;
  (req as unknown as { _tracked: boolean })._tracked = true;
  inFlight += 1;
  if (inFlight > peakInFlight) peakInFlight = inFlight;

  const headerDelay = req.headers['x-simulate-delay-ms'];
  const delayMs = pickSimulatedDelayMs(
    req.method,
    pathname,
    typeof headerDelay === 'string' ? headerDelay : undefined
  );
  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }

  const elapsed = Date.now() - startedAt;

  const apiKey = req.headers['x-api-key'];
  if (apiKey !== VALID_API_KEY) {
    recordLog(req.method, req.url, 401, elapsed, 'Invalid X-API-Key');
    return reply.code(401).send({
      status: 'error',
      code: 'UNAUTHORIZED',
      message: 'Missing or invalid X-API-Key header',
    });
  }

  const chaosActive = simulateRandom429 || latencyProfile === 'extreme_chaos';
  if (chaosActive && req.method !== 'GET' && Math.random() < (simulateRandom429 ? 0.3 : 0.14)) {
    const is503 = Math.random() < 0.35;
    const statusCode = is503 ? 503 : 429;
    recordLog(
      req.method,
      req.url,
      statusCode,
      elapsed,
      is503 ? 'Simulated 503 DB Lock Timeout' : 'Simulated 429 Rate Limit'
    );
    return reply.code(statusCode).send({
      status: 'error',
      code: is503 ? 'SERVICE_BUSY' : 'RATE_LIMITED',
      message: is503
        ? 'Simulated 503 ERP Database Lock Contention — retry safely'
        : 'Simulated 429 Too Many Requests — try Retry Failed or lower concurrency',
    });
  }
});

app.addHook('onResponse', async (req) => {
  if ((req as unknown as { _tracked?: boolean })._tracked) {
    inFlight = Math.max(0, inFlight - 1);
  }
});

function getElapsed(req: unknown): number {
  const s = (req as { _startedAt?: number })._startedAt;
  return s ? Date.now() - s : 0;
}

app.get('/health', async () => ({
  ok: true,
  service: 'mock-lowcode-api',
  usersCount: users.length,
  latencyProfile,
}));

app.get('/api/v1/metrics', async () => ({
  status: 'ok',
  data: buildMetricsSnapshot(),
}));

// Dashboard state & controls (no API key needed for local UX viewer)
app.get('/_dashboard/state', async () => ({
  users,
  departments: DEPARTMENTS,
  ledger: ledger.slice(0, 30),
  requestLogs,
  metrics: buildMetricsSnapshot(),
  config: {
    apiKey: VALID_API_KEY,
    latencyProfile,
    simulatedDelayMs: customFixedDelayMs ?? 0,
    simulateRandom429,
  },
}));

app.post('/_dashboard/reset', async () => {
  resetMetricsAndData();
  return { ok: true, usersCount: users.length };
});

app.post('/_dashboard/config', async (req) => {
  const body = (req.body ?? {}) as {
    latencyProfile?: LatencyProfile;
    simulatedDelayMs?: number | null;
    simulateRandom429?: boolean;
  };
  if (body.latencyProfile && body.latencyProfile in LATENCY_RANGES) {
    latencyProfile = body.latencyProfile;
    customFixedDelayMs = null;
  }
  if (body.simulatedDelayMs === null) {
    customFixedDelayMs = null;
  } else if (typeof body.simulatedDelayMs === 'number') {
    const clamped = Math.max(0, Math.min(5000, body.simulatedDelayMs));
    if (body.latencyProfile === undefined) {
      customFixedDelayMs = clamped;
      if (clamped === 0) latencyProfile = 'instant';
    }
  }
  if (typeof body.simulateRandom429 === 'boolean') {
    simulateRandom429 = body.simulateRandom429;
  }
  return {
    latencyProfile,
    simulatedDelayMs: customFixedDelayMs ?? 0,
    simulateRandom429,
  };
});

// Migration Requests API (for testing Multi-CSV -> nested JSON array payloads)
const migrationRequests: Array<Record<string, unknown>> = [
  {
    referenceId: 'REF-001',
    title: 'Access request',
    recipients: [
      { name: 'A', email: 'a@example.com' },
      { name: 'B', email: 'b@example.com' },
    ],
    attachments: [{ fileName: 'request.pdf' }],
    tags: ['urgent', 'it'],
  },
];

app.get('/api/v1/migration/requests', async (req) => {
  const q = req.query as { limit?: string };
  const limit = Math.max(1, Math.min(200, Number(q.limit ?? 50)));
  return {
    status: 'ok',
    data: {
      items: migrationRequests.slice(0, limit),
      total: migrationRequests.length,
    },
  };
});

app.post('/api/v1/migration/requests', async (req, reply) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const refId = String(body.referenceId ?? '').trim();
  if (!refId) {
    return reply.code(400).send({ error: 'referenceId is required' });
  }
  if (body.recipients !== undefined && !Array.isArray(body.recipients)) {
    return reply.code(400).send({ error: 'recipients must be a JSON array' });
  }
  if (body.attachments !== undefined && !Array.isArray(body.attachments)) {
    return reply.code(400).send({ error: 'attachments must be a JSON array' });
  }
  const saved = {
    ...body,
    id: `mig_${migrationRequests.length + 1}`,
    receivedAt: new Date().toISOString(),
  };
  migrationRequests.push(saved);
  return reply.code(201).send({
    status: 'ok',
    data: saved,
    counts: {
      recipients: Array.isArray(body.recipients) ? body.recipients.length : 0,
      attachments: Array.isArray(body.attachments) ? body.attachments.length : 0,
    },
  });
});

// Downloadable realistic Thai/English Excel file for testing upload UX!
app.get('/sample.xlsx', async (_req, reply) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('NewEmployees');
  ws.columns = [
    { header: 'ชื่อ-นามสกุล', key: 'fullName', width: 24 },
    { header: 'อีเมลบริษัท', key: 'email', width: 28 },
    { header: 'เบอร์โทร', key: 'phone', width: 16 },
    { header: 'ตำแหน่ง', key: 'role', width: 16 },
    { header: 'แผนก', key: 'dept', width: 16 },
  ];
  ws.addRows([
    { fullName: '  นายกิตติพงศ์ วัฒนา  ', email: 'Kittipong.W@company.co.th', phone: '089-100-2001', role: 'แอดมิน', dept: 'ไอที' },
    { fullName: 'นางสาวปวีณา สุขสวัสดิ์', email: 'paweena.s@company.co.th', phone: '089-100-2002', role: 'หัวหน้างาน', dept: 'ฝ่ายขาย' },
    { fullName: 'นายธนกร รุ่งเรือง', email: 'thanakorn-bad-email', phone: '089-100-2003', role: 'พนักงานทั่วไป', dept: 'บัญชี' },
    { fullName: 'นางสาวมณีรัตน์ ใจงาม', email: 'maneerat.j@company.co.th', phone: '089-100-2004', role: 'พนักงานทั่วไป', dept: 'ฝ่ายบุคคล' },
    { fullName: 'นายศุภชัย ชัยชนะ', email: 'supachai.c@company.co.th', phone: '089-100-2005', role: 'หัวหน้างาน', dept: 'ปฏิบัติการ' },
    { fullName: 'นางสาวอารยา ศรีสุข', email: 'admin.demo@lowcode.local', phone: '089-100-2006', role: 'พนักงานทั่วไป', dept: 'ไอที' },
  ]);
  const buffer = await wb.xlsx.writeBuffer();
  reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  reply.header('Content-Disposition', 'attachment; filename="new_employees_dummy.xlsx"');
  return reply.send(Buffer.from(buffer));
});

// Live Dummy Enterprise Platform Dashboard UI at http://localhost:4100/
app.get('/', async (_req, reply) => {
  reply.type('text/html; charset=utf-8');
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Dummy Enterprise Low-code Server (:4100)</title>
  <style>
    * { box-sizing: border-box; font-family: Inter, -apple-system, "Segoe UI", "Noto Sans Thai", sans-serif; }
    body { margin: 0; background: #020617; color: #e2e8f0; padding: 18px; }
    .wrap { max-width: 1360px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
    .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 14px; padding: 14px 16px; }
    .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
    h1 { margin: 0; font-size: 18px; color: #fff; display: flex; align-items: center; gap: 8px; }
    h2 { margin: 0 0 10px 0; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #94a3b8; display: flex; align-items: center; justify-content: space-between; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
    @media (max-width: 960px) { .kpi-grid { grid-template-columns: repeat(2, 1fr); } }
    .kpi { background: #0b1224; border: 1px solid #1e293b; border-radius: 12px; padding: 12px 14px; }
    .kpi-label { font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: .04em; }
    .kpi-val { font-size: 22px; font-weight: 800; color: #f8fafc; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .kpi-sub { font-size: 11px; color: #64748b; margin-top: 4px; display: flex; flex-wrap: wrap; gap: 6px; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 700; }
    .ok { background: rgba(16,185,129,.18); color: #34d399; border: 1px solid rgba(16,185,129,.35); }
    .err { background: rgba(244,63,94,.18); color: #fb7185; border: 1px solid rgba(244,63,94,.35); }
    .info { background: rgba(56,189,248,.16); color: #38bdf8; border: 1px solid rgba(56,189,248,.35); }
    .warn { background: rgba(245,158,11,.18); color: #fbbf24; border: 1px solid rgba(245,158,11,.35); }
    .purp { background: rgba(168,85,247,.18); color: #c084fc; border: 1px solid rgba(168,85,247,.35); }
    .m-GET { background: rgba(56,189,248,.18); color: #38bdf8; }
    .m-POST { background: rgba(16,185,129,.2); color: #34d399; }
    .m-PUT { background: rgba(168,85,247,.22); color: #d8b4fe; }
    .m-PATCH { background: rgba(245,158,11,.2); color: #fbbf24; }
    .m-DELETE { background: rgba(244,63,94,.22); color: #fda4af; }
    .pulse { animation: glow 1s ease-in-out infinite alternate; }
    @keyframes glow { from { box-shadow: 0 0 6px rgba(56,189,248,.35); border-color: #38bdf8; } to { box-shadow: 0 0 18px rgba(56,189,248,.8); border-color: #7dd3fc; } }
    button, a.btn { cursor: pointer; border-radius: 8px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; padding: 6px 11px; font-size: 12px; font-weight: 600; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
    button:hover, a.btn:hover { background: #334155; }
    button.danger { background: rgba(225,29,72,.2); border-color: rgba(244,63,94,.5); color: #fda4af; }
    a.primary { background: #4f46e5; border-color: #6366f1; color: #fff; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #1e293b; vertical-align: middle; }
    th { color: #94a3b8; font-size: 10px; text-transform: uppercase; position: sticky; top: 0; background: #0f172a; }
    code { font-family: ui-monospace, Consolas, monospace; background: #020617; padding: 2px 5px; border-radius: 5px; color: #7dd3fc; font-size: 10.5px; }
    .grid { display: grid; grid-template-columns: 1.35fr 1fr; gap: 14px; }
    @media (max-width: 1024px) { .grid { grid-template-columns: 1fr; } }
    select { background: #020617; color: #e2e8f0; border: 1px solid #334155; border-radius: 6px; padding: 5px 8px; font-size: 12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card row">
      <div>
        <h1>Dummy Enterprise Platform Server <span class="badge ok">LIVE :4100</span> <span id="profileBadge" class="badge info">realistic</span></h1>
        <div style="margin-top:5px;font-size:12px;color:#94a3b8">
          ใช้คู่กับ <a href="http://127.0.0.1:4000" target="_blank" style="color:#818cf8">API Ops Flow (:4000)</a> ·
          Header: <code>X-API-Key: ${VALID_API_KEY}</code> ·
          Internal URL: <code>http://mock-lowcode-api:4100</code>
        </div>
      </div>
      <div class="row" style="gap:8px">
        <a class="btn primary" href="/sample.xlsx">Sample .xlsx</a>
        <label style="font-size:12px;color:#cbd5e1">Speed Profile:
          <select id="profileSel">
            <option value="instant">Instant (0ms)</option>
            <option value="realistic">Realistic ERP (200–980ms)</option>
            <option value="slow_erp">Slow DB (500–1,900ms)</option>
            <option value="extreme_chaos">Extreme Chaos (1–2.9s + 429/503)</option>
          </select>
        </label>
        <label style="font-size:12px;color:#cbd5e1;display:inline-flex;align-items:center;gap:4px">
          <input type="checkbox" id="errToggle" /> Force Chaos 429/503
        </label>
        <button class="danger" id="resetBtn">Reset All</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi" id="inFlightCard">
        <div class="kpi-label">Active In-Flight Concurrent</div>
        <div class="kpi-val" id="kpiInFlight">0</div>
        <div class="kpi-sub">Peak Concurrent: <strong id="kpiPeak" style="color:#38bdf8">0</strong></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Total API Calls & Methods</div>
        <div class="kpi-val" id="kpiTotalReqs">0</div>
        <div class="kpi-sub" id="kpiMethods"></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Server Latency (Avg / P95 / Max)</div>
        <div class="kpi-val" id="kpiLatency">0 ms</div>
        <div class="kpi-sub">P50: <span id="kpiP50">0ms</span> · P95: <span id="kpiP95">0ms</span> · Max: <span id="kpiMax">0ms</span></div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Stateful Entities & Ledger</div>
        <div class="kpi-val"><span id="kpiUsers">1</span> <span style="font-size:13px;color:#94a3b8">users</span></div>
        <div class="kpi-sub">Deleted: <strong id="kpiDeleted" style="color:#fda4af">0</strong> · Settled: <strong id="kpiSettled" style="color:#34d399">฿0</strong></div>
      </div>
    </div>

    <div class="card" style="font-size:11.5px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <strong style="color:#94a3b8">Full Stateful CRUD + ERP:</strong>
      <code>GET /api/v1/users</code>
      <code>POST /api/v1/users</code>
      <code>PUT /api/v1/users/:id</code>
      <code>PATCH /api/v1/users/:id</code>
      <code>DELETE /api/v1/users/:id</code>
      <code>POST /api/v1/users/:id/roles</code>
      <code>POST /api/v1/transactions/settle</code>
      <code>GET /api/v1/metrics</code>
    </div>

    <div class="grid">
      <div class="card">
        <h2><span>Live Stateful Users (<span id="userCount">0</span>)</span><span style="font-size:11px;color:#64748b">Shows live version (v1→v3), last method, balance & status</span></h2>
        <div style="overflow:auto;max-height:420px">
          <table>
            <thead><tr><th>ID / Email</th><th>Ver & Last Op</th><th>Dept / Tier / Status</th><th>Balance</th><th>Roles</th></tr></thead>
            <tbody id="usersBody"></tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h2><span>Live Incoming API Calls (Last 80)</span><span style="font-size:11px;color:#64748b">Auto-refresh 750ms</span></h2>
        <div style="overflow:auto;max-height:420px">
          <table>
            <thead><tr><th>Time</th><th>Op</th><th>Status</th><th>ms</th><th>Detail</th></tr></thead>
            <tbody id="logsBody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <h2><span>ERP Ledger Settlements (<span id="ledgerCount">0</span>)</span><span style="font-size:11px;color:#64748b">Idempotent transactions updating user balances on server</span></h2>
      <div style="overflow:auto;max-height:200px">
        <table>
          <thead><tr><th>Tx ID</th><th>User</th><th>Amount</th><th>Before → After</th><th>Idempotency Key</th><th>Status</th></tr></thead>
          <tbody id="ledgerBody"></tbody>
        </table>
      </div>
    </div>
  </div>
  <script>
    const profileSel = document.getElementById('profileSel');
    const errToggle = document.getElementById('errToggle');
    const resetBtn = document.getElementById('resetBtn');

    async function updateCfg() {
      await fetch('/_dashboard/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ latencyProfile: profileSel.value, simulateRandom429: errToggle.checked })
      });
      await refresh();
    }
    profileSel.onchange = updateCfg;
    errToggle.onchange = updateCfg;
    resetBtn.onclick = async () => {
      await fetch('/_dashboard/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      await refresh();
    };

    async function refresh() {
      try {
        const data = await (await fetch('/_dashboard/state')).json();
        const m = data.metrics;
        document.getElementById('userCount').textContent = data.users.length;
        document.getElementById('ledgerCount').textContent = m.ledgerCount;
        document.getElementById('profileBadge').textContent = m.latencyProfile;
        profileSel.value = data.config.latencyProfile;
        errToggle.checked = Boolean(data.config.simulateRandom429);

        const inF = document.getElementById('inFlightCard');
        document.getElementById('kpiInFlight').textContent = m.inFlight;
        document.getElementById('kpiPeak').textContent = m.peakInFlight;
        if (m.inFlight > 0) inF.classList.add('pulse'); else inF.classList.remove('pulse');

        document.getElementById('kpiTotalReqs').textContent = m.totalRequests;
        document.getElementById('kpiMethods').innerHTML = ['GET','POST','PUT','PATCH','DELETE']
          .map(k => '<span class="badge m-' + k + '">' + k + ' ' + (m.byMethod[k] || 0) + '</span>').join('');

        document.getElementById('kpiLatency').textContent = m.latency.avgMs + ' ms';
        document.getElementById('kpiP50').textContent = m.latency.p50Ms + 'ms';
        document.getElementById('kpiP95').textContent = m.latency.p95Ms + 'ms';
        document.getElementById('kpiMax').textContent = m.latency.maxMs + 'ms';

        document.getElementById('kpiUsers').textContent = m.usersCount;
        document.getElementById('kpiDeleted').textContent = m.deletedCount;
        document.getElementById('kpiSettled').textContent = '฿' + Number(m.totalSettledAmount || 0).toLocaleString();

        document.getElementById('usersBody').innerHTML = data.users.map(u => \`
          <tr>
            <td><code>\${u.id}</code><div style="color:#e2e8f0;margin-top:2px">\${u.email}</div><div style="color:#64748b;font-size:10px">\${u.profile?.firstName || ''} \${u.profile?.lastName || ''}</div></td>
            <td><span class="badge purp">v\${u.version}</span> <span class="badge m-\${u.lastMethod}">\${u.lastMethod}</span><div style="color:#64748b;font-size:10px;margin-top:2px">\${u.updateCount} edits</div></td>
            <td><span class="badge info">\${u.departmentCode}</span> <span class="badge warn">\${u.tier}</span> <span class="badge \${u.status === 'ACTIVE' ? 'ok' : 'err'}">\${u.status}</span></td>
            <td style="font-variant-numeric:tabular-nums;color:#34d399;font-weight:700">฿\${Number(u.balance || 0).toLocaleString()}</td>
            <td style="color:#cbd5e1">\${(u.roles || []).join(', ')}</td>
          </tr>\`).join('');

        document.getElementById('logsBody').innerHTML = data.requestLogs.length === 0
          ? '<tr><td colspan="5" style="color:#64748b;text-align:center;padding:24px">รอรับ Request จาก API Ops Flow...</td></tr>'
          : data.requestLogs.map(l => \`
          <tr>
            <td style="color:#64748b;white-space:nowrap">\${l.time}</td>
            <td style="white-space:nowrap"><span class="badge m-\${l.method}">\${l.method}</span> <code>\${l.url}</code></td>
            <td><span class="badge \${l.status < 300 ? 'ok' : 'err'}">\${l.status}</span></td>
            <td style="color:#fbbf24;font-variant-numeric:tabular-nums">\${l.latencyMs}ms</td>
            <td style="color:#cbd5e1">\${l.summary}</td>
          </tr>\`).join('');

        document.getElementById('ledgerBody').innerHTML = data.ledger.length === 0
          ? '<tr><td colspan="6" style="color:#64748b;text-align:center;padding:16px">ยังไม่มีรายการ Settlement</td></tr>'
          : data.ledger.map(t => \`
          <tr>
            <td><code>\${t.txId}</code></td>
            <td>\${t.email}</td>
            <td style="color:#fbbf24;font-weight:700">฿\${Number(t.amount).toLocaleString()}</td>
            <td style="font-variant-numeric:tabular-nums">฿\${Number(t.balanceBefore).toLocaleString()} → <strong style="color:#34d399">฿\${Number(t.balanceAfter).toLocaleString()}</strong></td>
            <td><code>\${t.idempotencyKey || '-'}</code></td>
            <td><span class="badge \${t.status === 'SETTLED' ? 'ok' : 'err'}">\${t.status}</span></td>
          </tr>\`).join('');
      } catch {}
    }
    refresh();
    setInterval(refresh, 750);
  </script>
</body>
</html>`;
});

app.get('/api/v1/departments', async (req) => {
  recordLog('GET', '/api/v1/departments', 200, getElapsed(req), `${DEPARTMENTS.length} departments`);
  return { status: 'ok', data: { items: DEPARTMENTS } };
});

app.get('/api/v1/users', async (req) => {
  const q = req.query as { limit?: string; email?: string; status?: string; departmentCode?: string };
  let list = users;
  if (q.email) {
    list = list.filter((u) => u.email.toLowerCase() === q.email!.toLowerCase());
  }
  if (q.status) {
    list = list.filter((u) => u.status.toUpperCase() === q.status!.toUpperCase());
  }
  if (q.departmentCode) {
    list = list.filter((u) => u.departmentCode === q.departmentCode);
  }
  const limit = q.limit ? Math.max(1, Number(q.limit)) : 100;
  recordLog('GET', req.url, 200, getElapsed(req), `Returned ${Math.min(limit, list.length)} user(s)`);
  return {
    status: 'ok',
    data: {
      total: list.length,
      items: list.slice(0, limit),
    },
  };
});

app.get('/api/v1/users/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    recordLog('GET', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }
  recordLog('GET', req.url, 200, getElapsed(req), `${user.email} (v${user.version})`);
  return { status: 'ok', data: user };
});

app.post('/api/v1/users', async (req, reply) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const profile = (body.profile ?? {}) as Record<string, unknown>;
  const firstName = typeof profile.firstName === 'string' ? profile.firstName.trim() : '';
  const lastName = typeof profile.lastName === 'string' ? profile.lastName.trim() : '';

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    recordLog('POST', req.url, 400, getElapsed(req), `Invalid email "${email}"`);
    return reply.code(400).send({
      status: 'error',
      code: 'INVALID_EMAIL',
      message: `Invalid or missing email: "${email}"`,
    });
  }

  if (!firstName) {
    recordLog('POST', req.url, 400, getElapsed(req), `Missing profile.firstName (${email})`);
    return reply.code(400).send({
      status: 'error',
      code: 'MISSING_FIRST_NAME',
      message: 'profile.firstName is required',
    });
  }

  const dup = users.find((u) => u.email.toLowerCase() === email.toLowerCase());
  if (dup) {
    recordLog('POST', req.url, 409, getElapsed(req), `Duplicate email "${email}"`);
    return reply.code(409).send({
      status: 'error',
      code: 'DUPLICATE_EMAIL',
      message: `User with email "${email}" already exists (${dup.id})`,
    });
  }

  const now = new Date().toISOString();
  const creditLimit = typeof body.creditLimit === 'number' && Number.isFinite(body.creditLimit) ? body.creditLimit : 50000;
  const balance = typeof body.balance === 'number' && Number.isFinite(body.balance) ? body.balance : creditLimit;
  const tierRaw = typeof body.tier === 'string' ? body.tier.toUpperCase() : 'STANDARD';
  const tier: MockUser['tier'] =
    tierRaw === 'VIP' || tierRaw === 'ENTERPRISE' ? tierRaw : 'STANDARD';
  const statusRaw = typeof body.status === 'string' ? body.status.toUpperCase() : 'ACTIVE';
  const status: MockUser['status'] =
    statusRaw === 'SUSPENDED' || statusRaw === 'TERMINATED' || statusRaw === 'ARCHIVED'
      ? statusRaw
      : 'ACTIVE';

  const created: MockUser = {
    id: `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    email: email.toLowerCase(),
    profile: {
      firstName,
      lastName,
      phone: typeof profile.phone === 'string' ? profile.phone : undefined,
    },
    roles: Array.isArray(body.roles)
      ? body.roles.map(String)
      : typeof body.roles === 'string' && body.roles
        ? [body.roles]
        : ['ROLE_USER'],
    departmentCode: typeof body.departmentCode === 'string' ? body.departmentCode : 'DEPT_GENERAL',
    tier,
    status,
    creditLimit,
    balance,
    riskScore: typeof body.riskScore === 'number' ? body.riskScore : 0,
    version: 1,
    updateCount: 0,
    lastMethod: 'POST',
    isActive: typeof body.isActive === 'boolean' ? body.isActive : status === 'ACTIVE',
    tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    auditTrail: [{ at: now, method: 'POST', summary: `Created (${tier}, ฿${balance})` }],
    createdAt: now,
    updatedAt: now,
  };

  users.push(created);
  recordLog('POST', req.url, 201, getElapsed(req), `Created ${created.email} (v1 · ${created.tier})`);
  return reply.code(201).send({
    status: 'ok',
    message: 'User created successfully',
    data: created,
  });
});

// PUT: Full Resource Replacement with Optional Optimistic Locking (`expectedVersion`)
app.put('/api/v1/users/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    recordLog('PUT', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.expectedVersion === 'number' && body.expectedVersion !== user.version) {
    recordLog(
      'PUT',
      req.url,
      409,
      getElapsed(req),
      `Version conflict on ${user.email}: expected v${body.expectedVersion}, actual v${user.version}`
    );
    return reply.code(409).send({
      status: 'error',
      code: 'VERSION_CONFLICT',
      message: `Optimistic lock failed: expected v${body.expectedVersion}, current is v${user.version}`,
    });
  }

  const email = typeof body.email === 'string' ? body.email.trim() : user.email;
  const profile = (body.profile ?? {}) as Record<string, unknown>;
  const firstName =
    typeof profile.firstName === 'string' ? profile.firstName.trim() : user.profile.firstName;
  const lastName =
    typeof profile.lastName === 'string' ? profile.lastName.trim() : user.profile.lastName;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    recordLog('PUT', req.url, 400, getElapsed(req), `Invalid PUT email "${email}"`);
    return reply.code(400).send({ status: 'error', code: 'INVALID_EMAIL', message: `Invalid email "${email}"` });
  }

  const now = new Date().toISOString();
  user.email = email.toLowerCase();
  user.profile = {
    firstName,
    lastName,
    phone: typeof profile.phone === 'string' ? profile.phone : user.profile.phone,
  };
  if (typeof body.departmentCode === 'string') user.departmentCode = body.departmentCode;
  if (Array.isArray(body.roles)) user.roles = body.roles.map(String);
  if (typeof body.tier === 'string') {
    const t = body.tier.toUpperCase();
    if (t === 'STANDARD' || t === 'VIP' || t === 'ENTERPRISE') user.tier = t;
  }
  if (typeof body.status === 'string') {
    const s = body.status.toUpperCase();
    if (s === 'ACTIVE' || s === 'SUSPENDED' || s === 'TERMINATED' || s === 'ARCHIVED') {
      user.status = s;
    }
  }
  if (typeof body.creditLimit === 'number') user.creditLimit = body.creditLimit;
  if (typeof body.balance === 'number') user.balance = body.balance;
  if (typeof body.riskScore === 'number') user.riskScore = body.riskScore;
  if (typeof body.isActive === 'boolean') user.isActive = body.isActive;
  if (Array.isArray(body.tags)) user.tags = body.tags.map(String);

  user.version += 1;
  user.updateCount += 1;
  user.lastMethod = 'PUT';
  user.updatedAt = now;
  user.auditTrail.unshift({
    at: now,
    method: 'PUT',
    summary: `Full replace -> v${user.version} (${user.tier}/${user.status}, ฿${user.balance})`,
  });
  if (user.auditTrail.length > 15) user.auditTrail.pop();

  recordLog(
    'PUT',
    req.url,
    200,
    getElapsed(req),
    `Replaced ${user.email} -> v${user.version} (${user.tier}, ฿${user.balance})`
  );
  return { status: 'ok', message: 'User replaced (PUT)', data: user };
});

// PATCH: Partial Update (supports creditDelta, tier, status, riskScore, profile, tags, dept)
app.patch('/api/v1/users/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    recordLog('PATCH', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const changed: string[] = [];

  if (typeof body.departmentCode === 'string') {
    user.departmentCode = body.departmentCode;
    changed.push(`dept=${body.departmentCode}`);
  }
  if (typeof body.isActive === 'boolean') {
    user.isActive = body.isActive;
    changed.push(`active=${body.isActive}`);
  }
  if (Array.isArray(body.roles)) {
    user.roles = body.roles.map(String);
    changed.push(`roles=${user.roles.length}`);
  }
  if (typeof body.tier === 'string') {
    const t = body.tier.toUpperCase();
    if (t === 'STANDARD' || t === 'VIP' || t === 'ENTERPRISE') {
      user.tier = t;
      changed.push(`tier=${t}`);
    }
  }
  if (typeof body.status === 'string') {
    const s = body.status.toUpperCase();
    if (s === 'ACTIVE' || s === 'SUSPENDED' || s === 'TERMINATED' || s === 'ARCHIVED') {
      user.status = s;
      changed.push(`status=${s}`);
    }
  }
  if (typeof body.creditLimit === 'number') {
    user.creditLimit = body.creditLimit;
    changed.push(`limit=${body.creditLimit}`);
  }
  if (typeof body.balance === 'number') {
    user.balance = body.balance;
    changed.push(`bal=${body.balance}`);
  }
  if (typeof body.creditDelta === 'number') {
    user.balance = Math.round((user.balance + body.creditDelta) * 100) / 100;
    changed.push(`delta=${body.creditDelta >= 0 ? '+' : ''}${body.creditDelta}`);
  }
  if (typeof body.riskScore === 'number') {
    user.riskScore = body.riskScore;
    changed.push(`risk=${body.riskScore}`);
  }
  if (Array.isArray(body.tags)) {
    user.tags = body.tags.map(String);
    changed.push(`tags=${user.tags.length}`);
  }
  if (body.profile && typeof body.profile === 'object') {
    const p = body.profile as Record<string, unknown>;
    if (typeof p.firstName === 'string') user.profile.firstName = p.firstName;
    if (typeof p.lastName === 'string') user.profile.lastName = p.lastName;
    if (typeof p.phone === 'string') user.profile.phone = p.phone;
    changed.push('profile');
  }

  const now = new Date().toISOString();
  user.version += 1;
  user.updateCount += 1;
  user.lastMethod = 'PATCH';
  user.updatedAt = now;
  const changeSummary = changed.length > 0 ? changed.join(', ') : 'touched';
  user.auditTrail.unshift({
    at: now,
    method: 'PATCH',
    summary: `Patched v${user.version}: ${changeSummary}`,
  });
  if (user.auditTrail.length > 15) user.auditTrail.pop();

  recordLog('PATCH', req.url, 200, getElapsed(req), `Updated ${user.email} -> v${user.version} (${changeSummary})`);
  return { status: 'ok', data: user };
});

// DELETE: Hard Delete or Soft Archive (`?soft=true`)
app.delete('/api/v1/users/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const q = req.query as { soft?: string };
  const idx = users.findIndex((u) => u.id === id);
  if (idx === -1) {
    recordLog('DELETE', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }

  if (q.soft === 'true') {
    const user = users[idx];
    const now = new Date().toISOString();
    user.status = 'ARCHIVED';
    user.isActive = false;
    user.version += 1;
    user.updateCount += 1;
    user.lastMethod = 'DELETE';
    user.updatedAt = now;
    user.auditTrail.unshift({ at: now, method: 'DELETE', summary: 'Soft-archived user' });
    recordLog('DELETE', req.url, 200, getElapsed(req), `Soft-archived ${user.email} (v${user.version})`);
    return { status: 'ok', deletedId: id, mode: 'soft', data: user };
  }

  const [removed] = users.splice(idx, 1);
  deletedCount += 1;
  recordLog('DELETE', req.url, 200, getElapsed(req), `Hard-deleted ${removed.email}`);
  return { status: 'ok', deletedId: id, mode: 'hard', email: removed.email };
});

app.post('/api/v1/users/:id/roles', async (req, reply) => {
  const { id } = req.params as { id: string };
  const body = (req.body ?? {}) as { role?: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    recordLog('POST', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }
  const now = new Date().toISOString();
  if (body.role && !user.roles.includes(body.role)) {
    user.roles.push(body.role);
    user.version += 1;
    user.updateCount += 1;
    user.updatedAt = now;
    user.auditTrail.unshift({ at: now, method: 'POST', summary: `Added role ${body.role}` });
  }
  recordLog('POST', req.url, 200, getElapsed(req), `Role ${body.role ?? ''} -> ${user.email} (v${user.version})`);
  return reply.code(200).send({ status: 'ok', data: user });
});

app.delete('/api/v1/users/:id/roles/:role', async (req, reply) => {
  const { id, role } = req.params as { id: string; role: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    recordLog('DELETE', req.url, 404, getElapsed(req), `User ${id} not found`);
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }
  user.roles = user.roles.filter((r) => r !== role);
  user.version += 1;
  user.updateCount += 1;
  user.updatedAt = new Date().toISOString();
  recordLog('DELETE', req.url, 200, getElapsed(req), `Revoked role ${role} from ${user.email}`);
  return { status: 'ok', data: user };
});

// Stateful ERP Ledger Settlement (with X-Idempotency-Key deduplication!)
app.post('/api/v1/transactions/settle', async (req, reply) => {
  const idemKey =
    typeof req.headers['x-idempotency-key'] === 'string'
      ? req.headers['x-idempotency-key'].trim()
      : undefined;

  if (idemKey && idempotencyCache.has(idemKey)) {
    const cached = idempotencyCache.get(idemKey)!;
    recordLog('POST', req.url, cached.status, getElapsed(req), `Idempotent replay (${idemKey})`);
    return reply.code(cached.status).send({
      ...(cached.payload as Record<string, unknown>),
      idempotentReplay: true,
    });
  }

  const body = (req.body ?? {}) as {
    userId?: string;
    email?: string;
    amount?: number;
    type?: 'DEBIT' | 'CREDIT' | 'SETTLEMENT';
    signature?: string;
  };
  const user = body.userId
    ? users.find((u) => u.id === body.userId)
    : body.email
      ? users.find((u) => u.email.toLowerCase() === body.email!.toLowerCase())
      : undefined;

  if (!user) {
    recordLog('POST', req.url, 404, getElapsed(req), `Settlement user not found`);
    return reply.code(404).send({ status: 'error', code: 'USER_NOT_FOUND', message: 'Target user not found' });
  }

  const amount = Number(body.amount ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    recordLog('POST', req.url, 400, getElapsed(req), `Invalid amount ${body.amount}`);
    return reply.code(400).send({ status: 'error', code: 'INVALID_AMOUNT', message: 'Amount must be > 0' });
  }

  const txType = body.type === 'CREDIT' || body.type === 'DEBIT' ? body.type : 'SETTLEMENT';
  const before = user.balance;
  const after = txType === 'CREDIT' ? Math.round((before + amount) * 100) / 100 : Math.round((before - amount) * 100) / 100;

  if (txType !== 'CREDIT' && after < 0) {
    const rejected: LedgerTransaction = {
      txId: `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      idempotencyKey: idemKey,
      userId: user.id,
      email: user.email,
      amount,
      type: txType,
      signature: body.signature,
      balanceBefore: before,
      balanceAfter: before,
      status: 'REJECTED',
      createdAt: new Date().toISOString(),
    };
    ledger.unshift(rejected);
    recordLog('POST', req.url, 422, getElapsed(req), `Insufficient funds for ${user.email} (฿${amount} > ฿${before})`);
    return reply.code(422).send({
      status: 'error',
      code: 'INSUFFICIENT_FUNDS',
      message: `Insufficient balance: requested ฿${amount}, available ฿${before}`,
      data: rejected,
    });
  }

  const now = new Date().toISOString();
  user.balance = after;
  user.version += 1;
  user.updateCount += 1;
  user.updatedAt = now;
  user.auditTrail.unshift({
    at: now,
    method: 'POST',
    summary: `Settled ${txType} ฿${amount} (฿${before} -> ฿${after})`,
  });

  const tx: LedgerTransaction = {
    txId: `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    idempotencyKey: idemKey,
    userId: user.id,
    email: user.email,
    amount,
    type: txType,
    signature: body.signature,
    balanceBefore: before,
    balanceAfter: after,
    status: 'SETTLED',
    createdAt: now,
  };
  ledger.unshift(tx);

  const responsePayload = { status: 'ok', data: tx, userBalance: after, userVersion: user.version };
  if (idemKey) {
    idempotencyCache.set(idemKey, { status: 201, payload: responsePayload });
  }
  recordLog(
    'POST',
    req.url,
    201,
    getElapsed(req),
    `Settled ฿${amount} for ${user.email} (฿${before} -> ฿${after})`
  );
  return reply.code(201).send(responsePayload);
});

app.get('/api/v1/transactions', async (req) => {
  recordLog('GET', req.url, 200, getElapsed(req), `${ledger.length} transaction(s)`);
  return { status: 'ok', data: { total: ledger.length, items: ledger.slice(0, 100) } };
});

app.post('/api/v1/reset', async () => {
  resetMetricsAndData();
  return { status: 'ok', remaining: users.length };
});

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(
    `[Mock Low-code API] Enterprise Dashboard & API listening on http://localhost:${PORT} (profile=${latencyProfile}, X-API-Key=${VALID_API_KEY})`
  );
});
