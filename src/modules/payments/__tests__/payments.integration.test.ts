import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './testEnv.ts';
import {
  assertReplicaSet,
  canConnectToMongo,
  ensureAllIndexes,
  resetDb,
  makeAuthUser,
  seedUser,
  seedStore,
  seedProduct,
  seedOrder,
  seedPayment,
  assertApiError,
  withMockedFetch,
  jsonResponse,
  mongoClient,
  db,
  ordersCollection,
  paymentsCollection,
  checkoutIdempotencyKeysCollection,
  auditLogsCollection,
} from './helpers.ts';
import { ordersService } from '../../orders/orders.service.ts';

// Dynamic import after env bootstrap
const { paymentsService } = await import('../payments.service.ts');
const { parseSslcommerzCallbackPayload } = await import('../payments.validation.ts');

let mongoAvailable = false;
let replicaSetAvailable = false;
let skipReason = '';

before(async () => {
  const conn = await canConnectToMongo();
  if (!conn.ok) {
    skipReason = `MongoDB not reachable (${conn.reason}). Set MONGODB_URI_TEST to a replica-set MongoDB.`;
    return;
  }
  mongoAvailable = true;
  try {
    await assertReplicaSet();
    replicaSetAvailable = true;
  } catch (error) {
    skipReason = `MongoDB is reachable but not a replica set / transactions unavailable: ${error instanceof Error ? error.message : String(error)}`;
    return;
  }
  await ensureAllIndexes();
});

const maybeSkip = (t: any) => {
  if (!mongoAvailable || !replicaSetAvailable) {
    t.skip(skipReason);
    return true;
  }
  return false;
};

beforeEach(async (t) => {
  if (maybeSkip(t)) return;
  await resetDb();
});

after(async () => {
  if (mongoAvailable) {
    // Leave DB clean-ish; drop only the isolated test DB.
    try {
      if (replicaSetAvailable) await db.dropDatabase();
    } catch {
      // ignore cleanup failures
    }
    await mongoClient.close();
  }
});

const initPayload = (orderId: string) => ({ orderId });

test('initiation rejects non-owner customer (ownership enforcement)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const owner = await seedUser();
  const other = makeAuthUser({ id: (await seedUser())._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: owner._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING', totalMinor: 18000 });

  await assertApiError(
    paymentsService.initiatePayment(other, order._id.toHexString(), 'idem-owner-0001'),
    { status: 404, code: 'RESOURCE_NOT_FOUND' },
  );
});

test('initiation rejects non-SSLCommerz / non-payable orders', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();

  const cod = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'COD', paymentStatus: 'UNPAID', status: 'PENDING' });
  await assertApiError(paymentsService.initiatePayment(auth, cod._id.toHexString(), 'idem-cod-000001'), { status: 409, code: 'ORDER_NOT_PAYABLE' });

  const paid = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PAID', status: 'PENDING' });
  await assertApiError(paymentsService.initiatePayment(auth, paid._id.toHexString(), 'idem-paid-00001'), { status: 409, code: 'ORDER_NOT_PAYABLE' });
});

test('initiation requires real customer email (no fake fallback)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser({ email: '' as any });
  // remove email to simulate missing
  await db.collection(process.env.BETTER_AUTH_USER_COLLECTION || 'user').updateOne({ _id: user._id }, { $unset: { email: '' } });
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING' });

  await assertApiError(
    paymentsService.initiatePayment(auth, order._id.toHexString(), 'idem-email-0001'),
    { status: 409, code: 'PAYMENT_INITIATION_FAILED' },
  );
});

