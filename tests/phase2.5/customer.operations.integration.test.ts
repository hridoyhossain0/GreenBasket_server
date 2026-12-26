import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import test, { after, before, beforeEach } from 'node:test';
import { ObjectId } from 'mongodb';
import type { Express } from 'express';

const TEST_PORT = 5205;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

// Set test defaults before dynamically importing app/config modules (they read env at import time).
process.env.MONGODB_URI ||= 'mongodb://localhost:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME ||= 'greenbasket_phase25_test';
process.env.NODE_ENV = 'test';
process.env.BETTER_AUTH_SECRET ||= 'test-better-auth-secret-please-replace-32-chars';
process.env.BETTER_AUTH_BASE_URL = BASE_URL;
process.env.BETTER_AUTH_JWT_ISSUER = BASE_URL;
process.env.BETTER_AUTH_JWT_AUDIENCE = BASE_URL;
process.env.SERVER_PUBLIC_URL = BASE_URL;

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
type PaymentMethod = 'COD' | 'SSLCOMMERZ';
type OrderPaymentStatus = 'UNPAID' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';

interface TestUser {
  id: ObjectId;
  token: string;
}

type JsonRecord = Record<string, unknown>;

interface OrderItemInput {
  productId?: ObjectId;
  productName?: string;
  imageUrl?: string;
  unit?: string;
  quantity?: number;
  unitPriceMinor?: number;
  discountMinor?: number;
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

const asRecord = (value: unknown): JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};

const errorOf = (body: JsonRecord): JsonRecord => asRecord(body.error);

const clearCollections = async () => {
  await Promise.all(
    [...new Set(CLEARED_COLLECTIONS)].map((name) => db.collection(name).deleteMany({})),
  );
};

const jsonRequest = async (
  method: string,
  urlPath: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: JsonRecord }> => {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: asRecord(await response.json()) };
};

const get = (urlPath: string, token?: string) => jsonRequest('GET', urlPath, undefined, token);
const post = (urlPath: string, body: unknown, token?: string) =>
  jsonRequest('POST', urlPath, body, token);
const patch = (urlPath: string, body: unknown, token?: string) =>
  jsonRequest('PATCH', urlPath, body, token);

const createUser = async (role: Role): Promise<TestUser> => {
  const response = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      name: `Test ${role}`,
      email: `phase25_${role.toLowerCase()}_${randomUUID()}@example.com`,
      password: 'Password123!',
      role: 'CUSTOMER',
    }),
  });
  if (response.status !== 200) {
    assert.fail(`sign-up failed (${response.status}): ${await response.text()}`);
  }
  const body = asRecord(await response.json());
  const user = asRecord(body.user);
  const id = new ObjectId(String(user.id));
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');

  if (role !== 'CUSTOMER') {
    await db.collection(USER_COLLECTION).updateOne({ _id: id }, { $set: { role } });
  }

  const tokenResponse = await fetch(`${BASE_URL}/api/auth/token`, {
    headers: { cookie, origin: BASE_URL },
  });
  if (tokenResponse.status !== 200) {
    assert.fail(`JWT issuance failed (${tokenResponse.status}): ${await tokenResponse.text()}`);
  }
  const tokenBody = asRecord(await tokenResponse.json());
  return { id, token: String(tokenBody.token) };
};

const createStore = async (name = 'Fresh Market'): Promise<ObjectId> => {
  const now = new Date();
  const result = await db.collection('stores').insertOne({
    name,
    slug: `store-${randomUUID()}`,
    address: '123 Example Street',
    contactNumber: '+8801700000000',
    managerId: null,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });
  return result.insertedId;
};

const createProduct = async (storeId: ObjectId, stockQuantity: number): Promise<ObjectId> => {
  const now = new Date();
  const _id = new ObjectId();
  await db.collection('products').insertOne({
    _id,
    storeId,
    categoryId: new ObjectId(),
    name: `Product ${randomUUID().slice(0, 8)}`,
    normalizedName: 'test product',
    description: 'Test product for customer order cancellation',
    image: { url: 'https://example.com/product.jpg' },
    unit: 'piece',
    regularPriceMinor: 10_000,
    discountedPriceMinor: null,
    stockQuantity,
    lowStockThreshold: 2,
    isActive: true,
    isFeatured: false,
    createdAt: now,
    updatedAt: now,
  });
  return _id;
};

