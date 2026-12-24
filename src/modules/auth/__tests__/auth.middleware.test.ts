import test, { before, after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import '../../payments/__tests__/testEnv.ts';
import express from 'express';
import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../../config/db.ts';
import { requireAuth, requireRole } from '../../../middlewares/auth.ts';
import { errorHandler } from '../../../middlewares/errorHandler.ts';
import usersRouter from '../../users/users.routes.ts';
import { startTestJwks, authHeader, type TestAuthContext } from '../../payments/__tests__/authTestUtils.ts';

const makeApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', usersRouter);
  app.get('/api/v1/protected', requireAuth, (_req, res) => res.json({ success: true, data: { ok: true } }));
  app.get('/api/v1/admin-only', requireAuth, requireRole('ADMIN'), (_req, res) => res.json({ success: true, data: { ok: true } }));
  app.get('/api/v1/manager-only', requireAuth, requireRole('STORE_MANAGER'), (_req, res) => res.json({ success: true, data: { ok: true } }));
  app.get('/api/v1/customer-only', requireAuth, requireRole('CUSTOMER'), (_req, res) => res.json({ success: true, data: { ok: true } }));
  app.use(errorHandler);
  return app;
};

const listen = (app: express.Express) => new Promise<import('http').Server>((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});

let authCtx: TestAuthContext;
let mongoAvailable = false;
let skipReason = '';

const canConnect = async () => {
  try {
    await mongoClient.connect();
    await db.command({ ping: 1 });
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
  }
};

const seedUser = async (overrides: Partial<{ _id: ObjectId; role: 'CUSTOMER'|'STORE_MANAGER'|'ADMIN'; status: 'ACTIVE'|'INACTIVE'|'SUSPENDED'; assignedStoreId: any; name: string; email: string; image: string | null }> = {}) => {
  const doc = {
    _id: overrides._id ?? new ObjectId(),
    name: overrides.name ?? 'Test User',
    email: overrides.email ?? `user+${Date.now()}-${Math.random().toString(16).slice(2)}@test.local`,
    image: overrides.image ?? null,
    role: overrides.role ?? 'CUSTOMER',
    status: overrides.status ?? 'ACTIVE',
    assignedStoreId: overrides.assignedStoreId ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db.collection(process.env.BETTER_AUTH_USER_COLLECTION || 'user').insertOne(doc);
  return doc;
};

before(async () => {
  authCtx = await startTestJwks();
  process.env.BETTER_AUTH_BASE_URL = authCtx.issuer;
  process.env.BETTER_AUTH_URL = authCtx.issuer;
  process.env.BETTER_AUTH_JWT_ISSUER = authCtx.issuer;
  process.env.BETTER_AUTH_JWT_AUDIENCE = authCtx.audience;

  const conn = await canConnect();
  if (!conn.ok) {
    skipReason = `MongoDB not reachable (${conn.reason}).`;
    return;
  }
  mongoAvailable = true;
});

beforeEach(async (t) => {
  if (!mongoAvailable) {
    (t as TestContext).skip(skipReason);
    return;
  }
  const collections = await db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
});

after(async () => {
  await authCtx?.close();
  if (mongoAvailable) await mongoClient.close();
});

test('rejects unauthenticated request', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/protected`);
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally { server.close(); }
});

test('rejects invalid token signature', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE' });
  const token = await authCtx.signAccessToken({ sub: user._id.toHexString() });
  const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(tampered) });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally { server.close(); }
});

test('rejects expired token', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE' });
  const token = await authCtx.signAccessToken({ sub: user._id.toHexString(), expiresInSeconds: -60 });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally { server.close(); }
});

test('rejects wrong issuer/audience token', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE' });
  const token = await authCtx.signAccessToken({ sub: user._id.toHexString(), issuer: 'http://evil.example', audience: 'http://evil.example' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally { server.close(); }
});

test('accepts valid authenticated request and returns /users/me profile', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE', name: 'Alice', email: 'alice@test.local' });
  const token = await authCtx.signAccessToken({ sub: user._id.toHexString(), role: 'CUSTOMER', status: 'ACTIVE' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/users/me`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.data.id, user._id.toHexString());
    assert.equal(body.data.role, 'CUSTOMER');
    assert.equal(body.data.status, 'ACTIVE');
    assert.equal(body.data.email, 'alice@test.local');
  } finally { server.close(); }
});

