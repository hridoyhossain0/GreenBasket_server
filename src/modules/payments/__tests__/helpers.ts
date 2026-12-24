import './testEnv.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import db, { mongoClient } from '../../../config/db.ts';
import { ensureCategoryIndexes } from '../../categories/categories.model.ts';
import { ensureProductIndexes } from '../../products/products.model.ts';
import { ensureStoreIndexes } from '../../stores/stores.model.ts';
import { ensureCartIndexes } from '../../carts/carts.model.ts';
import { ensureOrderIndexes, generateOrderNumber, ordersCollection, auditLogsCollection } from '../../orders/orders.model.ts';
import { checkoutIdempotencyKeysCollection } from '../../checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.ts';
import { ensurePaymentIndexes, generateTransactionId, paymentsCollection } from '../payments.model.ts';

export { db, mongoClient, ordersCollection, paymentsCollection, checkoutIdempotencyKeysCollection, auditLogsCollection };

export const canConnectToMongo = async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
  try {
    await mongoClient.connect();
    await db.command({ ping: 1 });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
};

export const assertReplicaSet = async (): Promise<void> => {
  const status = (await db.admin().command({ replSetGetStatus: 1 })) as { ok?: number; myState?: number };
  assert.equal(status.ok, 1, 'MongoDB replica set status must be ok=1');
  assert.equal(typeof status.myState, 'number');
};

export const ensureAllIndexes = async () => {
  await ensureStoreIndexes();
  await ensureCategoryIndexes();
  await ensureProductIndexes();
  await ensureCartIndexes();
  await ensureOrderIndexes();
  await ensurePaymentIndexes();
};

export const resetDb = async () => {
  const collections = await db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
};

export const makeAuthUser = (overrides: Partial<{ id: string; role: 'CUSTOMER' | 'ADMIN' | 'STORE_MANAGER'; status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED'; assignedStoreId: string | null }> = {}) => ({
  id: overrides.id ?? new ObjectId().toHexString(),
  role: overrides.role ?? 'CUSTOMER',
  status: overrides.status ?? 'ACTIVE',
  assignedStoreId: overrides.assignedStoreId ?? null,
});