const createOrder = async (input: {
  storeId: ObjectId;
  customerId: ObjectId;
  status: OrderStatus;
  paymentMethod?: PaymentMethod;
  paymentStatus?: OrderPaymentStatus;
  items?: OrderItemInput[];
  createdAt?: Date;
  delivery?: { customerName: string; contactNumber: string; address: string };
}): Promise<{ id: ObjectId; orderNumber: string; totalMinor: number }> => {
  const now = input.createdAt ?? new Date();
  const orderNumber = `GB-TEST-${randomUUID().slice(0, 10).toUpperCase()}`;
  const items = (input.items ?? [{}]).map((item) => {
    const quantity = item.quantity ?? 2;
    const unitPriceMinor = item.unitPriceMinor ?? 10_000;
    const lineSubtotalMinor = unitPriceMinor * quantity;
    const discountMinor = item.discountMinor ?? 0;
    return {
      productId: item.productId ?? new ObjectId(),
      productName: item.productName ?? `Order item ${randomUUID().slice(0, 6)}`,
      imageUrl: item.imageUrl ?? 'https://example.com/item.jpg',
      unit: item.unit ?? 'piece',
      quantity,
      unitPriceMinor,
      lineSubtotalMinor,
      discountMinor,
      lineTotalMinor: lineSubtotalMinor - discountMinor,
    };
  });
  const subtotalMinor = items.reduce((sum, item) => sum + item.lineSubtotalMinor, 0);
  const discountMinor = items.reduce((sum, item) => sum + item.discountMinor, 0);
  const deliveryFeeMinor = 6_000;
  const totalMinor = subtotalMinor - discountMinor + deliveryFeeMinor;
  const delivery = input.delivery ?? {
    customerName: 'Test Customer',
    contactNumber: '+8801700000000',
    address: 'House 12, Road 5, Dhaka',
  };
  const statusHistory = [{ status: input.status, changedBy: 'SYSTEM', changedAt: now }];

  const result = await db.collection('orders').insertOne({
    orderNumber,
    checkoutGroupId: null,
    customerId: input.customerId,
    storeId: input.storeId,
    items,
    delivery,
    subtotalMinor,
    discountMinor,
    deliveryFeeMinor,
    totalMinor,
    paymentMethod: input.paymentMethod ?? 'COD',
    paymentStatus: input.paymentStatus ?? 'UNPAID',
    status: input.status,
    statusHistory,
    createdAt: now,
    updatedAt: now,
    cancelledAt: null,
    stockReleasedAt: null,
  });
  return { id: result.insertedId, orderNumber, totalMinor };
};

before(async () => {
  const dbModule = await import('../../src/config/db.ts');
  db = dbModule.default;
  disconnectFromMongoDB = dbModule.disconnectFromMongoDB;
  await dbModule.connectToMongoDB();

  app = (await import('../../src/app.ts')).default;
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(TEST_PORT, () => resolve(listener));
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
  }
  if (disconnectFromMongoDB) {
    await disconnectFromMongoDB();
  }
});

