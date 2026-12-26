import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import type { Express } from 'express';
import { ObjectId } from 'mongodb';

process.env.MONGODB_URI ||= 'mongodb://localhost:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME ||= 'greenbasket_phase23_test';
process.env.NODE_ENV = 'test';
process.env.BETTER_AUTH_SECRET ||= 'test-better-auth-secret-please-replace-32-chars';
process.env.BETTER_AUTH_BASE_URL ||= 'http://127.0.0.1:5203';

const BASE_URL = process.env.BETTER_AUTH_BASE_URL;
const USER_COLLECTION = process.env.BETTER_AUTH_USER_COLLECTION || 'user';

type Role = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';

interface TestUser {
  id: ObjectId;
  email: string;
  token: string;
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

const createUser = async (role: Role): Promise<TestUser> => {
  const email = `phase23_${role.toLowerCase()}_${randomUUID()}@example.com`;
  const response = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      name: `Test ${role}`,
      email,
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

  if (role !== 'CUSTOMER') {
    await db.collection(USER_COLLECTION).updateOne({ _id: id }, { $set: { role } });
  }

  return { id, email, token: tokenBody.token };
};

interface SeedPaymentOptions {
  status: string;
  amountMinor?: number;
  createdAt: Date;
  verifiedAt?: Date | null;
  orderId?: ObjectId;
  customerId?: ObjectId;
}

const seedTransaction = async (
  customer: TestUser,
  options: SeedPaymentOptions,
): Promise<{ paymentId: ObjectId; orderId: ObjectId }> => {
  const orderId = options.orderId ?? new ObjectId();
  const paymentId = new ObjectId();
  const transactionId = `TXN-${randomUUID()}`;
  const now = options.createdAt;

  if (!options.orderId) {
    await db.collection('orders').insertOne({
      _id: orderId,
      orderNumber: `GB-${paymentId.toHexString().slice(-8).toUpperCase()}`,
      checkoutGroupId: null,
      customerId: options.customerId ?? customer.id,
      storeId: new ObjectId(),
      items: [],
      delivery: {
        customerName: 'Test Customer',
        contactNumber: '01700000000',
        address: 'House 1, Road 2, Dhaka',
      },
      subtotalMinor: options.amountMinor ?? 12500,
      discountMinor: 0,
      deliveryFeeMinor: 0,
      totalMinor: options.amountMinor ?? 12500,
      paymentMethod: 'SSLCOMMERZ',
      paymentStatus: options.status === 'PAID' ? 'PAID' : 'PENDING',
      status: options.status === 'PAID' ? 'DELIVERED' : 'PENDING',
      statusHistory: [],
      createdAt: now,
      updatedAt: now,
      cancelledAt: null,
    });
  }

  await db.collection('payments').insertOne({
    _id: paymentId,
    orderId,
    customerId: options.customerId ?? customer.id,
    transactionId,
    amountMinor: options.amountMinor ?? 12500,
    currency: 'BDT',
    status: options.status,
    createdAt: now,
    updatedAt: now,
    verifiedAt: options.verifiedAt ?? null,
  });

  return { paymentId, orderId };
};

const get = async (path: string, token?: string) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

before(async () => {
  const dbModule = await import('../../src/config/db.ts');
  db = dbModule.default;
  disconnectFromMongoDB = dbModule.disconnectFromMongoDB;
  await dbModule.connectToMongoDB();

  app = (await import('../../src/app.ts')).default;
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(5203, () => resolve(listener));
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
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
  if (disconnectFromMongoDB) {
    await disconnectFromMongoDB();
  }
});

test('GET /admin/transactions returns OpenAPI Transaction shape enriched from orders and customers', async () => {
  const admin = await createUser('ADMIN');
  const customer = await createUser('CUSTOMER');
  const createdAt = new Date('2026-01-15T10:00:00.000Z');
  const verifiedAt = new Date('2026-01-15T10:05:00.000Z');
  const { paymentId, orderId } = await seedTransaction(customer, {
    status: 'PAID',
    amountMinor: 25000,
    createdAt,
    verifiedAt,
  });

  const order = await db.collection('orders').findOne({ _id: orderId });
  const { status, body } = await get('/api/v1/admin/transactions', admin.token);

  assert.equal(status, 200);
  assert.equal(body.success, true);
  const list = body.data as Array<Record<string, unknown>>;
  assert.equal(list.length, 1);
  const tx = list[0];

  assert.deepEqual(
    Object.keys(tx).sort(),
    [
      'amountMinor',
      'createdAt',
      'currency',
      'customerEmail',
      'customerId',
      'customerName',
      'orderId',
      'orderNumber',
      'paymentId',
      'paymentMethod',
      'paymentStatus',
      'transactionId',
      'verifiedAt',
    ],
  );
  assert.equal(tx.paymentId, paymentId.toHexString());
  assert.equal(tx.orderId, orderId.toHexString());
  assert.equal(tx.orderNumber, order!.orderNumber);
  assert.equal(tx.customerId, customer.id.toHexString());
  assert.equal(tx.customerName, 'Test CUSTOMER');
  assert.equal(tx.customerEmail, customer.email);
  assert.equal(tx.amountMinor, 25000);
  assert.equal(tx.currency, 'BDT');
  assert.equal(tx.paymentStatus, 'PAID');
  assert.equal(tx.paymentMethod, 'SSLCOMMERZ');
  assert.equal('status' in tx, false);
  assert.equal(tx.createdAt, createdAt.toISOString());
  assert.equal(tx.verifiedAt, verifiedAt.toISOString());

  assert.deepEqual(body.meta, { page: 1, limit: 20, totalItems: 1, totalPages: 1 });
});

test('GET /admin/transactions filters by status/date range, orders newest first and paginates', async () => {
  const admin = await createUser('ADMIN');
  const customer = await createUser('CUSTOMER');

  const olderPaid = await seedTransaction(customer, {
    status: 'PAID',
    createdAt: new Date('2026-02-01T10:00:00.000Z'),
    verifiedAt: new Date('2026-02-01T10:01:00.000Z'),
  });
  const newerPaid = await seedTransaction(customer, {
    status: 'PAID',
    createdAt: new Date('2026-02-10T10:00:00.000Z'),
    verifiedAt: new Date('2026-02-10T10:01:00.000Z'),
  });
  await seedTransaction(customer, {
    status: 'FAILED',
    createdAt: new Date('2026-02-05T10:00:00.000Z'),
  });

  const paid = await get('/api/v1/admin/transactions?status=PAID', admin.token);
  assert.equal(paid.status, 200);
  const paidList = paid.body.data as Array<Record<string, unknown>>;
  assert.equal(paidList.length, 2);
  assert.equal(paidList[0].paymentId, newerPaid.paymentId.toHexString());
  assert.equal(paidList[1].paymentId, olderPaid.paymentId.toHexString());

  const firstPage = await get('/api/v1/admin/transactions?status=PAID&page=1&limit=1', admin.token);
  assert.equal(firstPage.status, 200);
  const firstPageList = firstPage.body.data as Array<Record<string, unknown>>;
  assert.equal(firstPageList.length, 1);
  assert.equal(firstPageList[0].paymentId, newerPaid.paymentId.toHexString());
  assert.deepEqual(firstPage.body.meta, { page: 1, limit: 1, totalItems: 2, totalPages: 2 });

  const secondPage = await get('/api/v1/admin/transactions?status=PAID&page=2&limit=1', admin.token);
  assert.equal(secondPage.status, 200);
  const secondPageList = secondPage.body.data as Array<Record<string, unknown>>;
  assert.equal(secondPageList.length, 1);
  assert.equal(secondPageList[0].paymentId, olderPaid.paymentId.toHexString());

  const from = encodeURIComponent('2026-02-04T00:00:00.000Z');
  const to = encodeURIComponent('2026-02-06T00:00:00.000Z');
  const range = await get(`/api/v1/admin/transactions?from=${from}&to=${to}`, admin.token);
  assert.equal(range.status, 200);
  const rangeList = range.body.data as Array<Record<string, unknown>>;
  assert.equal(rangeList.length, 1);
  assert.equal(rangeList[0].paymentStatus, 'FAILED');
});

test('GET /admin/transactions handles missing order/customer enrichment and empty results', async () => {
  const admin = await createUser('ADMIN');
  const customer = await createUser('CUSTOMER');
  const orphanOrderId = new ObjectId();
  const orphanPaymentId = new ObjectId();

  await db.collection('payments').insertOne({
    _id: orphanPaymentId,
    orderId: orphanOrderId,
    customerId: new ObjectId(),
    transactionId: 'TXN-ORPHAN',
    amountMinor: 5000,
    currency: 'BDT',
    status: 'PENDING',
    createdAt: new Date('2026-03-01T00:00:00.000Z'),
    updatedAt: new Date('2026-03-01T00:00:00.000Z'),
    verifiedAt: null,
  });

  const { status, body } = await get('/api/v1/admin/transactions', admin.token);
  assert.equal(status, 200);
  const list = body.data as Array<Record<string, unknown>>;
  assert.equal(list.length, 1);
  assert.equal(list[0].paymentId, orphanPaymentId.toHexString());
  assert.equal(list[0].orderNumber, '');
  assert.equal('customerName' in list[0], false);
  assert.equal('customerEmail' in list[0], false);
  assert.equal('paymentMethod' in list[0], false);
  assert.equal(list[0].verifiedAt, null);

  const empty = await get('/api/v1/admin/transactions?status=REFUNDED', admin.token);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data, []);
  assert.deepEqual(empty.body.meta, { page: 1, limit: 20, totalItems: 0, totalPages: 0 });

  // Ensure the customer fixture did not accidentally leave an order/payment pair behind.
  assert.equal(await db.collection('payments').countDocuments({ customerId: customer.id }), 0);
});

test('GET /admin/transactions enforces RBAC and validates filters', async () => {
  const admin = await createUser('ADMIN');
  const customer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');

  const unauthenticated = await get('/api/v1/admin/transactions');
  assert.equal(unauthenticated.status, 401);
  assert.equal((unauthenticated.body.error as Record<string, unknown>).code, 'UNAUTHENTICATED');

  for (const actor of [customer, manager]) {
    const forbidden = await get('/api/v1/admin/transactions', actor.token);
    assert.equal(forbidden.status, 403);
    assert.equal((forbidden.body.error as Record<string, unknown>).code, 'FORBIDDEN');
  }

  const badStatus = await get('/api/v1/admin/transactions?status=NOPE', admin.token);
  assert.equal(badStatus.status, 400);
  assert.equal((badStatus.body.error as Record<string, unknown>).code, 'VALIDATION_ERROR');

  const badRange = await get(
    '/api/v1/admin/transactions?from=2026-02-10T00:00:00.000Z&to=2026-02-01T00:00:00.000Z',
    admin.token,
  );
  assert.equal(badRange.status, 400);

  const unknownField = await get('/api/v1/admin/transactions?foo=bar', admin.token);
  assert.equal(unknownField.status, 400);
});