test('idempotency-key replay returns same initiation result (no duplicate gateway session)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING', totalMinor: 18000 });
  const key = 'idem-replay-0001';

  let fetchCalls = 0;
  const result = await withMockedFetch(async () => {
    fetchCalls += 1;
    return jsonResponse({ status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/test', sessionkey: 'sess_1' });
  }, () => paymentsService.initiatePayment(auth, order._id.toHexString(), key));

  const replay = await withMockedFetch(async () => {
    fetchCalls += 1;
    return jsonResponse({ status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/test2', sessionkey: 'sess_2' });
  }, () => paymentsService.initiatePayment(auth, order._id.toHexString(), key));

  assert.deepEqual(replay, result);
  assert.equal(fetchCalls, 1, 'gateway init must be called only once for replayed idempotency key');
  assert.equal(await paymentsCollection.countDocuments({ orderId: order._id }), 1);
  assert.equal(await checkoutIdempotencyKeysCollection.countDocuments({ customerId: user._id, scope: 'PAYMENT_INITIATE', key }), 1);
});

test('idempotency-key payload conflict is rejected', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const orderA = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING' });
  const orderB = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING' });
  const key = 'idem-conflict-001';

  await withMockedFetch(async () => jsonResponse({ status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/gw/1', sessionkey: 's1' }),
    () => paymentsService.initiatePayment(auth, orderA._id.toHexString(), key));

  await assertApiError(
    paymentsService.initiatePayment(auth, orderB._id.toHexString(), key),
    { status: 409, code: 'IDEMPOTENCY_CONFLICT' },
  );
});

test('concurrent initiation for same order creates at most one payment/gateway session', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING', totalMinor: 18000 });

  let fetchCalls = 0;
  const mock = async () => {
    fetchCalls += 1;
    // small delay to widen race window
    await new Promise((r) => setTimeout(r, 30));
    return jsonResponse({ status: 'SUCCESS', GatewayPageURL: `https://sandbox.sslcommerz.com/gw/${fetchCalls}`, sessionkey: `sess_${fetchCalls}` });
  };

  const [a, b] = await Promise.allSettled([
    withMockedFetch(mock, () => paymentsService.initiatePayment(auth, order._id.toHexString(), 'idem-conc-a-0001')),
    withMockedFetch(mock, () => paymentsService.initiatePayment(auth, order._id.toHexString(), 'idem-conc-b-0002')),
  ]);

  const fulfilled = [a, b].filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
  const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one concurrent initiation should succeed');
  assert.equal(rejected.length, 1);
  assert.equal((rejected[0].reason as any).code, 'PAYMENT_ALREADY_INITIATED');
  assert.equal(await paymentsCollection.countDocuments({ orderId: order._id }), 1);
  // Gateway may be called by the loser before it observes existing payment in some races? No: reservation is in txn before external call.
  // So only the winner should call gateway.
  assert.equal(fetchCalls, 1, 'only one gateway session should be started');
});

test('SSLCommerz GatewayPageURL allowlist rejects unsafe host', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING' });

  await assertApiError(
    withMockedFetch(async () => jsonResponse({ status: 'SUCCESS', GatewayPageURL: 'https://evil.example.com/pay', sessionkey: 'sess_bad' }),
      () => paymentsService.initiatePayment(auth, order._id.toHexString(), 'idem-badurl-001')),
    { status: 502, code: 'PAYMENT_INITIATION_FAILED' },
  );

  const payment = await paymentsCollection.findOne({ orderId: order._id });
  assert.ok(payment);
  assert.equal(payment?.status, 'FAILED');
});

test('SSLCommerz GatewayPageURL allowlist accepts configured sandbox host', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const auth = makeAuthUser({ id: user._id.toHexString() });
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING' });

  const result = await withMockedFetch(async () => jsonResponse({ status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/EasyCheckOut/test_checkout', sessionkey: 'sess_ok' }),
    () => paymentsService.initiatePayment(auth, order._id.toHexString(), 'idem-goodurl-01'));

  assert.match(result.gatewayPageUrl, /^https:\/\/sandbox\.sslcommerz\.com\//);
  const payment = await paymentsCollection.findOne({ orderId: order._id });
  assert.equal(payment?.status, 'PENDING');
});

test('successful server-side verification marks payment+order PAID (callback)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, paymentMethod: 'SSLCOMMERZ', paymentStatus: 'PENDING', status: 'PENDING', totalMinor: 18000, subtotalMinor: 12000, discountMinor: 0, deliveryFeeMinor: 6000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({
    status: 'VALID', tran_id: payment.transactionId, val_id: 'VAL123', amount: '180.00', currency: 'BDT', risk_level: '0',
  }), () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VAL123', amount: '180.00', currency: 'BDT', status: 'VALID' }, 'success'));

  assert.equal(result.outcome, 'success');
  assert.match(result.redirectUrl, /\/success\?/);
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PAID');
  assert.ok(p?.verifiedAt);
  assert.equal(o?.paymentStatus, 'PAID');
  assert.equal(o?.status, 'PENDING'); // order fulfillment remains pending; only payment confirmed
});