test('customer orders list paginates and filters by status within the owner scope', async () => {
  const owner = await createUser('CUSTOMER');
  const otherCustomer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');
  const admin = await createUser('ADMIN');
  const storeId = await createStore('Fresh Market');
  const baseTime = Date.now();

  const pendingOrder = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'PENDING',
    createdAt: new Date(baseTime - 40_000),
  });
  const confirmedOrder = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'CONFIRMED',
    createdAt: new Date(baseTime - 30_000),
  });
  const deliveredOrder = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'DELIVERED',
    paymentStatus: 'PAID',
    createdAt: new Date(baseTime - 20_000),
  });
  const cancelledOrder = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'CANCELLED',
    paymentStatus: 'CANCELLED',
    createdAt: new Date(baseTime - 10_000),
  });
  const otherOrder = await createOrder({
    storeId,
    customerId: otherCustomer.id,
    status: 'PENDING',
  });

  const unauth = await get('/api/v1/orders/me');
  assert.equal(unauth.status, 401);
  assert.equal(errorOf(unauth.body).code, 'UNAUTHENTICATED');

  for (const actor of [manager, admin]) {
    const forbidden = await get('/api/v1/orders/me', actor.token);
    assert.equal(forbidden.status, 403);
    assert.equal(errorOf(forbidden.body).code, 'FORBIDDEN');
  }

  const pageOne = await get('/api/v1/orders/me?page=1&limit=2', owner.token);
  assert.equal(pageOne.status, 200);
  const pageOneItems = pageOne.body.data as JsonRecord[];
  assert.equal(pageOneItems.length, 2);
  assert.equal(pageOneItems[0].id, cancelledOrder.id.toHexString());
  assert.equal(pageOneItems[1].id, deliveredOrder.id.toHexString());
  assert.ok(pageOneItems.every((order) => order.customerId === owner.id.toHexString()));
  assert.ok(pageOneItems.every((order) => order.storeName === 'Fresh Market'));
  assert.ok(pageOneItems.every((order) => order.id !== otherOrder.id.toHexString()));
  const pageOneMeta = asRecord(pageOne.body.meta);
  assert.deepEqual(pageOneMeta, { page: 1, limit: 2, totalItems: 4, totalPages: 2 });

  const pageTwo = await get('/api/v1/orders/me?page=2&limit=2', owner.token);
  assert.equal(pageTwo.status, 200);
  const pageTwoItems = pageTwo.body.data as JsonRecord[];
  assert.deepEqual(
    pageTwoItems.map((order) => order.id),
    [confirmedOrder.id.toHexString(), pendingOrder.id.toHexString()],
  );
  assert.deepEqual(asRecord(pageTwo.body.meta), {
    page: 2,
    limit: 2,
    totalItems: 4,
    totalPages: 2,
  });

  const pendingList = await get('/api/v1/orders/me?status=PENDING&limit=10', owner.token);
  assert.equal(pendingList.status, 200);
  const pendingItems = pendingList.body.data as JsonRecord[];
  assert.equal(pendingItems.length, 1);
  assert.equal(pendingItems[0].id, pendingOrder.id.toHexString());
  assert.equal(asRecord(pendingList.body.meta).totalItems, 1);

  const deliveredList = await get('/api/v1/orders/me?status=DELIVERED', owner.token);
  assert.equal(deliveredList.status, 200);
  assert.deepEqual(
    (deliveredList.body.data as JsonRecord[]).map((order) => order.id),
    [deliveredOrder.id.toHexString()],
  );

  const emptyPage = await get('/api/v1/orders/me?status=CANCELLED&page=2&limit=1', owner.token);
  assert.equal(emptyPage.status, 200);
  assert.deepEqual(emptyPage.body.data, []);
  assert.deepEqual(asRecord(emptyPage.body.meta), {
    page: 2,
    limit: 1,
    totalItems: 1,
    totalPages: 1,
  });

  const invalidStatus = await get('/api/v1/orders/me?status=PAID', owner.token);
  assert.equal(invalidStatus.status, 400);
  assert.equal(errorOf(invalidStatus.body).code, 'VALIDATION_ERROR');

  const emptyCustomer = await createUser('CUSTOMER');
  const emptyList = await get('/api/v1/orders/me', emptyCustomer.token);
  assert.equal(emptyList.status, 200);
  assert.deepEqual(emptyList.body.data, []);
  assert.deepEqual(asRecord(emptyList.body.meta), {
    page: 1,
    limit: 12,
    totalItems: 0,
    totalPages: 0,
  });
});

