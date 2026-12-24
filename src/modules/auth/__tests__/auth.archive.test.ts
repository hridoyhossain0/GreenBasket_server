import test, { before, after, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import '../../payments/__tests__/testEnv.ts';
import express from 'express';
import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../../config/db.ts';
import { assertReplicaSet, ensureAllIndexes, resetDb, seedStore, seedUser } from '../../payments/__tests__/helpers.ts';
import { startTestJwks, authHeader, type TestAuthContext } from '../../payments/__tests__/authTestUtils.ts';

// Dynamic import after env bootstrap
const { default: router } = await import('../../../route/index.ts');
const { errorHandler } = await import('../../../middlewares/errorHandler.ts');

const makeApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', router);
  app.use(errorHandler);
  return app;
};

const listen = (app: express.Express) => new Promise<import('http').Server>((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});

let authCtx: TestAuthContext;
let mongoAvailable = false;
let skipReason = '';

before(async () => {
  authCtx = await startTestJwks();
  process.env.BETTER_AUTH_BASE_URL = authCtx.issuer;
  process.env.BETTER_AUTH_URL = authCtx.issuer;
  process.env.BETTER_AUTH_JWT_ISSUER = authCtx.issuer;
  process.env.BETTER_AUTH_JWT_AUDIENCE = authCtx.audience;

  try {
    await mongoClient.connect();
    await db.command({ ping: 1 });
    await assertReplicaSet();
    await ensureAllIndexes();
    mongoAvailable = true;
  } catch (error) {
    skipReason = `MongoDB replica set not reachable (${error instanceof Error ? error.message : String(error)}).`;
  }
});

beforeEach(async (t) => {
  if (!mongoAvailable) {
    (t as TestContext).skip(skipReason);
    return;
  }
  await resetDb();
});

after(async () => {
  await authCtx?.close();
  if (mongoAvailable) {
    await db.dropDatabase();
    await mongoClient.close();
  }
});

test('existing marketplace routes remain compatible with JWT auth', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const store = await seedStore({ managerId: new ObjectId(), name: 'Compatible Store' });
  const customer = await seedUser({ name: 'Compat Customer' });
  const token = await authCtx.signAccessToken({ sub: customer._id.toHexString(), role: 'CUSTOMER', status: 'ACTIVE' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const publicRes = await fetch(`http://127.0.0.1:${port}/api/v1/stores`);
    assert.equal(publicRes.status, 200);
    const publicBody = await publicRes.json() as any;
    assert.ok(Array.isArray(publicBody.data));
    assert.ok(publicBody.data.some((s: any) => s.id === store._id.toHexString()));

    const cartRes = await fetch(`http://127.0.0.1:${port}/api/v1/cart`, { headers: authHeader(token) });
    assert.equal(cartRes.status, 200);
    const cartBody = await cartRes.json() as any;
    assert.equal(cartBody.success, true);
    assert.equal(cartBody.data.items.length, 0);

    const ordersRes = await fetch(`http://127.0.0.1:${port}/api/v1/orders/me`, { headers: authHeader(token) });
    assert.equal(ordersRes.status, 200);
    const ordersBody = await ordersRes.json() as any;
    assert.equal(ordersBody.success, true);
    assert.ok(Array.isArray(ordersBody.data));
  } finally { server.close(); }
});

test('manager with invalid store assignment is denied by existing store guard', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const manager = await seedUser({ name: 'Unassigned Manager' });
  await db.collection(process.env.BETTER_AUTH_USER_COLLECTION || 'user').updateOne(
    { _id: manager._id },
    { $set: { role: 'STORE_MANAGER', status: 'ACTIVE', assignedStoreId: null } },
  );
  const token = await authCtx.signAccessToken({ sub: manager._id.toHexString(), role: 'STORE_MANAGER', status: 'ACTIVE' });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/manager/store`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'NO_STORE_ASSIGNED');
  } finally { server.close(); }
});

test('manager assignedStoreId mismatch with stores.managerId is denied', async (t) => {
  if (!mongoAvailable) return (t as TestContext).skip(skipReason);
  const manager = await seedUser({ name: 'Mismatched Manager' });
  const otherManagerId = new ObjectId();
  const store = await seedStore({ managerId: otherManagerId });
  await db.collection(process.env.BETTER_AUTH_USER_COLLECTION || 'user').updateOne(
    { _id: manager._id },
    { $set: { role: 'STORE_MANAGER', status: 'ACTIVE', assignedStoreId: store._id.toHexString() } },
  );
  const token = await authCtx.signAccessToken({ sub: manager._id.toHexString(), role: 'STORE_MANAGER', status: 'ACTIVE', assignedStoreId: store._id.toHexString() });
  const server = await listen(makeApp());
  const port = (server.address() as any).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/manager/store`, { headers: authHeader(token) });
    const body = await res.json() as any;
    assert.equal(res.status, 403);
    assert.equal(body.error.code, 'NO_STORE_ASSIGNED');
  } finally { server.close(); }
});
