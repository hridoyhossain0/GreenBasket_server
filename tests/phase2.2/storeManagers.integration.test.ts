import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';

// Set test defaults before dynamically importing app/config modules (they read env at import time).
process.env.MONGODB_URI ||= 'mongodb://localhost:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME ||= 'greenbasket_phase22_test';
process.env.NODE_ENV = 'test';
process.env.BETTER_AUTH_SECRET ||= 'test-better-auth-secret-please-replace-32-chars';
process.env.BETTER_AUTH_BASE_URL ||= 'http://127.0.0.1:5202';

const BASE_URL = process.env.BETTER_AUTH_BASE_URL;
const USER_COLLECTION = process.env.BETTER_AUTH_USER_COLLECTION || 'user';

type Role = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
type Status = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

interface TestUser {
  id: ObjectId;
  token: string;
  cookie: string;
}

let app: Express;
let server: Server;
let db: Awaited<typeof import('../../src/config/db.ts')>['default'];
let disconnectFromMongoDB: Awaited<typeof import('../../src/config/db.ts')>['disconnectFromMongoDB'];

const CLEARED_COLLECTIONS = [
  USER_COLLECTION,
  'session',
  'account',
  'verification',
  'stores',
  'categories',
  'products',
  'carts',
  'orders',
  'payments',
  'auditLogs',
  'checkoutIdempotencyKeys',
];

const clearCollections = async () => {
  await Promise.all(
    [...new Set(CLEARED_COLLECTIONS)].map((name) => db.collection(name).deleteMany({})),
  );
};

