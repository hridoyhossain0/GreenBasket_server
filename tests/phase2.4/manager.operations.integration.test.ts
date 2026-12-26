import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { ObjectId } from 'mongodb';
import type { Express } from 'express';

const TEST_PORT = 5204;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), 'greenbasket-upload-test-'));

// Set test defaults before dynamically importing app/config modules (they read env at import time).
process.env.MONGODB_URI ||= 'mongodb://localhost:27017/?replicaSet=rs0';
process.env.MONGODB_DB_NAME ||= 'greenbasket_phase24_test';
process.env.NODE_ENV = 'test';
process.env.BETTER_AUTH_SECRET ||= 'test-better-auth-secret-please-replace-32-chars';
process.env.BETTER_AUTH_BASE_URL = BASE_URL;
process.env.BETTER_AUTH_JWT_ISSUER = BASE_URL;
process.env.BETTER_AUTH_JWT_AUDIENCE = BASE_URL;
process.env.SERVER_PUBLIC_URL = BASE_URL;
process.env.UPLOAD_PROVIDER = 'local';
process.env.UPLOAD_DIR = UPLOAD_DIR;
process.env.UPLOAD_PUBLIC_BASE_URL = `${BASE_URL}/media`;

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

type JsonRecord = Record<string, unknown>;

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
const del = (urlPath: string, token?: string) =>
  jsonRequest('DELETE', urlPath, undefined, token);