export const seedStore = async (overrides: Partial<{ _id: ObjectId; managerId: ObjectId; name: string; status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' }> = {}) => {
  const now = new Date();
  const doc = {
    _id: overrides._id ?? new ObjectId(),
    name: overrides.name ?? `Test Store ${randomUUID().slice(0, 8)}`,
    slug: `test-store-${randomUUID().slice(0, 8)}`,
    managerId: overrides.managerId ?? new ObjectId(),
    status: overrides.status ?? 'ACTIVE',
    contact: { email: 'store@test.local', phone: '01700000000' },
    address: { line1: 'Dhaka', city: 'Dhaka' },
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('stores').insertOne(doc);
  return doc;
};

export const seedProduct = async (storeId: ObjectId, overrides: Partial<{ _id: ObjectId; name: string; regularPriceMinor: number; stockQuantity: number; isActive: boolean }> = {}) => {
  const now = new Date();
  const doc = {
    _id: overrides._id ?? new ObjectId(),
    storeId,
    categoryId: new ObjectId(),
    name: overrides.name ?? `Test Product ${randomUUID().slice(0, 6)}`,
    slug: `test-product-${randomUUID().slice(0, 8)}`,
    unit: 'kg' as const,
    regularPriceMinor: overrides.regularPriceMinor ?? 12000,
    discountedPriceMinor: null,
    stockQuantity: overrides.stockQuantity ?? 20,
    lowStockThreshold: 2,
    image: { url: 'https://example.com/p.jpg' },
    isActive: overrides.isActive ?? true,
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('products').insertOne(doc);
  return doc;
};

export const seedUser = async (overrides: Partial<{
  _id: ObjectId;
  name: string;
  email: string;
  phone: string;
  role: 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
  assignedStoreId: ObjectId | string | null;
}> = {}) => {
  const doc = {
    _id: overrides._id ?? new ObjectId(),
    name: overrides.name ?? 'Test Customer',
    email: overrides.email ?? `customer+${randomUUID().slice(0, 8)}@test.local`,
    phone: overrides.phone ?? '01711111111',
    role: overrides.role ?? 'CUSTOMER',
    status: overrides.status ?? 'ACTIVE',
    assignedStoreId: overrides.assignedStoreId ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db.collection(process.env.BETTER_AUTH_USER_COLLECTION || 'user').insertOne(doc);
  return doc;
};

export const seedOrder = async (overrides: Partial<{
  _id: ObjectId;
  orderNumber: string;
  customerId: ObjectId;
  storeId: ObjectId;
  status: 'PENDING' | 'CONFIRMED' | 'PROCESSING' | 'READY_FOR_DELIVERY' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED' | 'REJECTED';
  paymentMethod: 'COD' | 'SSLCOMMERZ';
  paymentStatus: 'UNPAID' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  totalMinor: number;
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number;
  createdAt: Date;
  stockReleasedAt: Date | null;
  cancelledAt: Date | null;
  items: any[];
}>) => {
  const now = overrides.createdAt ?? new Date();
  const productId = new ObjectId();
  const order = {
    _id: overrides._id ?? new ObjectId(),
    orderNumber: overrides.orderNumber ?? generateOrderNumber(now),
    checkoutGroupId: null,
    customerId: overrides.customerId ?? new ObjectId(),
    storeId: overrides.storeId ?? new ObjectId(),
    items: overrides.items ?? [{
      productId,
      productName: 'Seed Product',
      imageUrl: 'https://example.com/p.jpg',
      unit: 'kg',
      quantity: 1,
      unitPriceMinor: 12000,
      lineSubtotalMinor: 12000,
      discountMinor: 0,
      lineTotalMinor: 12000,
    }],
    delivery: { customerName: 'Test Customer', contactNumber: '01711111111', address: 'Dhaka' },
    subtotalMinor: overrides.subtotalMinor ?? 12000,
    discountMinor: overrides.discountMinor ?? 0,
    deliveryFeeMinor: overrides.deliveryFeeMinor ?? 6000,
    totalMinor: overrides.totalMinor ?? 18000,
    paymentMethod: overrides.paymentMethod ?? 'SSLCOMMERZ',
    paymentStatus: overrides.paymentStatus ?? 'PENDING',
    status: overrides.status ?? 'PENDING',
    statusHistory: [{ status: 'PENDING' as const, changedBy: (overrides.customerId ?? new ObjectId()).toHexString(), changedAt: now, note: null }],
    createdAt: now,
    updatedAt: now,
    cancelledAt: overrides.cancelledAt ?? null,
    stockReleasedAt: overrides.stockReleasedAt ?? null,
  };
  await ordersCollection.insertOne(order as any);
  return order;
};

export const seedPayment = async (order: any, overrides: Partial<{
  _id: ObjectId;
  transactionId: string;
  status: 'INITIATED' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  gatewaySessionKey: string | null;
  verifiedAt: Date | null;
  amountMinor: number;
  currency: 'BDT';
  callbackEvents: any[];
}> = {}) => {
  const now = new Date();
  const payment = {
    _id: overrides._id ?? new ObjectId(),
    orderId: order._id,
    customerId: order.customerId,
    gateway: 'SSLCOMMERZ' as const,
    transactionId: overrides.transactionId ?? generateTransactionId(),
    gatewaySessionKey: overrides.gatewaySessionKey ?? 'sess_test',
    amountMinor: overrides.amountMinor ?? order.totalMinor,
    currency: overrides.currency ?? ('BDT' as const),
    status: overrides.status ?? 'PENDING',
    verifiedAt: overrides.verifiedAt ?? null,
    gatewayPayloadReference: null,
    callbackEvents: overrides.callbackEvents ?? [],
    createdAt: now,
    updatedAt: now,
  };
  await paymentsCollection.insertOne(payment as any);
  return payment;
};

export const assertApiError = async (promise: Promise<unknown>, expected: { status?: number; code?: string }) => {
  try {
    await promise;
    assert.fail('Expected promise to reject');
  } catch (error: any) {
    if (expected.status !== undefined) assert.equal(error.statusCode, expected.status, `statusCode mismatch: ${error?.statusCode}`);
    if (expected.code !== undefined) assert.equal(error.code, expected.code, `code mismatch: ${error?.code}`);
    return error;
  }
};

export const withMockedFetch = async <T>(
  mock: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> => {
  const original = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
};

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