test('invalid gateway verification response does not mark PAID', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({
    status: 'FAILED', tran_id: payment.transactionId, val_id: 'VALBAD', amount: '180.00', currency: 'BDT', risk_level: '0',
  }), () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALBAD', amount: '180.00', currency: 'BDT', status: 'VALID' }, 'success'));

  assert.equal(result.outcome, 'fail');
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PENDING');
  assert.equal(o?.paymentStatus, 'PENDING');
});

test('amount mismatch is rejected and not marked PAID', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({
    status: 'VALID', tran_id: payment.transactionId, val_id: 'VALM', amount: '10.00', currency: 'BDT', risk_level: '0',
  }), () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALM', amount: '10.00', currency: 'BDT' }, 'success'));

  assert.equal(result.outcome, 'fail');
  assert.match(result.redirectUrl, /reason=verification_mismatch/);
  const p = await paymentsCollection.findOne({ _id: payment._id });
  assert.equal(p?.status, 'PENDING');
  const audits = await auditLogsCollection.find({ action: 'PAYMENT_VERIFICATION_MISMATCH', targetId: payment._id.toHexString() }).toArray();
  assert.equal(audits.length, 1);
});

test('currency mismatch is rejected and not marked PAID', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({
    status: 'VALID', tran_id: payment.transactionId, val_id: 'VALC', amount: '180.00', currency: 'USD', risk_level: '0',
  }), () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALC', amount: '180.00', currency: 'USD' }, 'success'));

  assert.equal(result.outcome, 'fail');
  assert.match(result.redirectUrl, /reason=verification_mismatch/);
  assert.equal((await paymentsCollection.findOne({ _id: payment._id }))?.status, 'PENDING');
});

test('risk_level=1 is rejected even when validation is VALID', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({
    status: 'VALID', tran_id: payment.transactionId, val_id: 'VALR', amount: '180.00', currency: 'BDT', risk_level: '1',
  }), () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALR', amount: '180.00', currency: 'BDT', risk_level: '1' }, 'success'));

  assert.equal(result.outcome, 'fail');
  const p = await paymentsCollection.findOne({ _id: payment._id });
  assert.equal(p?.status, 'PENDING');
});

test('duplicate callback/IPN handling is idempotent (no double state transition)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const mock = async () => jsonResponse({ status: 'VALID', tran_id: payment.transactionId, val_id: 'VALDUP', amount: '180.00', currency: 'BDT', risk_level: '0' });
  const payload = { tran_id: payment.transactionId, val_id: 'VALDUP', amount: '180.00', currency: 'BDT', status: 'VALID' };

  const first = await withMockedFetch(mock, () => paymentsService.handleBrowserCallback(payload, 'success'));
  const second = await withMockedFetch(mock, () => paymentsService.handleBrowserCallback(payload, 'success'));
  const ipn = await withMockedFetch(mock, () => paymentsService.handleIpn(payload));

  assert.equal(first.outcome, 'success');
  assert.equal(second.outcome, 'success');
  assert.deepEqual(ipn, { received: true });

  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PAID');
  assert.equal(o?.paymentStatus, 'PAID');
  // callback events should include at least the verified event; duplicates should not flip state back.
  assert.ok((p?.callbackEvents?.length ?? 0) >= 1);
});

test('fail callback with val_id but unavailable validation does NOT make destructive transition', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'PENDING', paymentStatus: 'PENDING' });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => { throw new Error('network down'); },
    () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALDOWN', status: 'FAILED', amount: '180.00', currency: 'BDT' }, 'fail'));

  assert.equal(result.outcome, 'fail');
  assert.match(result.redirectUrl, /reason=verification_unavailable/);
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PENDING', 'payment must remain pending when validation unavailable');
  assert.equal(o?.status, 'PENDING', 'order must not be cancelled when validation unavailable');
  assert.equal(o?.paymentStatus, 'PENDING');
  assert.equal(p?.callbackEvents?.some((e: any) => e.verificationResult?.includes('VALIDATION_UNAVAILABLE')), true);
});