const createUser = async (role: Role): Promise<TestUser> => {
  const response = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({
      name: `Test ${role}`,
      email: `phase24_${role.toLowerCase()}_${randomUUID()}@example.com`,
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

const createStore = async (
  managerId: ObjectId | null,
  options: { status?: 'ACTIVE' | 'INACTIVE' } = {},
): Promise<ObjectId> => {
  const now = new Date();
  const result = await db.collection('stores').insertOne({
    name: `Store ${randomUUID().slice(0, 8)}`,
    slug: `store-${randomUUID()}`,
    address: '123 Example Street',
    contactNumber: '+8801700000000',
    managerId,
    status: options.status ?? 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });
  return result.insertedId;
};

const createManagerStore = async (
  options: { status?: 'ACTIVE' | 'INACTIVE' } = {},
): Promise<{ manager: TestUser; storeId: ObjectId }> => {
  const manager = await createUser('STORE_MANAGER');
  const storeId = await createStore(manager.id, options);
  await db
    .collection(USER_COLLECTION)
    .updateOne({ _id: manager.id }, { $set: { assignedStoreId: storeId } });
  return { manager, storeId };
};

const createCategory = async (name = 'Fresh Produce'): Promise<ObjectId> => {
  const now = new Date();
  const _id = new ObjectId();
  await db.collection('categories').insertOne({
    _id,
    name,
    slug: `cat-${randomUUID()}`,
    description: 'Test category',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return _id;
};

const productPayload = (categoryId: ObjectId, overrides: JsonRecord = {}): JsonRecord => ({
  categoryId: categoryId.toHexString(),
  name: `Product ${randomUUID().slice(0, 8)}`,
  description: 'Fresh test product',
  image: { url: 'https://example.com/product.jpg' },
  unit: 'piece',
  regularPriceMinor: 10_000,
  stockQuantity: 10,
  ...overrides,
});

const createOrder = async (input: {
  storeId: ObjectId;
  customerId: ObjectId;
  status: OrderStatus;
  paymentMethod?: 'COD' | 'SSLCOMMERZ';
  paymentStatus?: 'UNPAID' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  createdAt?: Date;
}): Promise<{ id: ObjectId; orderNumber: string }> => {
  const now = input.createdAt ?? new Date();
  const orderNumber = `GB-TEST-${randomUUID().slice(0, 10).toUpperCase()}`;
  const result = await db.collection('orders').insertOne({
    orderNumber,
    checkoutGroupId: null,
    customerId: input.customerId,
    storeId: input.storeId,
    items: [],
    delivery: {
      customerName: 'Test Customer',
      contactNumber: '+8801700000000',
      address: 'Test delivery address',
    },
    subtotalMinor: 10_000,
    discountMinor: 0,
    deliveryFeeMinor: 6_000,
    totalMinor: 16_000,
    paymentMethod: input.paymentMethod ?? 'COD',
    paymentStatus: input.paymentStatus ?? 'UNPAID',
    status: input.status,
    statusHistory: [{ status: input.status, changedBy: 'SYSTEM', changedAt: now }],
    createdAt: now,
    updatedAt: now,
    cancelledAt: null,
  });
  return { id: result.insertedId, orderNumber };
};

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const pngWithDimensions = (width: number, height: number): Buffer => {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = 6;
  return buffer;
};

const uploadImage = async (
  token: string | undefined,
  file?: { bytes: Buffer; type: string; filename: string },
): Promise<{ status: number; body: JsonRecord }> => {
  const form = new FormData();
  if (file) {
    form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.filename);
  } else {
    form.append('note', 'no file');
  }
  const response = await fetch(`${BASE_URL}/api/v1/uploads/product-image`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  });
  return { status: response.status, body: asRecord(await response.json()) };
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
  rmSync(UPLOAD_DIR, { recursive: true, force: true });
});

test('manager store guard and role authorization block unauthorized product/order/upload access', async () => {
  const { manager: unassignedManager } = await createManagerStore();
  await db
    .collection(USER_COLLECTION)
    .updateOne({ _id: unassignedManager.id }, { $set: { assignedStoreId: null } });
  const { manager: inactiveManager } = await createManagerStore({ status: 'INACTIVE' });
  const { manager: activeManager } = await createManagerStore();
  const customer = await createUser('CUSTOMER');
  const admin = await createUser('ADMIN');
  const productId = new ObjectId().toHexString();

  for (const [label, urlPath] of [
    ['products list', '/api/v1/manager/products'],
    ['orders list', '/api/v1/manager/orders'],
    ['store detail', '/api/v1/manager/store'],
    ['overview', '/api/v1/manager/overview'],
  ] as const) {
    const unauth = await get(urlPath);
    assert.equal(unauth.status, 401, label);
    assert.equal(errorOf(unauth.body).code, 'UNAUTHENTICATED', label);

    const customerRes = await get(urlPath, customer.token);
    assert.equal(customerRes.status, 403, label);
    assert.equal(errorOf(customerRes.body).code, 'FORBIDDEN', label);

    const adminRes = await get(urlPath, admin.token);
    assert.equal(adminRes.status, 403, label);
    assert.equal(errorOf(adminRes.body).code, 'FORBIDDEN', label);
  }

  const noStore = await get('/api/v1/manager/products', unassignedManager.token);
  assert.equal(noStore.status, 403);
  assert.equal(errorOf(noStore.body).code, 'NO_STORE_ASSIGNED');

  const inactiveStore = await get('/api/v1/manager/products', inactiveManager.token);
  assert.equal(inactiveStore.status, 403);
  assert.equal(errorOf(inactiveStore.body).code, 'STORE_STATUS_INVALID');

  const unassignedUpload = await uploadImage(unassignedManager.token, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'photo.png',
  });
  assert.equal(unassignedUpload.status, 403);
  assert.equal(errorOf(unassignedUpload.body).code, 'NO_STORE_ASSIGNED');

  const inactiveUpload = await uploadImage(inactiveManager.token, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'photo.png',
  });
  assert.equal(inactiveUpload.status, 403);
  assert.equal(errorOf(inactiveUpload.body).code, 'STORE_STATUS_INVALID');

  const customerUpload = await uploadImage(customer.token, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'photo.png',
  });
  assert.equal(customerUpload.status, 403);
  assert.equal(errorOf(customerUpload.body).code, 'FORBIDDEN');

  const customerUpdate = await patch(
    `/api/v1/manager/products/${productId}`,
    { isActive: false },
    customer.token,
  );
  assert.equal(customerUpdate.status, 403);
  assert.equal(errorOf(customerUpdate.body).code, 'FORBIDDEN');

  const managerStore = await get('/api/v1/manager/store', activeManager.token);
  assert.equal(managerStore.status, 200);
  const store = asRecord(asRecord(managerStore.body.data).store);
  assert.match(String(store.id), /^[a-f0-9]{24}$/);
});

