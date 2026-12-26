import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import { ObjectId } from 'mongodb';
import type { Express } from 'express';

// Set test defaults before dynamically importing app/config modules (they read env at import time).
process.env.MONGODB_URI ||= 'mongodb://localhost:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME ||= 'greenbasket_phase21_test';
process.env.NODE_ENV = 'test';
process.env.BETTER_AUTH_SECRET ||= 'test-better-auth-secret-please-replace-32-chars';
process.env.BETTER_AUTH_BASE_URL ||= 'http://127.0.0.1:5199';

const BASE_URL = process.env.BETTER_AUTH_BASE_URL;
const USER_COLLECTION = process.env.BETTER_AUTH_USER_COLLECTION || 'user';

type Role = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
type OrderStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PROCESSING'
  | 'READY_FOR_DELIVERY'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REJECTED';

interface TestUser {
  id: ObjectId;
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

const createUser = async (
  role: Role,
  options: { assignedStoreId?: ObjectId | null; status?: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' } = {},
): Promise<TestUser> => {
  const response = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      name: `Test ${role}`,
      email: `phase21_${role.toLowerCase()}_${randomUUID()}@example.com`,
      password: 'Password123!',
      // Public registration allows CUSTOMER only; privileged roles are seeded directly in the BA user collection.
      role: 'CUSTOMER',
    }),
  });
  if (response.status !== 200) {
    assert.fail(`sign-up failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { user: { id: string } };
  const id = new ObjectId(body.user.id);

  const updates: Record<string, unknown> = {};
  if (role === 'ADMIN' || role === 'STORE_MANAGER') updates.role = role;
  if (options.assignedStoreId !== undefined) updates.assignedStoreId = options.assignedStoreId;
  if (options.status !== undefined) updates.status = options.status;
  if (Object.keys(updates).length > 0) {
    await db.collection(USER_COLLECTION).updateOne({ _id: id }, { $set: updates });
  }

  // Obtain a real Better Auth JWT/JWKS token via the authenticated session cookie.
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const tokenResponse = await fetch(`${BASE_URL}/api/auth/token`, {
    headers: { cookie, origin: BASE_URL },
  });
  if (tokenResponse.status !== 200) {
    assert.fail(`JWT issuance failed (${tokenResponse.status}): ${await tokenResponse.text()}`);
  }
  const tokenBody = (await tokenResponse.json()) as { token: string };

  return { id, token: tokenBody.token };
};

const createStore = async (
  managerId: ObjectId | null,
  overrides: { status?: 'ACTIVE' | 'INACTIVE'; slug?: string } = {},
): Promise<ObjectId> => {
  const now = new Date();
  const result = await db.collection('stores').insertOne({
    name: `Store ${randomUUID()}`,
    slug: overrides.slug ?? `store-${randomUUID()}`,
    address: '123 Example Street',
    contactNumber: '+8801700000000',
    managerId,
    status: overrides.status ?? 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });
  return result.insertedId;
};

const createProduct = async (input: {
  storeId: ObjectId;
  stockQuantity: number;
  lowStockThreshold?: number;
  isActive?: boolean;
}): Promise<ObjectId> => {
  const now = new Date();
  const product: Record<string, unknown> = {
    storeId: input.storeId,
    categoryId: new ObjectId(),
    name: `Product ${randomUUID()}`,
    normalizedName: `product ${randomUUID()}`,
    description: 'Test product',
    image: { url: 'https://example.com/product.jpg', storageKey: null, altText: null },
    unit: 'piece',
    regularPriceMinor: 10_000,
    discountedPriceMinor: null,
    stockQuantity: input.stockQuantity,
    isActive: input.isActive ?? true,
    isFeatured: false,
    createdAt: now,
    updatedAt: now,
  };
  if (input.lowStockThreshold !== undefined) product.lowStockThreshold = input.lowStockThreshold;
  const result = await db.collection('products').insertOne(product as never);
  return result.insertedId;
};

const createOrder = async (input: {
  customerId: ObjectId;
  storeId: ObjectId;
  status: OrderStatus;
  totalMinor: number;
  createdAt?: Date;
}): Promise<ObjectId> => {
  const now = input.createdAt ?? new Date();
  const result = await db.collection('orders').insertOne({
    orderNumber: `GB-${randomUUID().slice(0, 12).toUpperCase()}`,
    checkoutGroupId: null,
    customerId: input.customerId,
    storeId: input.storeId,
    items: [
      {
        productId: new ObjectId(),
        productName: 'Test item',
        imageUrl: 'https://example.com/item.jpg',
        unit: 'piece',
        quantity: 1,
        unitPriceMinor: input.totalMinor,
        lineSubtotalMinor: input.totalMinor,
        discountMinor: 0,
        lineTotalMinor: input.totalMinor,
      },
    ],
    delivery: { customerName: 'Test Customer', contactNumber: '+8801700000000', address: 'Test address' },
    subtotalMinor: input.totalMinor,
    discountMinor: 0,
    deliveryFeeMinor: 0,
    totalMinor: input.totalMinor,
    paymentMethod: 'COD',
    paymentStatus: input.status === 'DELIVERED' ? 'PAID' : 'UNPAID',
    status: input.status,
    statusHistory: [{ status: input.status, changedBy: 'SYSTEM', changedAt: now }],
    createdAt: now,
    updatedAt: now,
    cancelledAt: null,
  });
  return result.insertedId;
};

const createPayment = async (input: {
  orderId: ObjectId;
  customerId: ObjectId;
  status: 'INITIATED' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  amountMinor: number;
}): Promise<void> => {
  const now = new Date();
  await db.collection('payments').insertOne({
    orderId: input.orderId,
    customerId: input.customerId,
    gateway: 'SSLCOMMERZ',
    transactionId: `TXN-${randomUUID()}`,
    gatewaySessionKey: null,
    amountMinor: input.amountMinor,
    currency: 'BDT',
    status: input.status,
    verifiedAt: input.status === 'PAID' ? now : null,
    gatewayPayloadReference: null,
    callbackEvents: [],
    createdAt: now,
    updatedAt: now,
  });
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
    const listener = app.listen(5199, () => resolve(listener));
  });
});

beforeEach(async () => {
  await clearCollections();
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await disconnectFromMongoDB();
});

test('customer overview: counts, recent full Order objects, tenant scoping, contract envelope', async () => {
  const customer = await createUser('CUSTOMER');
  const otherCustomer = await createUser('CUSTOMER');
  const storeId = await createStore(null);

  const baseTime = new Date('2026-01-01T00:00:00.000Z');
  for (const [index, status] of (
    ['PENDING', 'PENDING', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'CANCELLED', 'REJECTED', 'CONFIRMED'] as OrderStatus[]
  ).entries()) {
    await createOrder({
      customerId: customer.id,
      storeId,
      status,
      totalMinor: 10_000 + index,
      createdAt: new Date(baseTime.getTime() + index * 60_000),
    });
  }
  // Older orders beyond the 5-item recent window.
  await createOrder({
    customerId: customer.id,
    storeId,
    status: 'PENDING',
    totalMinor: 99_999,
    createdAt: new Date(baseTime.getTime() - 60_000),
  });
  await createOrder({
    customerId: otherCustomer.id,
    storeId,
    status: 'DELIVERED',
    totalMinor: 77_777,
    createdAt: new Date(baseTime.getTime() + 999_000),
  });

  const { status, body } = await get('/api/v1/customer/overview', customer.token);

  assert.equal(status, 200);
  assert.equal(body.success, true);
  const data = body.data as Record<string, unknown>;
  assert.equal(data.totalOrders, 9);
  assert.equal(data.pendingOrders, 3);
  assert.equal(data.completedOrders, 3);
  assert.equal(data.cancelledOrders, 2);

  const recentOrders = data.recentOrders as Array<Record<string, unknown>>;
  assert.equal(recentOrders.length, 5);
  for (const order of recentOrders) {
    assert.equal(order.customerId, customer.id.toHexString());
    for (const field of [
      'id', 'orderNumber', 'customerId', 'storeId', 'items', 'delivery',
      'subtotalMinor', 'discountMinor', 'deliveryFeeMinor', 'totalMinor',
      'paymentMethod', 'paymentStatus', 'status', 'statusHistory',
      'createdAt', 'updatedAt', 'cancelledAt',
    ]) {
      assert.ok(field in order, `recent order missing ${field}`);
    }
    assert.match(String(order.createdAt), /^\d{4}-\d{2}-\d{2}T/);
  }
  // Newest first.
  assert.ok(String(recentOrders[0].createdAt) > String(recentOrders[1].createdAt));
});

test('customer overview: empty dataset returns zero counts and empty recentOrders', async () => {
  const customer = await createUser('CUSTOMER');
  const { status, body } = await get('/api/v1/customer/overview', customer.token);

  assert.equal(status, 200);
  assert.deepEqual(body.data, {
    totalOrders: 0,
    pendingOrders: 0,
    completedOrders: 0,
    cancelledOrders: 0,
    recentOrders: [],
  });
});

test('manager overview: assigned-store product stock classification, order counts, delivered sales, tenant isolation', async () => {
  const manager = await createUser('STORE_MANAGER');
  const ownStoreId = await createStore(manager.id);
  const otherStoreId = await createStore(await createUser('STORE_MANAGER').then((u) => u.id));
  await db.collection(USER_COLLECTION).updateOne(
    { _id: manager.id },
    { $set: { assignedStoreId: ownStoreId } },
  );

  // Own store: 1 out-of-stock, 2 low-stock (boundary + missing threshold defaults to 5), 2 available, 1 inactive excluded.
  await createProduct({ storeId: ownStoreId, stockQuantity: 0, lowStockThreshold: 5 });
  await createProduct({ storeId: ownStoreId, stockQuantity: 3, lowStockThreshold: 3 });
  await createProduct({ storeId: ownStoreId, stockQuantity: 5 });
  await createProduct({ storeId: ownStoreId, stockQuantity: 6, lowStockThreshold: 5 });
  await createProduct({ storeId: ownStoreId, stockQuantity: 20, lowStockThreshold: 5 });
  await createProduct({ storeId: ownStoreId, stockQuantity: 0, lowStockThreshold: 5, isActive: false });

  // Other store: must not affect manager overview.
  await createProduct({ storeId: otherStoreId, stockQuantity: 0 });
  await createOrder({ customerId: await createUser('CUSTOMER').then((u) => u.id), storeId: otherStoreId, status: 'DELIVERED', totalMinor: 999_999 });

  const customerId = (await createUser('CUSTOMER')).id;
  await createOrder({ customerId, storeId: ownStoreId, status: 'PENDING', totalMinor: 10_000 });
  await createOrder({ customerId, storeId: ownStoreId, status: 'PENDING', totalMinor: 10_000 });
  await createOrder({ customerId, storeId: ownStoreId, status: 'DELIVERED', totalMinor: 25_000 });
  await createOrder({ customerId, storeId: ownStoreId, status: 'DELIVERED', totalMinor: 35_000 });
  await createOrder({ customerId, storeId: ownStoreId, status: 'CANCELLED', totalMinor: 50_000 });

  const { status, body } = await get('/api/v1/manager/overview', manager.token);

  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.deepEqual(body.data, {
    storeId: ownStoreId.toHexString(),
    totalProducts: 5,
    availableProducts: 2,
    lowStockProducts: 2,
    outOfStockProducts: 1,
    totalOrders: 5,
    pendingOrders: 2,
    completedOrders: 2,
    totalSalesMinor: 60_000,
  });
});

test('manager overview: empty dataset returns zeros and assigned storeId', async () => {
  const manager = await createUser('STORE_MANAGER');
  const storeId = await createStore(manager.id);
  await db.collection(USER_COLLECTION).updateOne(
    { _id: manager.id },
    { $set: { assignedStoreId: storeId } },
  );

  const { status, body } = await get('/api/v1/manager/overview', manager.token);
  assert.equal(status, 200);
  assert.deepEqual(body.data, {
    storeId: storeId.toHexString(),
    totalProducts: 0,
    availableProducts: 0,
    lowStockProducts: 0,
    outOfStockProducts: 0,
    totalOrders: 0,
    pendingOrders: 0,
    completedOrders: 0,
    totalSalesMinor: 0,
  });
});

test('admin overview: role-filtered counts, order counts, verified PAID revenue only', async () => {
  const admin = await createUser('ADMIN');
  await createUser('CUSTOMER');
  await createUser('CUSTOMER');
  await createUser('STORE_MANAGER');

  const storeId = await createStore(null);
  await createStore(null);
  await createProduct({ storeId, stockQuantity: 10 });
  await createProduct({ storeId, stockQuantity: 0 });
  await createProduct({ storeId, stockQuantity: 10, isActive: false });

  const customerId = (await createUser('CUSTOMER')).id;
  await createOrder({ customerId, storeId, status: 'PENDING', totalMinor: 10_000 });
  await createOrder({ customerId, storeId, status: 'PENDING', totalMinor: 10_000 });
  await createOrder({ customerId, storeId, status: 'DELIVERED', totalMinor: 20_000 });
  await createOrder({ customerId, storeId, status: 'CANCELLED', totalMinor: 30_000 });

  const paidOrderId = await createOrder({ customerId, storeId, status: 'DELIVERED', totalMinor: 50_000 });
  await createPayment({ orderId: paidOrderId, customerId, status: 'PAID', amountMinor: 50_000 });
  await createPayment({ orderId: paidOrderId, customerId, status: 'PAID', amountMinor: 50_000 });
  await createPayment({ orderId: paidOrderId, customerId, status: 'FAILED', amountMinor: 50_000 });
  await createPayment({ orderId: paidOrderId, customerId, status: 'PENDING', amountMinor: 50_000 });
  await createPayment({ orderId: paidOrderId, customerId, status: 'REFUNDED', amountMinor: 50_000 });

  const { status, body } = await get('/api/v1/admin/overview', admin.token);

  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.deepEqual(body.data, {
    totalCustomers: 3,
    totalStoreManagers: 1,
    totalStores: 2,
    totalProducts: 3,
    totalOrders: 5,
    pendingOrders: 2,
    deliveredOrders: 2,
    revenueMinor: 100_000,
  });
});

test('admin overview: empty dataset returns zeros', async () => {
  const admin = await createUser('ADMIN');
  const { status, body } = await get('/api/v1/admin/overview', admin.token);

  assert.equal(status, 200);
  assert.deepEqual(body.data, {
    totalCustomers: 0,
    totalStoreManagers: 0,
    totalStores: 0,
    totalProducts: 0,
    totalOrders: 0,
    pendingOrders: 0,
    deliveredOrders: 0,
    revenueMinor: 0,
  });
});

test('security: unauthenticated requests are rejected with 401 UNAUTHENTICATED', async () => {
  for (const path of [
    '/api/v1/customer/overview',
    '/api/v1/manager/overview',
    '/api/v1/admin/overview',
  ]) {
    const { status, body } = await get(path);
    assert.equal(status, 401, path);
    assert.equal(body.success, false);
    assert.equal((body.error as Record<string, unknown>).code, 'UNAUTHENTICATED');
  }
});

test('security: role escalation across all three overviews is blocked with 403 FORBIDDEN', async () => {
  const customer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');
  const storeId = await createStore(manager.id);
  await db.collection(USER_COLLECTION).updateOne(
    { _id: manager.id },
    { $set: { assignedStoreId: storeId } },
  );
  const admin = await createUser('ADMIN');

  const denied: Array<[string, string]> = [
    ['/api/v1/customer/overview', manager.token],
    ['/api/v1/customer/overview', admin.token],
    ['/api/v1/manager/overview', customer.token],
    ['/api/v1/manager/overview', admin.token],
    ['/api/v1/admin/overview', customer.token],
    ['/api/v1/admin/overview', manager.token],
  ];

  for (const [path, token] of denied) {
    const { status, body } = await get(path, token);
    assert.equal(status, 403, `${path} with ${token.slice(0, 12)}`);
    assert.equal(body.success, false);
    assert.equal((body.error as Record<string, unknown>).code, 'FORBIDDEN');
  }
});

test('security: manager without assigned store, mismatched ownership, or inactive store is denied', async () => {
  const noStoreManager = await createUser('STORE_MANAGER');
  const noStore = await get('/api/v1/manager/overview', noStoreManager.token);
  assert.equal(noStore.status, 403);
  assert.equal((noStore.body.error as Record<string, unknown>).code, 'NO_STORE_ASSIGNED');

  const mismatchedManager = await createUser('STORE_MANAGER');
  const otherManager = await createUser('STORE_MANAGER');
  const otherStoreId = await createStore(otherManager.id);
  await db.collection(USER_COLLECTION).updateOne(
    { _id: mismatchedManager.id },
    { $set: { assignedStoreId: otherStoreId } },
  );
  const mismatched = await get('/api/v1/manager/overview', mismatchedManager.token);
  assert.equal(mismatched.status, 403);
  assert.equal((mismatched.body.error as Record<string, unknown>).code, 'NO_STORE_ASSIGNED');

  const inactiveManager = await createUser('STORE_MANAGER');
  const inactiveStoreId = await createStore(inactiveManager.id, { status: 'INACTIVE' });
  await db.collection(USER_COLLECTION).updateOne(
    { _id: inactiveManager.id },
    { $set: { assignedStoreId: inactiveStoreId } },
  );
  const inactive = await get('/api/v1/manager/overview', inactiveManager.token);
  assert.equal(inactive.status, 403);
  assert.equal((inactive.body.error as Record<string, unknown>).code, 'STORE_STATUS_INVALID');
});

test('security: deactivated account cannot use an unexpired JWT', async () => {
  const customer = await createUser('CUSTOMER');
  await db.collection(USER_COLLECTION).updateOne(
    { _id: customer.id },
    { $set: { status: 'INACTIVE' } },
  );
  const { status, body } = await get('/api/v1/customer/overview', customer.token);
  assert.equal(status, 403);
  assert.equal((body.error as Record<string, unknown>).code, 'ACCOUNT_INACTIVE');
});
