import test, { before, after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import './testEnv.ts';
import express from 'express';
import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../../config/db.ts';
import { paymentsRouter } from '../payments.routes.ts';
import { errorHandler } from '../../../middlewares/errorHandler.ts';
import { parseSslcommerzCallbackPayload } from '../payments.validation.ts';
import { startTestJwks, authHeader, type TestAuthContext } from './authTestUtils.ts';

const makeApp = () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/v1', paymentsRouter);
  app.use(errorHandler);
  return app;
};

const listen = (app: express.Express) =>
  new Promise<import('http').Server>((resolve) => {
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

const seedUser = async (role: 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN' = 'CUSTOMER', status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' = 'ACTIVE') => {
  const doc = {
    _id: new ObjectId(),
    name: 'Test User',
    email: `user+${Date.now()}-${Math.random().toString(16).slice(2)}@test.local`,
    role,
    status,
    assignedStoreId: null,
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

test('initiate route requires auth', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally {
    server.close();
  }
});

test('initiate route rejects non-customer role (real JWT)', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const admin = await seedUser('ADMIN', 'ACTIVE');
  const token = await authCtx.signAccessToken({ sub: admin._id.toHexString(), role: 'ADMIN', status: 'ACTIVE' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-key-12345', ...authHeader(token) },
      body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'FORBIDDEN');
  } finally {
    server.close();
  }
});

test('initiate route requires Idempotency-Key when authenticated customer (real JWT)', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const customer = await seedUser('CUSTOMER', 'ACTIVE');
  const token = await authCtx.signAccessToken({ sub: customer._id.toHexString(), role: 'CUSTOMER', status: 'ACTIVE' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/sslcommerz/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeader(token) },
      body: JSON.stringify({ orderId: '507f1f77bcf86cd799439011' })
    });
    const body = await res.json() as any;
    assert.equal(res.status, 400);
    assert.equal(body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  } finally {
    server.close();
  }
});

test('status route requires auth', async (t) => {
  if (!mongoAvailable) return t.skip(skipReason);
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/507f1f77bcf86cd799439011/status`);
    const body = await res.json() as any;
    assert.equal(res.status, 401);
    assert.equal(body.error.code, 'UNAUTHENTICATED');
  } finally {
    server.close();
  }
});

test('parseSslcommerzCallbackPayload safely extracts only expected fields from mixed shapes', async () => {
  const parsed = parseSslcommerzCallbackPayload({
    tran_id: ['GBP-' + 'a'.repeat(24), 'ignored'],
    val_id: ' VAL ',
    amount: '180.00',
    currency: 'BDT',
    risk_level: '0',
    status: 'VALID',
    injected: { bad: true },
  } as any);
  assert.deepEqual(parsed, {
    tran_id: 'GBP-' + 'a'.repeat(24),
    val_id: 'VAL',
    amount: '180.00',
    currency: 'BDT',
    risk_level: '0',
    status: 'VALID',
  });
});