test('manager products: create, search/filter/paginate, edit stock/availability, archive, audit and ownership', async () => {
  const { manager, storeId } = await createManagerStore();
  const { manager: otherManager, storeId: otherStoreId } = await createManagerStore();
  const categoryId = await createCategory();

  const createdRes = await post(
    '/api/v1/manager/products',
    productPayload(categoryId, {
      name: 'Organic Red Apples',
      stockQuantity: 20,
      lowStockThreshold: 4,
      discountedPriceMinor: 8_500,
    }),
    manager.token,
  );
  assert.equal(createdRes.status, 201);
  const created = asRecord(createdRes.body.data);
  const productId = String(created.id);
  assert.match(productId, /^[a-f0-9]{24}$/);
  assert.equal(created.storeId, storeId.toHexString());
  assert.equal(created.name, 'Organic Red Apples');
  assert.equal(created.isActive, true);
  assert.equal(created.regularPriceMinor, 10_000);
  assert.equal(created.discountedPriceMinor, 8_500);
  assert.equal(created.availability, 'IN_STOCK');

  const injectedStore = await post(
    '/api/v1/manager/products',
    productPayload(categoryId, { storeId: otherStoreId.toHexString() }),
    manager.token,
  );
  assert.equal(injectedStore.status, 400);
  assert.equal(errorOf(injectedStore.body).code, 'VALIDATION_ERROR');

  const badPrice = await post(
    '/api/v1/manager/products',
    productPayload(categoryId, { regularPriceMinor: 5_000, discountedPriceMinor: 5_000 }),
    manager.token,
  );
  assert.equal(badPrice.status, 400);
  assert.equal(errorOf(badPrice.body).code, 'VALIDATION_ERROR');

  const secondRes = await post(
    '/api/v1/manager/products',
    productPayload(categoryId, {
      name: 'Organic Bananas',
      stockQuantity: 2,
      lowStockThreshold: 5,
    }),
    manager.token,
  );
  assert.equal(secondRes.status, 201);
  const second = asRecord(secondRes.body.data);
  assert.equal(second.availability, 'LOW_STOCK');

  const otherRes = await post(
    '/api/v1/manager/products',
    productPayload(categoryId, { name: 'Organic Apples From Other Store' }),
    otherManager.token,
  );
  assert.equal(otherRes.status, 201);
  const otherProductId = String(asRecord(otherRes.body.data).id);

  const searchRes = await get(
    '/api/v1/manager/products?q=organic&page=1&limit=1&isActive=true',
    manager.token,
  );
  assert.equal(searchRes.status, 200);
  const searchItems = searchRes.body.data as JsonRecord[];
  assert.equal(searchItems.length, 1);
  const searchMeta = asRecord(searchRes.body.meta);
  assert.equal(searchMeta.totalItems, 2);
  assert.equal(searchMeta.totalPages, 2);
  assert.equal(searchMeta.page, 1);
  assert.equal(searchMeta.limit, 1);
  for (const row of searchItems) {
    assert.equal(row.storeId, storeId.toHexString());
  }

  const bananaSearch = await get('/api/v1/manager/products?q=BANANA', manager.token);
  assert.equal(bananaSearch.status, 200);
  assert.equal((bananaSearch.body.data as JsonRecord[]).length, 1);
  assert.equal((bananaSearch.body.data as JsonRecord[])[0].name, 'Organic Bananas');

  const updateRes = await patch(
    `/api/v1/manager/products/${productId}`,
    { stockQuantity: 0, lowStockThreshold: 3, isActive: false },
    manager.token,
  );
  assert.equal(updateRes.status, 200);
  const updated = asRecord(updateRes.body.data);
  assert.equal(updated.stockQuantity, 0);
  assert.equal(updated.lowStockThreshold, 3);
  assert.equal(updated.isActive, false);
  assert.equal(updated.availability, 'OUT_OF_STOCK');

  const hiddenList = await get('/api/v1/manager/products?isActive=false', manager.token);
  assert.equal(hiddenList.status, 200);
  const hiddenIds = (hiddenList.body.data as JsonRecord[]).map((row) => row.id);
  assert.deepEqual(hiddenIds, [productId]);

  const crossUpdate = await patch(
    `/api/v1/manager/products/${otherProductId}`,
    { stockQuantity: 99 },
    manager.token,
  );
  assert.equal(crossUpdate.status, 404);
  assert.equal(errorOf(crossUpdate.body).code, 'RESOURCE_NOT_FOUND');

  const archiveRes = await del(`/api/v1/manager/products/${productId}`, manager.token);
  assert.equal(archiveRes.status, 200);
  assert.deepEqual(archiveRes.body.data, { productId, archived: true });

  const archivedList = await get('/api/v1/manager/products?isActive=false', manager.token);
  const archivedIds = (archivedList.body.data as JsonRecord[]).map((row) => row.id);
  assert.ok(archivedIds.includes(productId));

  const crossArchive = await del(`/api/v1/manager/products/${otherProductId}`, manager.token);
  assert.equal(crossArchive.status, 404);
  assert.equal(errorOf(crossArchive.body).code, 'RESOURCE_NOT_FOUND');

  const stored = await db.collection('products').findOne({ _id: new ObjectId(productId) });
  assert.equal(stored?.isActive, false);

  const audits = await db
    .collection('auditLogs')
    .find({ targetType: 'product', targetId: productId })
    .sort({ createdAt: 1 })
    .toArray();
  assert.deepEqual(
    audits.map((entry) => entry.action),
    ['PRODUCT_CREATED', 'PRODUCT_UPDATED', 'PRODUCT_ARCHIVED'],
  );
});