test('customer order details include products, delivery, payment and status history with ownership checks', async () => {
  const owner = await createUser('CUSTOMER');
  const otherCustomer = await createUser('CUSTOMER');
  const storeId = await createStore('Green Corner');
  const productId = await createProduct(storeId, 5);
  const order = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'OUT_FOR_DELIVERY',
    paymentMethod: 'SSLCOMMERZ',
    paymentStatus: 'PAID',
    items: [
      {
        productId,
        productName: 'Fresh Apples',
        imageUrl: 'https://example.com/apples.jpg',
        unit: 'kg',
        quantity: 3,
        unitPriceMinor: 12_500,
        discountMinor: 1_500,
      },
    ],
    delivery: {
      customerName: 'Ayesha Rahman',
      contactNumber: '+8801712345678',
      address: 'House 12, Road 5, Dhanmondi, Dhaka',
    },
  });

  const detail = await get(`/api/v1/orders/${order.id.toHexString()}`, owner.token);
  assert.equal(detail.status, 200);
  const data = asRecord(detail.body.data);
  assert.equal(data.id, order.id.toHexString());
  assert.equal(data.orderNumber, order.orderNumber);
  assert.equal(data.storeName, 'Green Corner');
  assert.equal(data.status, 'OUT_FOR_DELIVERY');
  assert.equal(data.paymentMethod, 'SSLCOMMERZ');
  assert.equal(data.paymentStatus, 'PAID');
  assert.deepEqual(data.delivery, {
    customerName: 'Ayesha Rahman',
    contactNumber: '+8801712345678',
    address: 'House 12, Road 5, Dhanmondi, Dhaka',
  });
  const items = data.items as JsonRecord[];
  assert.equal(items.length, 1);
  assert.equal(items[0].productName, 'Fresh Apples');
  assert.equal(items[0].quantity, 3);
  assert.equal(items[0].unitPriceMinor, 12_500);
  assert.equal(items[0].discountMinor, 1_500);
  assert.equal(items[0].lineTotalMinor, 36_000);
  const history = data.statusHistory as JsonRecord[];
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'OUT_FOR_DELIVERY');
  assert.equal(typeof history[0].changedAt, 'string');

  const otherCustomerDetail = await get(
    `/api/v1/orders/${order.id.toHexString()}`,
    otherCustomer.token,
  );
  assert.equal(otherCustomerDetail.status, 404);
  assert.equal(errorOf(otherCustomerDetail.body).code, 'ORDER_ACCESS_DENIED');

  const missingOrder = await get(`/api/v1/orders/${new ObjectId().toHexString()}`, owner.token);
  assert.equal(missingOrder.status, 404);
  assert.equal(errorOf(missingOrder.body).code, 'RESOURCE_NOT_FOUND');

  const malformed = await get('/api/v1/orders/not-an-object-id', owner.token);
  assert.equal(malformed.status, 400);
  assert.equal(errorOf(malformed.body).code, 'VALIDATION_ERROR');
});