test('enforces role restrictions (customer cannot access admin route)', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE' });
  const token = await authCtx.signAccessToken({ sub: user._id.toHexString() });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/admin-only`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'FORBIDDEN');
  } finally { server.close(); }
});

test('allows admin on admin route and manager on manager route', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const admin = await seedUser({ role: 'ADMIN', status: 'ACTIVE' });
  const manager = await seedUser({ role: 'STORE_MANAGER', status: 'ACTIVE', assignedStoreId: new ObjectId().toHexString() });
  const adminToken = await authCtx.signAccessToken({ sub: admin._id.toHexString() });
  const managerToken = await authCtx.signAccessToken({ sub: manager._id.toHexString() });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const adminRes = await fetch(`http://127.0.0.1:${port}/api/v1/admin-only`, { headers: authHeader(adminToken) });
    assert.equal(adminRes.status, 200);
    const managerRes = await fetch(`http://127.0.0.1:${port}/api/v1/manager-only`, { headers: authHeader(managerToken) });
    assert.equal(managerRes.status, 200);
  } finally { server.close(); }
});

test('rejects inactive/suspended users even with valid token', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const inactive = await seedUser({ role: 'CUSTOMER', status: 'INACTIVE' });
  const suspended = await seedUser({ role: 'CUSTOMER', status: 'SUSPENDED' });
  const inactiveToken = await authCtx.signAccessToken({ sub: inactive._id.toHexString() });
  const suspendedToken = await authCtx.signAccessToken({ sub: suspended._id.toHexString() });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const r1 = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(inactiveToken) });
    const b1 = await r1.json() as any;
    assert.equal(r1.status, 403);
    assert.equal(b1.error.code, 'ACCOUNT_INACTIVE');
    const r2 = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(suspendedToken) });
    const b2 = await r2.json() as any;
    assert.equal(r2.status, 403);
    assert.equal(b2.error.code, 'ACCOUNT_INACTIVE');
  } finally { server.close(); }
});

test('refreshes cached JWKS on unknown kid (key rotation)', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const user = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE' });
  const oldToken = await authCtx.signAccessToken({ sub: user._id.toHexString(), kid: 'test-key-1' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    // Populate the JWKS cache with test-key-1 first.
    const first = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(oldToken) });
    assert.equal(first.status, 200);

    await authCtx.addKey('test-key-2');
    const rotatedToken = await authCtx.signAccessToken({ sub: user._id.toHexString(), kid: 'test-key-2' });
    const second = await fetch(`http://127.0.0.1:${port}/api/v1/protected`, { headers: authHeader(rotatedToken) });
    assert.equal(second.status, 200);
  } finally { server.close(); }
});

test('ignores forged x-user-* headers (no token => unauthenticated)', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/admin-only`, {
      headers: {
        'x-user-id': new ObjectId().toHexString(),
        'x-user-role': 'ADMIN',
        'x-user-status': 'ACTIVE',
        'x-user-assigned-store-id': new ObjectId().toHexString(),
      },
    });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally { server.close(); }
});

test('ignores forged x-user-* headers when valid token belongs to different user/role', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const customer = await seedUser({ role: 'CUSTOMER', status: 'ACTIVE', name: 'Real Customer' });
  const admin = await seedUser({ role: 'ADMIN', status: 'ACTIVE', name: 'Real Admin' });
  const customerToken = await authCtx.signAccessToken({ sub: customer._id.toHexString() });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/users/me`, {
      headers: {
        ...authHeader(customerToken),
        'x-user-id': admin._id.toHexString(),
        'x-user-role': 'ADMIN',
        'x-user-status': 'ACTIVE',
      },
    });
    const body = await res.json() as any;
    assert.equal(res.status, 200);
    assert.equal(body.data.id, customer._id.toHexString());
    assert.equal(body.data.role, 'CUSTOMER');
    assert.equal(body.data.name, 'Real Customer');
  } finally { server.close(); }
});