test('fail callback without val_id finalizes as FAILED and cancels unpaid order with stock release once', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const product = await seedProduct(store._id, { stockQuantity: 5 });
  const order = await seedOrder({
    customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'PENDING', paymentStatus: 'PENDING',
    items: [{
      productId: product._id, productName: product.name, imageUrl: 'https://example.com/p.jpg', unit: 'kg', quantity: 2,
      unitPriceMinor: 12000, lineSubtotalMinor: 24000, discountMinor: 0, lineTotalMinor: 24000,
    }],
  });
  // simulate stock already reserved (decremented by checkout)
  await db.collection('products').updateOne({ _id: product._id }, { $set: { stockQuantity: 3 } });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, status: 'FAILED', amount: '180.00', currency: 'BDT' }, 'fail');
  assert.equal(result.outcome, 'fail');

  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  const prod = await db.collection('products').findOne({ _id: product._id });
  assert.equal(p?.status, 'FAILED');
  assert.equal(o?.status, 'CANCELLED');
  assert.equal(o?.paymentStatus, 'FAILED');
  assert.equal(prod?.stockQuantity, 5, 'stock should be released once');

  // duplicate fail callback should not double-restock
  const result2 = await paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, status: 'FAILED', amount: '180.00', currency: 'BDT' }, 'fail');
  assert.equal(result2.outcome, 'fail');
  const prod2 = await db.collection('products').findOne({ _id: product._id });
  assert.equal(prod2?.stockQuantity, 5, 'stock must not be released twice');
});

test('no-val_id fail/cancel with amount mismatch is not finalized destructively', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'PENDING', paymentStatus: 'PENDING' });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, status: 'FAILED', amount: '1.00', currency: 'BDT' }, 'fail');
  assert.equal(result.outcome, 'fail');
  assert.match(result.redirectUrl, /reason=verification_mismatch/);
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PENDING');
  assert.equal(o?.status, 'PENDING');
});

test('out-of-order success after fail: verified success wins (no destructive false-finalization)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'PENDING', paymentStatus: 'PENDING' });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  // fail callback arrives but validation is unavailable (has val_id) -> no destructive transition
  await withMockedFetch(async () => { throw new Error('timeout'); },
    () => paymentsService.handleBrowserCallback({ tran_id: payment.transactionId, val_id: 'VALO', status: 'FAILED', amount: '180.00', currency: 'BDT' }, 'fail'));

  // later IPN/success verifies as VALID
  const result = await withMockedFetch(async () => jsonResponse({ status: 'VALID', tran_id: payment.transactionId, val_id: 'VALO', amount: '180.00', currency: 'BDT', risk_level: '0' }),
    () => paymentsService.handleIpn({ tran_id: payment.transactionId, val_id: 'VALO', status: 'VALID', amount: '180.00', currency: 'BDT' }));

  assert.deepEqual(result, { received: true });
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  assert.equal(p?.status, 'PAID');
  assert.equal(o?.paymentStatus, 'PAID');
  assert.equal(o?.status, 'PENDING');
});

test('late verified payment after order cancellation marks payment PAID but does not reopen order/restock', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const product = await seedProduct(store._id, { stockQuantity: 5 });
  const now = new Date();
  const order = await seedOrder({
    customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'CANCELLED', paymentStatus: 'CANCELLED', cancelledAt: now, stockReleasedAt: now,
    items: [{ productId: product._id, productName: product.name, imageUrl: 'https://example.com/p.jpg', unit: 'kg', quantity: 2, unitPriceMinor: 12000, lineSubtotalMinor: 24000, discountMinor: 0, lineTotalMinor: 24000 }],
  });
  const payment = await seedPayment(order, { status: 'PENDING', amountMinor: 18000 });

  const result = await withMockedFetch(async () => jsonResponse({ status: 'VALID', tran_id: payment.transactionId, val_id: 'VALLATE', amount: '180.00', currency: 'BDT', risk_level: '0' }),
    () => paymentsService.handleIpn({ tran_id: payment.transactionId, val_id: 'VALLATE', status: 'VALID', amount: '180.00', currency: 'BDT' }));

  assert.deepEqual(result, { received: true });
  const p = await paymentsCollection.findOne({ _id: payment._id });
  const o = await ordersCollection.findOne({ _id: order._id });
  const prod = await db.collection('products').findOne({ _id: product._id });
  assert.equal(p?.status, 'PAID');
  assert.equal(o?.status, 'CANCELLED', 'order must not reopen');
  assert.equal(o?.paymentStatus, 'CANCELLED', 'cancelled order paymentStatus must not become PAID');
  assert.equal(prod?.stockQuantity, 5, 'stock must not change');
  const refundAudit = await auditLogsCollection.find({ action: 'PAYMENT_LATE_SUCCESS_REFUND_REVIEW', targetId: payment._id.toHexString() }).toArray();
  assert.equal(refundAudit.length >= 1, true);
});