test('product image upload validates type/size/dimensions, stores local files, serves media and enforces ownership', async () => {
  const { manager } = await createManagerStore();
  const customer = await createUser('CUSTOMER');

  const unauth = await uploadImage(undefined, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'photo.png',
  });
  assert.equal(unauth.status, 401);

  const customerRes = await uploadImage(customer.token, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'photo.png',
  });
  assert.equal(customerRes.status, 403);
  assert.equal(errorOf(customerRes.body).code, 'FORBIDDEN');

  const success = await uploadImage(manager.token, {
    bytes: tinyPng,
    type: 'image/png',
    filename: 'misleading-extension.txt',
  });
  assert.equal(success.status, 201);
  const uploaded = asRecord(success.body.data);
  const url = String(uploaded.url);
  const storageKey = String(uploaded.storageKey);
  assert.equal(uploaded.mimeType, 'image/png');
  assert.equal(uploaded.sizeBytes, tinyPng.length);
  assert.equal(uploaded.width, 1);
  assert.equal(uploaded.height, 1);
  assert.match(storageKey, /^products\/[a-f0-9-]{36}\.png$/);
  assert.equal(url, `${BASE_URL}/media/${storageKey}`);

  const mediaRes = await fetch(url);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get('content-type'), 'image/png');
  assert.equal(mediaRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(mediaRes.headers.get('cache-control') ?? '', /immutable/);
  assert.deepEqual(Buffer.from(await mediaRes.arrayBuffer()), tinyPng);

  const invalidMediaName = await fetch(`${BASE_URL}/media/products/not-valid.png`);
  assert.equal(invalidMediaName.status, 404);

  const missing = await uploadImage(manager.token);
  assert.equal(missing.status, 400);
  assert.equal(errorOf(missing.body).code, 'UPLOAD_FILE_REQUIRED');

  const unsupported = await uploadImage(manager.token, {
    bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    type: 'image/svg+xml',
    filename: 'bad.svg',
  });
  assert.equal(unsupported.status, 400);
  assert.equal(errorOf(unsupported.body).code, 'UNSUPPORTED_FILE_TYPE');

  const mismatch = await uploadImage(manager.token, {
    bytes: tinyPng,
    type: 'image/jpeg',
    filename: 'wrong-type.jpg',
  });
  assert.equal(mismatch.status, 400);
  assert.equal(errorOf(mismatch.body).code, 'UNSUPPORTED_FILE_TYPE');

  const tooWide = await uploadImage(manager.token, {
    bytes: pngWithDimensions(4097, 100),
    type: 'image/png',
    filename: 'wide.png',
  });
  assert.equal(tooWide.status, 400);
  assert.equal(errorOf(tooWide.body).code, 'INVALID_IMAGE_DIMENSIONS');

  const oversizedBytes = Buffer.alloc(5 * 1024 * 1024 + 1);
  tinyPng.copy(oversizedBytes);
  const tooLarge = await uploadImage(manager.token, {
    bytes: oversizedBytes,
    type: 'image/png',
    filename: 'large.png',
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(errorOf(tooLarge.body).code, 'FILE_TOO_LARGE');

  assert.equal(readdirSync(path.join(UPLOAD_DIR, 'products')).length, 1);
});

test('manager orders: store scoping, detail access, lifecycle transition rules and customer details', async () => {
  const { manager, storeId } = await createManagerStore();
  const { manager: otherManager, storeId: otherStoreId } = await createManagerStore();
  const { manager: unassignedManager } = await createManagerStore();
  await db
    .collection(USER_COLLECTION)
    .updateOne({ _id: unassignedManager.id }, { $set: { assignedStoreId: null } });
  const customer = await createUser('CUSTOMER');

  const now = Date.now();
  const pendingOrder = await createOrder({
    storeId,
    customerId: customer.id,
    status: 'PENDING',
    createdAt: new Date(now - 30_000),
  });
  const confirmedOrder = await createOrder({
    storeId,
    customerId: customer.id,
    status: 'CONFIRMED',
    createdAt: new Date(now - 20_000),
  });
  const readyOrder = await createOrder({
    storeId,
    customerId: customer.id,
    status: 'READY_FOR_DELIVERY',
    createdAt: new Date(now - 10_000),
  });
  const outOrder = await createOrder({
    storeId,
    customerId: customer.id,
    status: 'OUT_FOR_DELIVERY',
    paymentMethod: 'COD',
    paymentStatus: 'UNPAID',
  });
  const otherOrder = await createOrder({
    storeId: otherStoreId,
    customerId: customer.id,
    status: 'PENDING',
  });

  const listRes = await get('/api/v1/manager/orders?page=1&limit=10', manager.token);
  assert.equal(listRes.status, 200);
  const listItems = listRes.body.data as JsonRecord[];
  assert.equal(listItems.length, 4);
  assert.equal(asRecord(listRes.body.meta).totalItems, 4);
  assert.ok(listItems.every((order) => order.storeId === storeId.toHexString()));
  assert.ok(listItems.every((order) => order.id !== otherOrder.id.toHexString()));
  assert.ok(listItems.some((order) => typeof order.customerName === 'string'));

  const pendingList = await get('/api/v1/manager/orders?status=PENDING&limit=10', manager.token);
  assert.equal(pendingList.status, 200);
  const pendingItems = pendingList.body.data as JsonRecord[];
  assert.equal(pendingItems.length, 1);
  assert.equal(pendingItems[0].id, pendingOrder.id.toHexString());

  const detailRes = await get(`/api/v1/orders/${pendingOrder.id.toHexString()}`, manager.token);
  assert.equal(detailRes.status, 200);
  const detail = asRecord(detailRes.body.data);
  assert.equal(detail.orderNumber, pendingOrder.orderNumber);
  assert.equal(asRecord(detail.delivery).customerName, 'Test Customer');
  assert.equal(asRecord(detail.delivery).contactNumber, '+8801700000000');
  assert.equal(asRecord(detail.delivery).address, 'Test delivery address');

  const crossDetail = await get(`/api/v1/orders/${otherOrder.id.toHexString()}`, manager.token);
  assert.equal(crossDetail.status, 404);
  assert.equal(errorOf(crossDetail.body).code, 'ORDER_ACCESS_DENIED');

  const otherManagerDetail = await get(
    `/api/v1/orders/${pendingOrder.id.toHexString()}`,
    otherManager.token,
  );
  assert.equal(otherManagerDetail.status, 404);
  assert.equal(errorOf(otherManagerDetail.body).code, 'ORDER_ACCESS_DENIED');

  const confirmRes = await patch(
    `/api/v1/manager/orders/${pendingOrder.id.toHexString()}/status`,
    { status: 'CONFIRMED', note: 'Accepted by store' },
    manager.token,
  );
  assert.equal(confirmRes.status, 200);
  const confirmed = asRecord(confirmRes.body.data);
  assert.equal(confirmed.status, 'CONFIRMED');
  const history = confirmed.statusHistory as JsonRecord[];
  assert.equal(history.length, 2);
  assert.equal(history[1].status, 'CONFIRMED');
  assert.equal(history[1].changedBy, manager.id.toHexString());
  assert.equal(history[1].note, 'Accepted by store');

  const processingRes = await patch(
    `/api/v1/manager/orders/${pendingOrder.id.toHexString()}/status`,
    { status: 'PROCESSING' },
    manager.token,
  );
  assert.equal(processingRes.status, 200);
  assert.equal(asRecord(processingRes.body.data).status, 'PROCESSING');

  const invalidTransition = await patch(
    `/api/v1/manager/orders/${confirmedOrder.id.toHexString()}/status`,
    { status: 'DELIVERED' },
    manager.token,
  );
  assert.equal(invalidTransition.status, 409);
  assert.equal(errorOf(invalidTransition.body).code, 'INVALID_ORDER_TRANSITION');

  const adminOnlyCancel = await patch(
    `/api/v1/manager/orders/${readyOrder.id.toHexString()}/status`,
    { status: 'CANCELLED' },
    manager.token,
  );
  assert.equal(adminOnlyCancel.status, 403);
  assert.equal(errorOf(adminOnlyCancel.body).code, 'FORBIDDEN');

  const crossUpdate = await patch(
    `/api/v1/manager/orders/${otherOrder.id.toHexString()}/status`,
    { status: 'CONFIRMED' },
    manager.token,
  );
  assert.equal(crossUpdate.status, 404);
  assert.equal(errorOf(crossUpdate.body).code, 'ORDER_ACCESS_DENIED');

  const customerUpdate = await patch(
    `/api/v1/manager/orders/${confirmedOrder.id.toHexString()}/status`,
    { status: 'PROCESSING' },
    customer.token,
  );
  assert.equal(customerUpdate.status, 403);
  assert.equal(errorOf(customerUpdate.body).code, 'FORBIDDEN');

  const noStoreList = await get('/api/v1/manager/orders', unassignedManager.token);
  assert.equal(noStoreList.status, 403);
  assert.equal(errorOf(noStoreList.body).code, 'NO_STORE_ASSIGNED');

  const deliveredRes = await patch(
    `/api/v1/manager/orders/${outOrder.id.toHexString()}/status`,
    { status: 'DELIVERED', note: 'Handed to customer' },
    manager.token,
  );
  assert.equal(deliveredRes.status, 200);
  const delivered = asRecord(deliveredRes.body.data);
  assert.equal(delivered.status, 'DELIVERED');
  assert.equal(delivered.paymentStatus, 'PAID');

  const storedOrder = await db
    .collection('orders')
    .findOne({ _id: outOrder.id });
  assert.equal(storedOrder?.status, 'DELIVERED');
  assert.equal(storedOrder?.paymentStatus, 'PAID');

  const orderAudits = await db
    .collection('auditLogs')
    .find({
      targetType: 'order',
      targetId: pendingOrder.id.toHexString(),
      action: 'ORDER_STATUS_CHANGED',
    })
    .sort({ createdAt: 1 })
    .toArray();
  assert.equal(orderAudits.length, 2);
  assert.deepEqual(
    orderAudits.map((entry) => asRecord(entry.safeMetadata)),
    [
      {
        orderNumber: pendingOrder.orderNumber,
        fromStatus: 'PENDING',
        toStatus: 'CONFIRMED',
        fromPaymentStatus: 'UNPAID',
        toPaymentStatus: 'UNPAID',
        stockReleased: false,
      },
      {
        orderNumber: pendingOrder.orderNumber,
        fromStatus: 'CONFIRMED',
        toStatus: 'PROCESSING',
        fromPaymentStatus: 'UNPAID',
        toPaymentStatus: 'UNPAID',
        stockReleased: false,
      },
    ],
  );
  assert.ok(orderAudits.every((entry) => entry.actorId === manager.id.toHexString()));
  assert.ok(orderAudits.every((entry) => entry.actorRole === 'STORE_MANAGER'));
});