const createUser = async (
  role: Role,
  options: { status?: Status; assignedStoreId?: ObjectId | null } = {},
): Promise<TestUser> => {
  const response = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      name: `Test ${role}`,
      email: `phase22_${role.toLowerCase()}_${randomUUID()}@example.com`,
      password: 'Password123!',
      role: 'CUSTOMER',
    }),
  });
  if (response.status !== 200) {
    assert.fail(`sign-up failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { user: { id: string } };
  const id = new ObjectId(body.user.id);

  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const tokenResponse = await fetch(`${BASE_URL}/api/auth/token`, {
    headers: { cookie, origin: BASE_URL },
  });
  if (tokenResponse.status !== 200) {
    assert.fail(`JWT issuance failed (${tokenResponse.status}): ${await tokenResponse.text()}`);
  }
  const tokenBody = (await tokenResponse.json()) as { token: string };

  // Seed privileged roles / statuses after JWT issuance so inactive test users still get a real JWT.
  const updates: Record<string, unknown> = {};
  if (role !== 'CUSTOMER') updates.role = role;
  if (options.status !== undefined) updates.status = options.status;
  if (options.assignedStoreId !== undefined) updates.assignedStoreId = options.assignedStoreId;
  if (Object.keys(updates).length > 0) {
    await db.collection(USER_COLLECTION).updateOne({ _id: id }, { $set: updates });
  }

  return { id, token: tokenBody.token, cookie };
};

const get = async (path: string, token?: string) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

const patch = async (path: string, body: unknown, token?: string) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

const assertUserShape = (user: Record<string, unknown>) => {
  assert.deepEqual(
    Object.keys(user).sort(),
    ['assignedStoreId', 'createdAt', 'email', 'id', 'image', 'name', 'role', 'status', 'updatedAt'],
  );
  assert.match(String(user.id), /^[a-fA-F0-9]{24}$/);
  assert.equal(typeof user.name, 'string');
  assert.equal(typeof user.email, 'string');
  assert.ok(user.image === null || typeof user.image === 'string');
  assert.match(String(user.role), /^(CUSTOMER|STORE_MANAGER|ADMIN)$/);
  assert.match(String(user.status), /^(ACTIVE|INACTIVE|SUSPENDED)$/);
  assert.ok(user.assignedStoreId === null || typeof user.assignedStoreId === 'string');
  assert.match(String(user.createdAt), /^\d{4}-\d{2}-\d{2}T/);
  assert.match(String(user.updatedAt), /^\d{4}-\d{2}-\d{2}T/);
};

before(async () => {
  const dbModule = await import('../../src/config/db.ts');
  db = dbModule.default;
  disconnectFromMongoDB = dbModule.disconnectFromMongoDB;
  await dbModule.connectToMongoDB();

  app = (await import('../../src/app.ts')).default;
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(5202, () => resolve(listener));
  });
});

beforeEach(async () => {
  await clearCollections();
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  } else if (server) {
    // Server was created but not listening; ensure it's closed.
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
  if (disconnectFromMongoDB) {
    await disconnectFromMongoDB();
  }
});

test('GET /admin/store-managers returns only managers in exact User shape with no sensitive fields', async () => {
  const admin = await createUser('ADMIN');
  const storeId = new ObjectId();
  const managerA = await createUser('STORE_MANAGER', { assignedStoreId: storeId });
  const managerB = await createUser('STORE_MANAGER', { status: 'INACTIVE' });
  await createUser('CUSTOMER');

  const { status, body } = await get('/api/v1/admin/store-managers', admin.token);

  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal('meta' in body, false);
  const data = body.data as Array<Record<string, unknown>>;
  assert.equal(data.length, 2);
  const ids = data.map((user) => user.id).sort();
  assert.deepEqual(ids, [managerA.id.toHexString(), managerB.id.toHexString()].sort());
  for (const user of data) {
    assertUserShape(user);
    assert.equal('passwordHash' in user, false);
    assert.equal('salt' in user, false);
  }
  const a = data.find((user) => user.id === managerA.id.toHexString())!;
  assert.equal(a.status, 'ACTIVE');
  assert.equal(a.assignedStoreId, storeId.toHexString());
  const b = data.find((user) => user.id === managerB.id.toHexString())!;
  assert.equal(b.status, 'INACTIVE');
  assert.equal(b.assignedStoreId, null);
});

test('GET /admin/store-managers returns empty array when no managers exist', async () => {
  const admin = await createUser('ADMIN');
  const { status, body } = await get('/api/v1/admin/store-managers', admin.token);

  assert.equal(status, 200);
  assert.deepEqual(body.data, []);
});

test('PATCH status updates ACTIVE/INACTIVE/SUSPENDED, writes audit entry, and is idempotent', async () => {
  const admin = await createUser('ADMIN');
  const manager = await createUser('STORE_MANAGER');

  const inactive = await patch(
    `/api/v1/admin/store-managers/${manager.id.toHexString()}/status`,
    { status: 'INACTIVE' },
    admin.token,
  );
  assert.equal(inactive.status, 200);
  assert.equal(inactive.body.success, true);
  assertUserShape(inactive.body.data as Record<string, unknown>);
  assert.equal((inactive.body.data as Record<string, unknown>).status, 'INACTIVE');
  const storedInactive = await db.collection(USER_COLLECTION).findOne({ _id: manager.id });
  assert.equal(storedInactive?.status, 'INACTIVE');

  const sameStatus = await patch(
    `/api/v1/admin/store-managers/${manager.id.toHexString()}/status`,
    { status: 'INACTIVE' },
    admin.token,
  );
  assert.equal(sameStatus.status, 200);
  assert.equal((sameStatus.body.data as Record<string, unknown>).status, 'INACTIVE');

  const suspended = await patch(
    `/api/v1/admin/store-managers/${manager.id.toHexString()}/status`,
    { status: 'SUSPENDED' },
    admin.token,
  );
  assert.equal(suspended.status, 200);
  assert.equal((suspended.body.data as Record<string, unknown>).status, 'SUSPENDED');

  const reactivated = await patch(
    `/api/v1/admin/store-managers/${manager.id.toHexString()}/status`,
    { status: 'ACTIVE' },
    admin.token,
  );
  assert.equal(reactivated.status, 200);
  assert.equal((reactivated.body.data as Record<string, unknown>).status, 'ACTIVE');

  const audits = await db.collection('auditLogs')
    .find({ targetType: 'user', targetId: manager.id.toHexString() })
    .sort({ createdAt: 1 })
    .toArray();
  assert.equal(audits.length, 3); // Same-status repeat produced no duplicate audit entry.
  assert.deepEqual(
    audits.map((entry) => entry.safeMetadata),
    [
      { previousStatus: 'ACTIVE', nextStatus: 'INACTIVE' },
      { previousStatus: 'INACTIVE', nextStatus: 'SUSPENDED' },
      { previousStatus: 'SUSPENDED', nextStatus: 'ACTIVE' },
    ],
  );
  for (const entry of audits) {
    assert.equal(entry.actorId, admin.id.toHexString());
    assert.equal(entry.actorRole, 'ADMIN');
    assert.equal(entry.action, 'STORE_MANAGER_STATUS_UPDATED');
    assert.equal('email' in entry, false);
    assert.deepEqual(
      Object.keys(entry.safeMetadata as Record<string, unknown>).sort(),
      ['nextStatus', 'previousStatus'],
    );
  }
});

test('deactivated manager is rejected immediately on JWT API and token endpoints without deleting history', async () => {
  const admin = await createUser('ADMIN');
  const manager = await createUser('STORE_MANAGER');
  const storeId = new ObjectId();
  await db.collection('stores').insertOne({
    name: 'Test Store',
    slug: `store-${randomUUID()}`,
    address: '123 Example Street',
    contactNumber: '+8801700000000',
    managerId: manager.id,
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.collection(USER_COLLECTION).updateOne(
    { _id: manager.id },
    { $set: { assignedStoreId: storeId } },
  );

  const customerId = (await createUser('CUSTOMER')).id;
  const now = new Date();
  await db.collection('orders').insertOne({
    orderNumber: `GB-${randomUUID().slice(0, 12).toUpperCase()}`,
    checkoutGroupId: null,
    customerId,
    storeId,
    items: [],
    delivery: { customerName: 'Customer', contactNumber: '+8801700000000', address: 'Test address' },
    subtotalMinor: 10_000,
    discountMinor: 0,
    deliveryFeeMinor: 6_000,
    totalMinor: 16_000,
    paymentMethod: 'COD',
    paymentStatus: 'PAID',
    status: 'DELIVERED',
    statusHistory: [{ status: 'DELIVERED', changedBy: 'SYSTEM', changedAt: now }],
    createdAt: now,
    updatedAt: now,
    cancelledAt: null,
  });
  await db.collection('payments').insertOne({
    orderId: new ObjectId(),
    customerId,
    gateway: 'SSLCOMMERZ',
    transactionId: `GBP-${randomUUID().replace(/-/g, '').slice(0, 24)}`,
    gatewaySessionKey: null,
    amountMinor: 16_000,
    currency: 'BDT',
    status: 'PAID',
    verifiedAt: now,
    gatewayPayloadReference: null,
    callbackEvents: [],
    createdAt: now,
    updatedAt: now,
  });

  const disabled = await patch(
    `/api/v1/admin/store-managers/${manager.id.toHexString()}/status`,
    { status: 'INACTIVE' },
    admin.token,
  );
  assert.equal(disabled.status, 200);

  const api = await get('/api/v1/manager/overview', manager.token);
  assert.equal(api.status, 403);
  assert.equal((api.body.error as Record<string, unknown>).code, 'ACCOUNT_INACTIVE');

  const tokenRes = await fetch(`${BASE_URL}/api/auth/token`, {
    headers: { cookie: manager.cookie, origin: BASE_URL },
  });
  assert.equal(tokenRes.status, 403);
  assert.equal(((await tokenRes.json()) as { error: { code: string } }).error.code, 'ACCOUNT_INACTIVE');

  const getSessionRes = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { cookie: manager.cookie, origin: BASE_URL },
  });
  assert.equal(getSessionRes.status, 403);

  assert.equal(await db.collection('orders').countDocuments({}), 1);
  assert.equal(await db.collection('payments').countDocuments({}), 1);
});

test('security: unauthenticated and non-admin callers are blocked on both endpoints', async () => {
  const managerId = new ObjectId().toHexString();
  const customer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');

  for (const path of ['/api/v1/admin/store-managers', `/api/v1/admin/store-managers/${managerId}/status`]) {
    const unauth = path.includes('/status')
      ? await patch(path, { status: 'INACTIVE' })
      : await get(path);
    assert.equal(unauth.status, 401, path);
    assert.equal((unauth.body.error as Record<string, unknown>).code, 'UNAUTHENTICATED');

    for (const actor of [customer, manager]) {
      const denied = path.includes('/status')
        ? await patch(path, { status: 'INACTIVE' }, actor.token)
        : await get(path, actor.token);
      assert.equal(denied.status, 403, path);
      assert.equal((denied.body.error as Record<string, unknown>).code, 'FORBIDDEN');
    }
  }
});

test('security: non-manager targets, self-target, and invalid inputs are rejected', async () => {
  const admin = await createUser('ADMIN');
  const customer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');
  const statusPath = (userId: string) => `/api/v1/admin/store-managers/${userId}/status`;

  const missing = await patch(statusPath(new ObjectId().toHexString()), { status: 'INACTIVE' }, admin.token);
  assert.equal(missing.status, 404);
  assert.equal((missing.body.error as Record<string, unknown>).code, 'MANAGER_NOT_FOUND');

  const notManager = await patch(statusPath(customer.id.toHexString()), { status: 'INACTIVE' }, admin.token);
  assert.equal(notManager.status, 404);
  assert.equal((notManager.body.error as Record<string, unknown>).code, 'MANAGER_NOT_FOUND');

  const otherAdmin = await createUser('ADMIN');
  const targetAdmin = await patch(statusPath(otherAdmin.id.toHexString()), { status: 'INACTIVE' }, admin.token);
  assert.equal(targetAdmin.status, 404);
  assert.equal((targetAdmin.body.error as Record<string, unknown>).code, 'MANAGER_NOT_FOUND');

  const self = await patch(statusPath(admin.id.toHexString()), { status: 'INACTIVE' }, admin.token);
  assert.equal(self.status, 403);
  assert.equal((self.body.error as Record<string, unknown>).code, 'FORBIDDEN');

  const badId = await patch(statusPath('not-an-object-id'), { status: 'INACTIVE' }, admin.token);
  assert.equal(badId.status, 400);
  assert.equal((badId.body.error as Record<string, unknown>).code, 'VALIDATION_ERROR');

  const invalidBodies: unknown[] = [
    {},
    { status: 'active' },
    { status: 'DELETED' },
    { status: null },
    { status: 'ACTIVE', role: 'ADMIN' },
    { status: 'ACTIVE', $set: { status: 'INACTIVE' } },
    [],
  ];
  for (const body of invalidBodies) {
    const response = await patch(statusPath(manager.id.toHexString()), body, admin.token);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((response.body.error as Record<string, unknown>).code, 'VALIDATION_ERROR');
  }

  const nonObjectJson = await patch(statusPath(manager.id.toHexString()), '"INACTIVE"', admin.token);
  assert.equal(nonObjectJson.status, 400);
  assert.equal((nonObjectJson.body.error as Record<string, unknown>).code, 'INVALID_JSON');

  const invalidJson = await patch(statusPath(manager.id.toHexString()), '{bad-json', admin.token);
  assert.equal(invalidJson.status, 400);
  assert.equal((invalidJson.body.error as Record<string, unknown>).code, 'INVALID_JSON');

  const unchanged = await db.collection(USER_COLLECTION).findOne({ _id: manager.id });
  assert.equal(unchanged?.status, 'ACTIVE');
  assert.equal(await db.collection('auditLogs').countDocuments({}), 0);
});

test('security: suspended admin with unexpired JWT is rejected with ACCOUNT_INACTIVE', async () => {
  const suspendedAdmin = await createUser('ADMIN', { status: 'SUSPENDED' });

  const list = await get('/api/v1/admin/store-managers', suspendedAdmin.token);
  assert.equal(list.status, 403);
  assert.equal((list.body.error as Record<string, unknown>).code, 'ACCOUNT_INACTIVE');

  const update = await patch(
    `/api/v1/admin/store-managers/${new ObjectId().toHexString()}/status`,
    { status: 'INACTIVE' },
    suspendedAdmin.token,
  );
  assert.equal(update.status, 403);
  assert.equal((update.body.error as Record<string, unknown>).code, 'ACCOUNT_INACTIVE');
});