test('cancelExpiredUnpaidOnlineOrder syncs payment to CANCELLED and releases stock once', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const user = await seedUser();
  const store = await seedStore();
  const product = await seedProduct(store._id, { stockQuantity: 3 });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000); // 2 hours ago
  const order = await seedOrder({
    customerId: user._id, storeId: store._id, totalMinor: 18000, status: 'PENDING', paymentStatus: 'PENDING', createdAt: old,
    items: [{ productId: product._id, productName: product.name, imageUrl: 'https://example.com/p.jpg', unit: 'kg', quantity: 2, unitPriceMinor: 12000, lineSubtotalMinor: 24000, discountMinor: 0, lineTotalMinor: 24000 }],
  });
  const payment = await seedPayment(order, { status: 'INITIATED', amountMinor: 18000 });

  const first = await ordersService.cancelExpiredUnpaidOnlineOrder(order._id.toHexString());
  assert.ok(first);
  assert.equal(first?.status, 'CANCELLED');
  assert.equal(first?.paymentStatus, 'CANCELLED');

  const p = await paymentsCollection.findOne({ _id: payment._id });
  const prod = await db.collection('products').findOne({ _id: product._id });
  assert.equal(p?.status, 'CANCELLED');
  assert.equal(prod?.stockQuantity, 5);

  // second run must not double-release stock
  const second = await ordersService.cancelExpiredUnpaidOnlineOrder(order._id.toHexString());
  assert.equal(second, null);
  const prod2 = await db.collection('products').findOne({ _id: product._id });
  assert.equal(prod2?.stockQuantity, 5);
});

test('payment status endpoint enforces ownership (customer cannot read others)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  const owner = await seedUser();
  const other = await seedUser();
  const store = await seedStore();
  const order = await seedOrder({ customerId: owner._id, storeId: store._id, totalMinor: 18000 });
  const payment = await seedPayment(order, { status: 'PENDING' });

  await assertApiError(
    paymentsService.getPaymentStatus(makeAuthUser({ id: other._id.toHexString(), role: 'CUSTOMER' }), payment._id.toHexString()),
    { status: 404, code: 'PAYMENT_NOT_FOUND' },
  );

  const own = await paymentsService.getPaymentStatus(makeAuthUser({ id: owner._id.toHexString(), role: 'CUSTOMER' }), payment._id.toHexString());
  assert.equal(own.id, payment._id.toHexString());

  const admin = await paymentsService.getPaymentStatus(makeAuthUser({ id: new (await import('mongodb')).ObjectId().toHexString(), role: 'ADMIN' }), payment._id.toHexString());
  assert.equal(admin.id, payment._id.toHexString());
});

test('parseSslcommerzCallbackPayload safely extracts only expected fields from mixed shapes', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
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

test('transaction rollback: failed order insert after stock decrement does not leak stock change (Mongo tx)', async (t) => {
  if (!mongoAvailable || !replicaSetAvailable) return t.skip(skipReason);
  // This exercises the Mongo transaction/replica-set requirement directly.
  const store = await seedStore();
  const product = await seedProduct(store._id, { stockQuantity: 5 });
  const user = await seedUser();

  const session = mongoClient.startSession();
  await assert.rejects(async () => {
    await session.withTransaction(async () => {
      await db.collection('products').updateOne({ _id: product._id }, { $inc: { stockQuantity: -2 } }, { session });
      // force failure
      throw new Error('boom');
    });
  }, /boom/);
  await session.endSession();

  const after = await db.collection('products').findOne({ _id: product._id });
  assert.equal(after?.stockQuantity, 5, 'stock decrement must roll back on transaction error');
});