test('customer cancellation follows eligibility rules, atomically releases stock once and ignores client status fields', async () => {
  const owner = await createUser('CUSTOMER');
  const otherCustomer = await createUser('CUSTOMER');
  const manager = await createUser('STORE_MANAGER');
  const admin = await createUser('ADMIN');
  const storeId = await createStore();

  const codProductId = await createProduct(storeId, 7);
  const onlineProductId = await createProduct(storeId, 5);
  const paidProductId = await createProduct(storeId, 4);
  const processingProductId = await createProduct(storeId, 6);

  const pendingCod = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'PENDING',
    paymentMethod: 'COD',
    paymentStatus: 'UNPAID',
    items: [{ productId: codProductId, quantity: 3 }],
  });
  const confirmedOnlineUnpaid = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'CONFIRMED',
    paymentMethod: 'SSLCOMMERZ',
    paymentStatus: 'PENDING',
    items: [{ productId: onlineProductId, quantity: 2 }],
  });
  const paidOnline = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'PENDING',
    paymentMethod: 'SSLCOMMERZ',
    paymentStatus: 'PAID',
    items: [{ productId: paidProductId, quantity: 1 }],
  });
  const processingCod = await createOrder({
    storeId,
    customerId: owner.id,
    status: 'PROCESSING',
    paymentMethod: 'COD',
    paymentStatus: 'UNPAID',
    items: [{ productId: processingProductId, quantity: 1 }],
  });
  const otherCustomersOrder = await createOrder({
    storeId,
    customerId: otherCustomer.id,
    status: 'PENDING',
    paymentMethod: 'COD',
  });

  const unauth = await post(`/api/v1/orders/${pendingCod.id.toHexString()}/cancel`, {}, undefined);
  assert.equal(unauth.status, 401);

  for (const actor of [manager, admin]) {
    const forbidden = await post(
      `/api/v1/orders/${pendingCod.id.toHexString()}/cancel`,
      {},
      actor.token,
    );
    assert.equal(forbidden.status, 403);
    assert.equal(errorOf(forbidden.body).code, 'FORBIDDEN');
  }

  const nonOwner = await post(
    `/api/v1/orders/${pendingCod.id.toHexString()}/cancel`,
    {},
    otherCustomer.token,
  );
  assert.equal(nonOwner.status, 404);
  assert.equal(errorOf(nonOwner.body).code, 'ORDER_ACCESS_DENIED');

  // Client-supplied status/payment fields are ignored; only the server lifecycle is applied.
  const cancelledCod = await post(
    `/api/v1/orders/${pendingCod.id.toHexString()}/cancel`,
    { status: 'DELIVERED', paymentStatus: 'PAID' },
    owner.token,
  );
  assert.equal(cancelledCod.status, 200);
  const cancelledData = asRecord(cancelledCod.body.data);
  assert.equal(cancelledData.status, 'CANCELLED');
  assert.equal(cancelledData.paymentStatus, 'CANCELLED');
  assert.equal(typeof cancelledData.cancelledAt, 'string');
  const history = cancelledData.statusHistory as JsonRecord[];
  assert.equal(history.length, 2);
  assert.equal(history[1].status, 'CANCELLED');
  assert.equal(history[1].changedBy, owner.id.toHexString());
  assert.equal(history[1].note, 'Cancelled by customer');

  const codProduct = await db.collection('products').findOne({ _id: codProductId });
  assert.equal(codProduct?.stockQuantity, 10);
  const storedCancelledOrder = await db
    .collection('orders')
    .findOne({ _id: pendingCod.id });
  assert.equal(storedCancelledOrder?.status, 'CANCELLED');
  assert.equal(storedCancelledOrder?.paymentStatus, 'CANCELLED');
  assert.ok(storedCancelledOrder?.stockReleasedAt instanceof Date);

  const cancelAudits = await db
    .collection('auditLogs')
    .find({
      targetType: 'order',
      targetId: pendingCod.id.toHexString(),
      action: 'ORDER_CANCELLED_BY_CUSTOMER',
    })
    .toArray();
  assert.equal(cancelAudits.length, 1);
  assert.equal(cancelAudits[0].actorId, owner.id.toHexString());
  assert.equal(cancelAudits[0].actorRole, 'CUSTOMER');
  assert.deepEqual(asRecord(cancelAudits[0].safeMetadata), {
    orderNumber: pendingCod.orderNumber,
    fromStatus: 'PENDING',
    toStatus: 'CANCELLED',
    fromPaymentStatus: 'UNPAID',
    toPaymentStatus: 'CANCELLED',
    stockReleased: true,
  });

  // Repeated cancellation is rejected and stock is not released a second time.
  const repeatCancel = await post(
    `/api/v1/orders/${pendingCod.id.toHexString()}/cancel`,
    {},
    owner.token,
  );
  assert.equal(repeatCancel.status, 409);
  assert.equal(errorOf(repeatCancel.body).code, 'ORDER_NOT_CANCELLABLE');
  const codProductAfterRepeat = await db.collection('products').findOne({ _id: codProductId });
  assert.equal(codProductAfterRepeat?.stockQuantity, 10);

  const cancelledOnline = await post(
    `/api/v1/orders/${confirmedOnlineUnpaid.id.toHexString()}/cancel`,
    {},
    owner.token,
  );
  assert.equal(cancelledOnline.status, 200);
  assert.equal(asRecord(cancelledOnline.body.data).status, 'CANCELLED');
  assert.equal(asRecord(cancelledOnline.body.data).paymentStatus, 'CANCELLED');
  const onlineProduct = await db.collection('products').findOne({ _id: onlineProductId });
  assert.equal(onlineProduct?.stockQuantity, 7);

  const paidRejected = await post(
    `/api/v1/orders/${paidOnline.id.toHexString()}/cancel`,
    {},
    owner.token,
  );
  assert.equal(paidRejected.status, 409);
  assert.equal(errorOf(paidRejected.body).code, 'ORDER_NOT_CANCELLABLE');
  const paidOrderAfterReject = await db.collection('orders').findOne({ _id: paidOnline.id });
  assert.equal(paidOrderAfterReject?.status, 'PENDING');
  assert.equal(paidOrderAfterReject?.paymentStatus, 'PAID');
  const paidProduct = await db.collection('products').findOne({ _id: paidProductId });
  assert.equal(paidProduct?.stockQuantity, 4);

  const processingRejected = await post(
    `/api/v1/orders/${processingCod.id.toHexString()}/cancel`,
    {},
    owner.token,
  );
  assert.equal(processingRejected.status, 409);
  assert.equal(errorOf(processingRejected.body).code, 'ORDER_NOT_CANCELLABLE');
  const processingProduct = await db.collection('products').findOne({ _id: processingProductId });
  assert.equal(processingProduct?.stockQuantity, 6);

  const crossCustomerCancel = await post(
    `/api/v1/orders/${otherCustomersOrder.id.toHexString()}/cancel`,
    {},
    owner.token,
  );
  assert.equal(crossCustomerCancel.status, 404);
  assert.equal(errorOf(crossCustomerCancel.body).code, 'ORDER_ACCESS_DENIED');

  const overview = await get('/api/v1/customer/overview', owner.token);
  assert.equal(overview.status, 200);
  const overviewData = asRecord(overview.body.data);
  assert.equal(overviewData.totalOrders, 4);
  assert.equal(overviewData.cancelledOrders, 2);
});

