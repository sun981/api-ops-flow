import Fastify from 'fastify';
import cors from '@fastify/cors';

const PORT = Number(process.env.MOCK_PORT ?? 4100);
const VALID_API_KEY = process.env.MOCK_API_KEY ?? 'demo-secret-key-2026';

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
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

const users: MockUser[] = [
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
];

const app = Fastify({ logger: false });
await app.register(cors, { origin: true });

app.addHook('preHandler', async (req, reply) => {
  if (req.url === '/health') return;
  const apiKey = req.headers['x-api-key'];
  if (apiKey !== VALID_API_KEY) {
    return reply.code(401).send({
      status: 'error',
      code: 'UNAUTHORIZED',
      message: 'Missing or invalid X-API-Key header',
    });
  }
});

app.get('/health', async () => ({ ok: true, service: 'mock-lowcode-api', usersCount: users.length }));

app.get('/api/v1/users', async (req) => {
  const q = req.query as { limit?: string; email?: string };
  let list = users;
  if (q.email) {
    list = users.filter((u) => u.email.toLowerCase() === q.email!.toLowerCase());
  }
  const limit = q.limit ? Math.max(1, Number(q.limit)) : 50;
  return {
    status: 'ok',
    data: {
      total: list.length,
      items: list.slice(0, limit),
    },
  };
});

app.post('/api/v1/users', async (req, reply) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const profile = (body.profile ?? {}) as Record<string, unknown>;
  const firstName = typeof profile.firstName === 'string' ? profile.firstName.trim() : '';
  const lastName = typeof profile.lastName === 'string' ? profile.lastName.trim() : '';

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply.code(400).send({
      status: 'error',
      code: 'INVALID_EMAIL',
      message: `Invalid or missing email: "${email}"`,
    });
  }

  if (!firstName) {
    return reply.code(400).send({
      status: 'error',
      code: 'MISSING_FIRST_NAME',
      message: 'profile.firstName is required',
    });
  }

  const dup = users.find((u) => u.email.toLowerCase() === email.toLowerCase());
  if (dup) {
    return reply.code(409).send({
      status: 'error',
      code: 'DUPLICATE_EMAIL',
      message: `User with email "${email}" already exists (${dup.id})`,
    });
  }

  const now = new Date().toISOString();
  const created: MockUser = {
    id: `usr_${Date.now().toString(36)}_${users.length + 1}`,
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
    isActive: typeof body.isActive === 'boolean' ? body.isActive : true,
    createdAt: now,
    updatedAt: now,
  };

  users.push(created);
  return reply.code(201).send({
    status: 'ok',
    message: 'User created successfully',
    data: created,
  });
});

app.post('/api/v1/users/:id/roles', async (req, reply) => {
  const { id } = req.params as { id: string };
  const body = (req.body ?? {}) as { role?: string };
  const user = users.find((u) => u.id === id);
  if (!user) {
    return reply.code(404).send({ status: 'error', message: `User ${id} not found` });
  }
  if (body.role && !user.roles.includes(body.role)) {
    user.roles.push(body.role);
    user.updatedAt = new Date().toISOString();
  }
  return reply.code(200).send({ status: 'ok', data: user });
});

app.post('/api/v1/reset', async () => {
  users.splice(1);
  return { status: 'ok', remaining: users.length };
});

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(`[Mock Low-code API] Listening on http://localhost:${PORT} (X-API-Key: ${VALID_API_KEY})`);
});