test('customer profile view and update enforce validation and cannot change role or status', async () => {
  const customer = await createUser('CUSTOMER');

  const me = await get('/api/v1/users/me', customer.token);
  assert.equal(me.status, 200);
  const profile = asRecord(me.body.data);
  assert.equal(profile.id, customer.id.toHexString());
  assert.equal(profile.role, 'CUSTOMER');
  assert.equal(profile.status, 'ACTIVE');
  assert.equal(String(profile.email).includes('@example.com'), true);

  const updated = await patch(
    '/api/v1/users/me',
    { name: 'Ayesha Updated', image: 'https://example.com/avatar.jpg' },
    customer.token,
  );
  assert.equal(updated.status, 200);
  const updatedProfile = asRecord(updated.body.data);
  assert.equal(updatedProfile.name, 'Ayesha Updated');
  assert.equal(updatedProfile.image, 'https://example.com/avatar.jpg');
  assert.equal(updatedProfile.role, 'CUSTOMER');

  const stored = await db.collection(USER_COLLECTION).findOne({ _id: customer.id });
  assert.equal(stored?.name, 'Ayesha Updated');
  assert.equal(stored?.image, 'https://example.com/avatar.jpg');
  assert.equal(stored?.role, 'CUSTOMER');

  const clearedImage = await patch('/api/v1/users/me', { image: null }, customer.token);
  assert.equal(clearedImage.status, 200);
  assert.equal(asRecord(clearedImage.body.data).image, null);

  const escalation = await patch(
    '/api/v1/users/me',
    { name: 'Escalated', role: 'ADMIN', status: 'ACTIVE' },
    customer.token,
  );
  assert.equal(escalation.status, 400);
  assert.equal(errorOf(escalation.body).code, 'VALIDATION_ERROR');
  const storedAfterEscalation = await db.collection(USER_COLLECTION).findOne({ _id: customer.id });
  assert.equal(storedAfterEscalation?.role, 'CUSTOMER');
  assert.equal(storedAfterEscalation?.status, 'ACTIVE');
  assert.equal(storedAfterEscalation?.name, 'Ayesha Updated');

  const invalidName = await patch('/api/v1/users/me', { name: '' }, customer.token);
  assert.equal(invalidName.status, 400);
  assert.equal(errorOf(invalidName.body).code, 'VALIDATION_ERROR');

  const invalidImage = await patch(
    '/api/v1/users/me',
    { image: 'javascript:alert(1)' },
    customer.token,
  );
  assert.equal(invalidImage.status, 400);
  assert.equal(errorOf(invalidImage.body).code, 'VALIDATION_ERROR');
});
