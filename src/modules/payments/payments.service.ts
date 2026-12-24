import { ObjectId, type ClientSession } from 'mongodb';
import db, { mongoClient } from '../../config/db.ts';
import type { AuthUser } from '../../middlewares/auth.ts';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import { ordersCollection, auditLogsCollection, ensureOrderIndexes } from '../orders/orders.model.ts';
import {
  checkoutIdempotencyKeysCollection,
  hashIdempotencyPayload,
  IDEMPOTENCY_RETENTION_HOURS,
} from '../checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.ts';
import type { Order, OrderPaymentStatus, OrderStatus } from '../orders/orders.model.ts';
import { ordersService } from '../orders/orders.service.ts';
import {
  ensurePaymentIndexes,
  generateTransactionId,
  getClientPaymentResultBaseUrl,
  getPaymentCallbackBaseUrl,
  getSslcommerzConfig,
  isValidTransactionId,
  paymentsCollection,
  toPaymentInitiation,
  toPaymentSummary,
  type Payment,
  type PaymentCallbackEventType,
  type PaymentInitiation,
  type PaymentSummary,
  type SslcommerzCallbackPayload,
  type SslcommerzValidationResult,
} from './payments.model.ts';

type CallbackOutcome = 'success' | 'fail' | 'cancel';

interface InitiatePaymentResult extends PaymentInitiation {}

interface PaymentStatusResult extends PaymentSummary {}

interface ProcessCallbackResult {
  redirectUrl: string;
  outcome: CallbackOutcome;
  paymentId?: string;
  orderId?: string;
  transactionId?: string;
}

interface SslcommerzInitResponse {
  status?: string;
  failedreason?: string;
  sessionkey?: string;
  GatewayPageURL?: string;
  [key: string]: unknown;
}

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;

const getSafeString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * Convert a BDT decimal amount string/number (e.g. "120.00") to integer paisa.
 * Uses Math.round(Number(amount) * 100) to avoid floating-point drift in minor-unit conversion.
 */
const parseAmountToMinor = (value: unknown): number | null => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 100);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [wholePart, fractionPart = ''] = trimmed.split('.');
  const whole = Number(wholePart);
  const fraction = Number((fractionPart + '00').slice(0, 2));
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(fraction)) return null;
  const minor = whole * 100 + fraction;
  // Defensive cross-check against float conversion.
  const rounded = Math.round(Number(trimmed) * 100);
  if (rounded !== minor) return minor; // prefer exact decimal parse
  return minor;
};

const formatMinorAsBdtAmount = (amountMinor: number): string => (amountMinor / 100).toFixed(2);

const isRisky = (riskLevel: unknown): boolean => {
  const value = getSafeString(typeof riskLevel === 'number' ? String(riskLevel) : (riskLevel as string | undefined));
  return value === '1';
};

const buildClientRedirectUrl = (
  outcome: CallbackOutcome,
  params: { orderId?: string; paymentId?: string; transactionId?: string; reason?: string },
): string => {
  const base = getClientPaymentResultBaseUrl();
  const url = new URL(`/${outcome}`, `${base}/`);
  if (params.orderId) url.searchParams.set('orderId', params.orderId);
  if (params.paymentId) url.searchParams.set('paymentId', params.paymentId);
  if (params.transactionId) url.searchParams.set('transactionId', params.transactionId);
  if (params.reason) url.searchParams.set('reason', params.reason);
  return url.toString();
};

const appendPaymentAudit = async (
  entry: {
    actorId: string;
    actorRole: 'CUSTOMER' | 'ADMIN' | 'SYSTEM';
    action: string;
    targetId: string;
    safeMetadata?: Record<string, unknown>;
  },
  session?: ClientSession,
): Promise<void> => {
  await auditLogsCollection.insertOne(
    {
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: 'payment',
      targetId: entry.targetId,
      ...(entry.safeMetadata ? { safeMetadata: entry.safeMetadata } : {}),
      createdAt: new Date(),
    },
    session ? { session } : undefined,
  );
};

const appendOrderAudit = async (
  entry: {
    actorId: string;
    actorRole: 'CUSTOMER' | 'ADMIN' | 'SYSTEM';
    action: string;
    targetId: string;
    safeMetadata?: Record<string, unknown>;
  },
  session?: ClientSession,
): Promise<void> => {
  await auditLogsCollection.insertOne(
    {
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: 'order',
      targetId: entry.targetId,
      ...(entry.safeMetadata ? { safeMetadata: entry.safeMetadata } : {}),
      createdAt: new Date(),
    },
    session ? { session } : undefined,
  );
};

const getSslcommerzInitUrl = (): string => {
  const { apiBaseUrl } = getSslcommerzConfig();
  return `${apiBaseUrl}/gwprocess/v4/api.php`;
};

const getSslcommerzValidationUrl = (valId: string): string => {
  const { apiBaseUrl, storeId, storePassword } = getSslcommerzConfig();
  const url = new URL(`${apiBaseUrl}/validator/api/validationserverAPI.php`);
  url.searchParams.set('val_id', valId);
  url.searchParams.set('store_id', storeId);
  url.searchParams.set('store_passwd', storePassword);
  url.searchParams.set('format', 'json');
  return url.toString();
};

const assertSslcommerzConfig = () => {
  const { storeId, storePassword } = getSslcommerzConfig();
  if (!storeId || !storePassword) {
    throw new ApiError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway is not configured.');
  }
};

const getAllowedGatewayHosts = (): Set<string> => {
  const { apiBaseUrl } = getSslcommerzConfig();
  const configuredHost = new URL(apiBaseUrl).hostname.toLowerCase();
  // Allow configured SSLCommerz host and its direct subdomains only.
  return new Set([configuredHost]);
};

const assertSafeGatewayPageUrl = (gatewayPageUrl: string): string => {
  let url: URL;
  try {
    url = new URL(gatewayPageUrl);
  } catch {
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway returned an invalid redirect URL.');
  }

  if (url.protocol !== 'https:') {
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway redirect URL must use HTTPS.');
  }

  const hostname = url.hostname.toLowerCase();
  const allowedHosts = getAllowedGatewayHosts();
  const isAllowed = [...allowedHosts].some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`));
  if (!isAllowed) {
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway redirect URL host is not allowed.');
  }

  // Do not return credentials/fragments.
  url.username = '';
  url.password = '';
  url.hash = '';
  return url.toString();
};

const getCustomerContact = async (
  customerId: ObjectId,
): Promise<{ name: string; email: string; phone?: string }> => {
  const collectionName = process.env.BETTER_AUTH_USER_COLLECTION || 'user';
  const user = await db
    .collection<{ _id: ObjectId; name?: string; email?: string; phone?: string }>(collectionName)
    .findOne({ _id: customerId }, { projection: { name: 1, email: 1, phone: 1 } });

  const email = user?.email?.trim();
  if (!email) {
    throw new ApiError(
      409,
      'PAYMENT_INITIATION_FAILED',
      'A verified customer email is required before starting online payment.',
    );
  }

  // Basic sanity check; Better Auth should own email validation, but do not send an obviously invalid value to gateway.
  const emailLooksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
  if (!emailLooksValid) {
    throw new ApiError(
      409,
      'PAYMENT_INITIATION_FAILED',
      'Customer email is invalid for payment initiation.',
    );
  }

  return {
    name: user?.name?.trim() || 'GreenBasket Customer',
    email,
    ...(user?.phone?.trim() ? { phone: user.phone.trim() } : {}),
  };
};

const callSslcommerzInit = async (params: {
  order: Order;
  payment: Payment;
  customer: { name: string; email: string; phone?: string };
}): Promise<SslcommerzInitResponse> => {
  assertSslcommerzConfig();
  const { storeId, storePassword } = getSslcommerzConfig();
  const callbackBase = getPaymentCallbackBaseUrl();
  const amount = formatMinorAsBdtAmount(params.payment.amountMinor);

  const body = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: amount,
    currency: params.payment.currency,
    tran_id: params.payment.transactionId,
    success_url: `${callbackBase}/payments/sslcommerz/success`,
    fail_url: `${callbackBase}/payments/sslcommerz/fail`,
    cancel_url: `${callbackBase}/payments/sslcommerz/cancel`,
    ipn_url: `${callbackBase}/payments/sslcommerz/ipn`,
    emi_option: '0',
    cus_name: params.order.delivery.customerName || params.customer.name,
    cus_email: params.customer.email,
    cus_add1: params.order.delivery.address,
    cus_city: 'Dhaka',
    cus_postcode: '1200',
    cus_country: 'Bangladesh',
    cus_phone: params.order.delivery.contactNumber,
    shipping_method: 'NO',
    product_name: `GreenBasket Order ${params.order.orderNumber}`,
    product_category: 'Grocery',
    product_profile: 'general',
    num_of_item: String(params.order.items.reduce((sum, item) => sum + item.quantity, 0)),
    value_a: params.order._id.toHexString(),
    value_b: params.payment._id.toHexString(),
    value_c: params.order.customerId.toHexString(),
  });

  let response: Response;
  try {
    response = await fetch(getSslcommerzInitUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ApiError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway is currently unavailable. Please retry.');
  }

  if (!response.ok) {
    throw new ApiError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway is currently unavailable. Please retry.');
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway returned an invalid response.');
  }

  if (!json || typeof json !== 'object') {
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway returned an invalid response.');
  }

  return json as SslcommerzInitResponse;
};

const callSslcommerzValidation = async (valId: string): Promise<SslcommerzValidationResult> => {
  assertSslcommerzConfig();
  let response: Response;
  try {
    response = await fetch(getSslcommerzValidationUrl(valId), {
      method: 'GET',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ApiError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway verification is currently unavailable.');
  }

  if (!response.ok) {
    throw new ApiError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway verification is currently unavailable.');
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new ApiError(400, 'PAYMENT_VERIFICATION_FAILED', 'Payment verification response was invalid.');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new ApiError(400, 'PAYMENT_VERIFICATION_FAILED', 'Payment verification response was invalid.');
  }
  return json as SslcommerzValidationResult;
};

const assertOrderPayable = (order: Order): void => {
  if (order.paymentMethod !== 'SSLCOMMERZ') {
    throw new ApiError(409, 'ORDER_NOT_PAYABLE', 'This order does not use online payment.');
  }
  if (order.status !== 'PENDING') {
    throw new ApiError(409, 'ORDER_NOT_PAYABLE', 'This order is not payable in its current state.', {
      orderStatus: order.status,
    });
  }
  if (order.paymentStatus === 'PAID') {
    throw new ApiError(409, 'ORDER_NOT_PAYABLE', 'This order has already been paid.');
  }
  if (!['PENDING', 'UNPAID', 'FAILED'].includes(order.paymentStatus)) {
    throw new ApiError(409, 'ORDER_NOT_PAYABLE', 'This order is not payable in its current state.', {
      paymentStatus: order.paymentStatus,
    });
  }
};

const initiatePayment = async (
  authUser: AuthUser,
  orderId: string,
  idempotencyKey: string,
): Promise<PaymentInitiation> => {
  await ensurePaymentIndexes();
  await ensureOrderIndexes();

  const customerObjectId = parseObjectId(authUser.id, 'customerId');
  const orderObjectId = parseObjectId(orderId, 'orderId');
  const payloadHash = hashIdempotencyPayload({ orderId: orderObjectId.toHexString() });

  const existingKey = await checkoutIdempotencyKeysCollection.findOne({
    customerId: customerObjectId,
    scope: 'PAYMENT_INITIATE',
    key: idempotencyKey,
  });
  if (existingKey) {
    if (existingKey.payloadHash !== payloadHash) {
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different payload.', {
        field: 'Idempotency-Key',
      });
    }
    return existingKey.result as PaymentInitiation;
  }

  // Short DB transaction: validate order + reserve the single payment attempt.
  // IMPORTANT: no external SSLCommerz HTTP call inside this transaction.
  const session = mongoClient.startSession();
  let reserved: { order: Order; payment: Payment; customer: { name: string; email: string; phone?: string } };
  try {
    reserved = await session.withTransaction(async () => {
      const existingInTxn = await checkoutIdempotencyKeysCollection.findOne(
        { customerId: customerObjectId, scope: 'PAYMENT_INITIATE', key: idempotencyKey },
        { session },
      );
      if (existingInTxn) {
        if (existingInTxn.payloadHash !== payloadHash) {
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different payload.', {
            field: 'Idempotency-Key',
          });
        }
        return { replay: existingInTxn.result as PaymentInitiation } as unknown as {
          order: Order;
          payment: Payment;
          customer: { name: string; email: string; phone?: string };
        };
      }

      const order = (await ordersCollection.findOne({ _id: orderObjectId }, { session })) as Order | null;
      if (!order) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested order was not found.', { orderId });
      }
      if (!order.customerId.equals(customerObjectId)) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested order was not found.', { orderId });
      }

      assertOrderPayable(order);

      const existingPayment = await paymentsCollection.findOne({ orderId: order._id }, { session });
      if (existingPayment) {
        // One payment attempt per order. Do not start a second gateway session.
        throw new ApiError(409, 'PAYMENT_ALREADY_INITIATED', 'A payment attempt already exists for this order.', {
          paymentId: existingPayment._id.toHexString(),
          status: existingPayment.status,
        });
      }

      const now = new Date();
      let createdPayment: Payment | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const transactionId = generateTransactionId();
        const candidate: Payment = {
          _id: new ObjectId(),
          orderId: order._id,
          customerId: order.customerId,
          gateway: 'SSLCOMMERZ',
          transactionId,
          gatewaySessionKey: null,
          amountMinor: order.totalMinor,
          currency: 'BDT',
          status: 'INITIATED',
          verifiedAt: null,
          gatewayPayloadReference: null,
          callbackEvents: [],
          createdAt: now,
          updatedAt: now,
        };
        try {
          await paymentsCollection.insertOne(candidate, { session });
          createdPayment = candidate;
          break;
        } catch (error) {
          if (isDuplicateKeyError(error)) {
            const byOrder = await paymentsCollection.findOne({ orderId: order._id }, { session, projection: { _id: 1 } });
            if (byOrder) {
              throw new ApiError(409, 'PAYMENT_ALREADY_INITIATED', 'A payment attempt already exists for this order.', {
                paymentId: byOrder._id.toHexString(),
              });
            }
            continue; // transactionId collision, retry
          }
          throw error;
        }
      }

      if (!createdPayment) {
        throw new ApiError(409, 'PAYMENT_INITIATION_FAILED', 'A payment transaction could not be created. Please retry.');
      }

      const customer = await getCustomerContact(order.customerId);
      return { order, payment: createdPayment, customer };
    });
  } finally {
    await session.endSession();
  }

  // Idempotency key replay discovered inside transaction.
  if ((reserved as unknown as { replay?: PaymentInitiation }).replay) {
    return (reserved as unknown as { replay: PaymentInitiation }).replay;
  }

  // External gateway call happens OUTSIDE any MongoDB transaction.
  let initResponse: SslcommerzInitResponse;
  try {
    initResponse = await callSslcommerzInit({ order: reserved.order, payment: reserved.payment, customer: reserved.customer });
  } catch (error) {
    // Record gateway-unavailable failure; do not leave a dangling INITIATED attempt unmarked.
    await paymentsCollection.updateOne(
      { _id: reserved.payment._id, status: 'INITIATED' },
      {
        $set: { status: 'FAILED', updatedAt: new Date() },
        $push: {
          callbackEvents: {
            eventType: 'FAIL',
            receivedAt: new Date(),
            verificationResult: 'INIT_GATEWAY_UNAVAILABLE',
          },
        },
      },
    );
    throw error;
  }

  const gatewayStatus = getSafeString(initResponse.status)?.toUpperCase();
  const rawGatewayPageUrl = getSafeString(initResponse.GatewayPageURL);
  const sessionKey = getSafeString(initResponse.sessionkey) ?? null;

  if (gatewayStatus !== 'SUCCESS' || !rawGatewayPageUrl) {
    const failedReason = getSafeString(initResponse.failedreason);
    await paymentsCollection.updateOne(
      { _id: reserved.payment._id, status: 'INITIATED' },
      {
        $set: { status: 'FAILED', gatewaySessionKey: sessionKey, gatewayPayloadReference: null, updatedAt: new Date() },
        $push: {
          callbackEvents: {
            eventType: 'FAIL',
            receivedAt: new Date(),
            verificationResult: `INIT_FAILED:${failedReason ?? 'UNKNOWN'}`.slice(0, 120),
          },
        },
      },
    );
    throw new ApiError(502, 'PAYMENT_INITIATION_FAILED', 'Payment gateway could not start a checkout session.', {
      gatewayStatus: gatewayStatus ?? null,
    });
  }

  const gatewayPageUrl = assertSafeGatewayPageUrl(rawGatewayPageUrl);

  // Persist gateway session + idempotency result atomically.
  const session2 = mongoClient.startSession();
  try {
    return await session2.withTransaction(async () => {
      const existingInTxn = await checkoutIdempotencyKeysCollection.findOne(
        { customerId: customerObjectId, scope: 'PAYMENT_INITIATE', key: idempotencyKey },
        { session: session2 },
      );
      if (existingInTxn) {
        if (existingInTxn.payloadHash !== payloadHash) {
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different payload.', {
            field: 'Idempotency-Key',
          });
        }
        return existingInTxn.result as PaymentInitiation;
      }

      const now = new Date();
      const updatedPayment = await paymentsCollection.findOneAndUpdate(
        { _id: reserved.payment._id, status: { $in: ['INITIATED', 'PENDING'] } },
        { $set: { status: 'PENDING', gatewaySessionKey: sessionKey, updatedAt: now } },
        { session: session2, returnDocument: 'after' },
      );
      const finalPayment = (updatedPayment ?? (await paymentsCollection.findOne({ _id: reserved.payment._id }, { session: session2 }))) as Payment | null;
      if (!finalPayment) {
        throw new ApiError(500, 'INTERNAL_SERVER_ERROR', 'Payment record could not be loaded after initiation.');
      }
      if (finalPayment.status === 'PAID') {
        // Defensive: do not regress a verified payment.
        const existingPaid = toPaymentInitiation(finalPayment, gatewayPageUrl);
        return existingPaid;
      }
      if (finalPayment.status !== 'PENDING' && finalPayment.status !== 'INITIATED') {
        throw new ApiError(409, 'PAYMENT_STATE_CONFLICT', 'Payment state changed during initiation.', {
          status: finalPayment.status,
        });
      }

      await ordersCollection.updateOne(
        { _id: reserved.order._id, paymentStatus: { $in: ['PENDING', 'UNPAID', 'FAILED'] } },
        { $set: { paymentStatus: 'PENDING', updatedAt: now } },
        { session: session2 },
      );

      const initiation = toPaymentInitiation(finalPayment, gatewayPageUrl);

      await checkoutIdempotencyKeysCollection.insertOne(
        {
          customerId: customerObjectId,
          key: idempotencyKey,
          scope: 'PAYMENT_INITIATE',
          payloadHash,
          result: initiation,
          createdAt: now,
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_RETENTION_HOURS * 60 * 60 * 1000),
        },
        { session: session2 },
      );

      await appendPaymentAudit(
        {
          actorId: authUser.id,
          actorRole: 'CUSTOMER',
          action: 'PAYMENT_INITIATED',
          targetId: finalPayment._id.toHexString(),
          safeMetadata: {
            orderId: reserved.order._id.toHexString(),
            transactionId: finalPayment.transactionId,
            amountMinor: finalPayment.amountMinor,
            currency: finalPayment.currency,
          },
        },
        session2,
      );

      return initiation;
    });
  } finally {
    await session2.endSession();
  }
};

const getPaymentStatus = async (authUser: AuthUser, paymentId: string): Promise<PaymentStatusResult> => {
  await ensurePaymentIndexes();
  const _id = parseObjectId(paymentId, 'paymentId');
  const payment = await paymentsCollection.findOne({ _id });
  if (!payment) {
    throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'The requested payment was not found.');
  }

  if (authUser.role === 'CUSTOMER' && !payment.customerId.equals(authUser.id)) {
    throw new ApiError(404, 'PAYMENT_NOT_FOUND', 'The requested payment was not found.');
  }
  if (authUser.role !== 'CUSTOMER' && authUser.role !== 'ADMIN') {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to view this payment.');
  }

  return toPaymentSummary(payment as Payment);
};

const safeEventResult = (parts: Array<string | undefined | null>): string =>
  parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join('|').slice(0, 200);

const findPaymentForCallback = async (
  payload: SslcommerzCallbackPayload,
  session?: ClientSession,
): Promise<Payment | null> => {
  const tranId = payload.tran_id;
  if (!tranId || !isValidTransactionId(tranId)) return null;
  const found = await paymentsCollection.findOne({ transactionId: tranId }, session ? { session } : undefined);
  return (found as Payment | null) ?? null;
};

const verificationMatchesPayment = (
  payment: Payment,
  order: Order,
  payload: SslcommerzCallbackPayload,
  validation: SslcommerzValidationResult,
): { ok: true } | { ok: false; reason: string } => {
  const validationStatus = getSafeString(validation.status)?.toUpperCase();
  const isValid = validationStatus === 'VALID' || validationStatus === 'VALIDATED';
  if (!isValid) {
    return { ok: false, reason: `INVALID_STATUS:${validationStatus ?? 'MISSING'}` };
  }

  const tranId = getSafeString(validation.tran_id) ?? payload.tran_id;
  if (!tranId || tranId !== payment.transactionId) {
    return { ok: false, reason: 'TRAN_ID_MISMATCH' };
  }

  const valId = getSafeString(validation.val_id) ?? payload.val_id;
  if (!valId) {
    return { ok: false, reason: 'VAL_ID_MISSING' };
  }

  const currency = (getSafeString(validation.currency) ?? payload.currency ?? '').toUpperCase();
  if (currency !== 'BDT' || payment.currency !== 'BDT') {
    return { ok: false, reason: 'CURRENCY_MISMATCH' };
  }

  const amountMinor = parseAmountToMinor(validation.amount ?? payload.amount);
  if (amountMinor === null) {
    return { ok: false, reason: 'AMOUNT_INVALID' };
  }
  if (amountMinor !== payment.amountMinor || amountMinor !== order.totalMinor) {
    return { ok: false, reason: 'AMOUNT_MISMATCH' };
  }

  // risk_level '1' indicates risky/fraudulent transaction; do not treat as successful payment.
  if (isRisky(validation.risk_level ?? payload.risk_level)) {
    return { ok: false, reason: 'RISK_LEVEL_1' };
  }

  return { ok: true };
};

const updateOrderPaymentStatus = async (
  orderId: ObjectId,
  expectedPaymentStatuses: OrderPaymentStatus[],
  set: Partial<Pick<Order, 'paymentStatus' | 'status' | 'updatedAt' | 'cancelledAt' | 'statusHistory'>>,
  session: ClientSession,
): Promise<Order | null> => {
  return ordersCollection.findOneAndUpdate(
    { _id: orderId, paymentStatus: { $in: expectedPaymentStatuses } },
    { $set: set },
    { session, returnDocument: 'after' },
  ) as Promise<Order | null>;
};

const cancelUnpaidOnlineOrder = async (
  order: Order,
  nextOrderPaymentStatus: Extract<OrderPaymentStatus, 'FAILED' | 'CANCELLED'>,
  actorId: string,
  actorRole: 'SYSTEM' | 'ADMIN',
  note: string,
  session: ClientSession,
): Promise<Order> => {
  if (order.status === 'CANCELLED') {
    // Idempotent: still release stock once and sync payment status if needed.
    await ordersService.releaseOrderStockOnce(order, session);
    if (order.paymentStatus !== nextOrderPaymentStatus && order.paymentStatus !== 'PAID') {
      await updateOrderPaymentStatus(
        order._id,
        [order.paymentStatus],
        { paymentStatus: nextOrderPaymentStatus, updatedAt: new Date() },
        session,
      );
      const synced = (await ordersCollection.findOne({ _id: order._id }, { session })) as Order | null;
      return synced ?? order;
    }
    return order;
  }

  const now = new Date();
  const updated = await updateOrderPaymentStatus(
    order._id,
    [order.paymentStatus],
    {
      status: 'CANCELLED',
      paymentStatus: nextOrderPaymentStatus,
      cancelledAt: order.cancelledAt ?? now,
      updatedAt: now,
      statusHistory: [
        ...order.statusHistory,
        { status: 'CANCELLED', changedBy: actorId, changedAt: now, note },
      ],
    },
    session,
  );

  // If concurrent transition happened, re-read.
  const finalOrder = (updated ?? (await ordersCollection.findOne({ _id: order._id }, { session }))) as Order | null;
  if (!finalOrder) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Order not found during payment cancellation.');
  }

  if (finalOrder.status === 'CANCELLED' || finalOrder.status === 'REJECTED') {
    await ordersService.releaseOrderStockOnce(finalOrder, session);
  }

  await appendOrderAudit(
    {
      actorId,
      actorRole,
      action: 'ORDER_CANCELLED_BY_PAYMENT',
      targetId: finalOrder._id.toHexString(),
      safeMetadata: {
        orderNumber: finalOrder.orderNumber,
        fromStatus: order.status,
        toStatus: finalOrder.status,
        paymentStatus: nextOrderPaymentStatus,
      },
    },
    session,
  );

  return finalOrder;
};

const processCallback = async (
  payload: SslcommerzCallbackPayload,
  expectedOutcome: CallbackOutcome,
  eventType: PaymentCallbackEventType,
): Promise<ProcessCallbackResult> => {
  await ensurePaymentIndexes();
  await ensureOrderIndexes();

  const tranId = payload.tran_id;
  if (!tranId || !isValidTransactionId(tranId)) {
    return {
      redirectUrl: buildClientRedirectUrl(expectedOutcome, { reason: 'invalid_transaction' }),
      outcome: expectedOutcome,
    };
  }

  const payment = await findPaymentForCallback(payload);
  if (!payment) {
    return {
      redirectUrl: buildClientRedirectUrl(expectedOutcome, { transactionId: tranId, reason: 'payment_not_found' }),
      outcome: expectedOutcome,
      transactionId: tranId,
    };
  }

  const order = (await ordersCollection.findOne({ _id: payment.orderId })) as Order | null;
  if (!order) {
    return {
      redirectUrl: buildClientRedirectUrl(expectedOutcome, {
        paymentId: payment._id.toHexString(),
        transactionId: tranId,
        reason: 'order_not_found',
      }),
      outcome: expectedOutcome,
      paymentId: payment._id.toHexString(),
      transactionId: tranId,
    };
  }

  const baseRedirect = {
    paymentId: payment._id.toHexString(),
    orderId: order._id.toHexString(),
    transactionId: payment.transactionId,
  };

  // Idempotent terminal handling (no DB mutation needed).
  if (payment.status === 'PAID') {
    return { redirectUrl: buildClientRedirectUrl('success', baseRedirect), outcome: 'success', ...baseRedirect };
  }
  if (payment.status === 'FAILED') {
    return { redirectUrl: buildClientRedirectUrl('fail', baseRedirect), outcome: 'fail', ...baseRedirect };
  }
  if (payment.status === 'CANCELLED' || payment.status === 'REFUNDED') {
    return { redirectUrl: buildClientRedirectUrl('cancel', baseRedirect), outcome: 'cancel', ...baseRedirect };
  }

  // Perform any SSLCommerz validation API call OUTSIDE MongoDB transactions.
  let validation: SslcommerzValidationResult | null = null;
  let validationError: unknown = null;
  const shouldValidate = expectedOutcome === 'success' || Boolean(payload.val_id);
  if (shouldValidate && payload.val_id) {
    try {
      validation = await callSslcommerzValidation(payload.val_id);
    } catch (error) {
      validationError = error;
    }
  }

  const session = mongoClient.startSession();
  try {
    return await session.withTransaction(async () => {
      const currentPayment = await paymentsCollection.findOne({ _id: payment._id }, { session }) as Payment | null;
      const currentOrder = await ordersCollection.findOne({ _id: order._id }, { session }) as Order | null;
      if (!currentPayment || !currentOrder) {
        return { redirectUrl: buildClientRedirectUrl(expectedOutcome, { ...baseRedirect, reason: 'not_found' }), outcome: expectedOutcome, ...baseRedirect };
      }

      // Idempotent terminal handling under transaction.
      if (currentPayment.status === 'PAID') {
        return { redirectUrl: buildClientRedirectUrl('success', baseRedirect), outcome: 'success', ...baseRedirect };
      }
      if (currentPayment.status === 'FAILED') {
        return { redirectUrl: buildClientRedirectUrl('fail', baseRedirect), outcome: 'fail', ...baseRedirect };
      }
      if (currentPayment.status === 'CANCELLED' || currentPayment.status === 'REFUNDED') {
        return { redirectUrl: buildClientRedirectUrl('cancel', baseRedirect), outcome: 'cancel', ...baseRedirect };
      }

      const now = new Date();

      if (expectedOutcome === 'success') {
        const valId = payload.val_id;
        if (!valId) {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id, status: { $in: ['INITIATED', 'PENDING'] } },
            {
              $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult(['MISSING_VAL_ID', payload.status ?? null]) } },
              $set: { updatedAt: now },
            },
            { session },
          );
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_failed' }), outcome: 'fail', ...baseRedirect };
        }
        if (!validation) {
          const reason = validationError instanceof ApiError ? validationError.code : 'VALIDATION_UNAVAILABLE';
          await paymentsCollection.updateOne(
            { _id: currentPayment._id },
            { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult(['VERIFY_UNAVAILABLE', reason]) } }, $set: { updatedAt: now } },
            { session },
          );
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_failed' }), outcome: 'fail', ...baseRedirect };
        }

        const match = verificationMatchesPayment(currentPayment, currentOrder, payload, validation);
        if (!match.ok) {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id },
            {
              $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult(['VERIFY_FAILED', match.reason, getSafeString(validation.status) ?? null]) } },
              $set: { updatedAt: now, gatewayPayloadReference: valId },
            },
            { session },
          );
          if (match.reason === 'AMOUNT_MISMATCH' || match.reason === 'CURRENCY_MISMATCH' || match.reason === 'TRAN_ID_MISMATCH') {
            await appendPaymentAudit(
              { actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_VERIFICATION_MISMATCH', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, reason: match.reason } },
              session,
            );
            return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_mismatch' }), outcome: 'fail', ...baseRedirect };
          }
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_failed' }), outcome: 'fail', ...baseRedirect };
        }

        const validationStatus = getSafeString(validation.status)?.toUpperCase();
        const validationRef = getSafeString(validation.val_id) ?? valId;
        const orderIsCancelled = currentOrder.status === 'CANCELLED' || currentOrder.status === 'REJECTED';
        if (orderIsCancelled || currentOrder.paymentStatus === 'CANCELLED' || currentOrder.paymentStatus === 'FAILED') {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id, status: { $in: ['INITIATED', 'PENDING'] } },
            {
              $set: { status: 'PAID', verifiedAt: now, gatewayPayloadReference: validationRef, updatedAt: now },
              $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult(['VERIFIED', validationStatus ?? 'VALID', 'LATE_SUCCESS_REFUND_REVIEW']) } },
            },
            { session },
          );
          await appendPaymentAudit(
            { actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_LATE_SUCCESS_REFUND_REVIEW', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), orderStatus: currentOrder.status, orderPaymentStatus: currentOrder.paymentStatus, transactionId: currentPayment.transactionId, amountMinor: currentPayment.amountMinor } },
            session,
          );
          return { redirectUrl: buildClientRedirectUrl('success', { ...baseRedirect, reason: 'late_success_refund_review' }), outcome: 'success', ...baseRedirect };
        }

        const paidPayment = await paymentsCollection.findOneAndUpdate(
          { _id: currentPayment._id, status: { $in: ['INITIATED', 'PENDING'] } },
          {
            $set: { status: 'PAID', verifiedAt: now, gatewayPayloadReference: validationRef, updatedAt: now },
            $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult(['VERIFIED', validationStatus ?? 'VALID']) } },
          },
          { session, returnDocument: 'after' },
        );
        if (paidPayment) {
          await ordersCollection.updateOne(
            { _id: currentOrder._id, paymentStatus: { $in: ['PENDING', 'UNPAID', 'FAILED'] } },
            { $set: { paymentStatus: 'PAID', updatedAt: now } },
            { session },
          );
          await appendPaymentAudit(
            { actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_VERIFIED_PAID', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, amountMinor: currentPayment.amountMinor, valIdPresent: true } },
            session,
          );
        }
        return { redirectUrl: buildClientRedirectUrl('success', baseRedirect), outcome: 'success', ...baseRedirect };
      }

      // FAIL / CANCEL outcomes.
      let verificationNote = `GATEWAY_${expectedOutcome.toUpperCase()}`;
      let validatedAsSuccess = false;
      let mismatch = false;
      let validationUnavailable = false;

      if (payload.val_id) {
        if (validation) {
          const match = verificationMatchesPayment(currentPayment, currentOrder, payload, validation);
          if (match.ok) {
            validatedAsSuccess = true;
            verificationNote = safeEventResult(['VERIFIED', getSafeString(validation.status) ?? 'VALID', 'LATE_OR_CONFLICTING_SUCCESS']);
          } else {
            verificationNote = safeEventResult(['VERIFY_FAILED', match.reason, getSafeString(validation.status) ?? null]);
            mismatch = match.reason === 'AMOUNT_MISMATCH' || match.reason === 'CURRENCY_MISMATCH' || match.reason === 'TRAN_ID_MISMATCH';
          }
        } else {
          validationUnavailable = true;
          verificationNote = safeEventResult([verificationNote, validationError instanceof ApiError ? validationError.code : 'VALIDATION_UNAVAILABLE']);
        }
      } else {
        verificationNote = safeEventResult([verificationNote, payload.status ?? null]);
      }

      if (validatedAsSuccess) {
        const orderIsCancelled = currentOrder.status === 'CANCELLED' || currentOrder.status === 'REJECTED';
        const validationRef = getSafeString(validation?.val_id) ?? payload.val_id ?? null;
        await paymentsCollection.updateOne(
          { _id: currentPayment._id, status: { $in: ['INITIATED', 'PENDING'] } },
          {
            $set: { status: 'PAID', verifiedAt: now, gatewayPayloadReference: validationRef, updatedAt: now },
            $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: verificationNote } },
          },
          { session },
        );
        if (orderIsCancelled || currentOrder.paymentStatus === 'CANCELLED' || currentOrder.paymentStatus === 'FAILED') {
          await appendPaymentAudit({ actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_LATE_SUCCESS_REFUND_REVIEW', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, amountMinor: currentPayment.amountMinor } }, session);
          return { redirectUrl: buildClientRedirectUrl('success', { ...baseRedirect, reason: 'late_success_refund_review' }), outcome: 'success', ...baseRedirect };
        }
        await ordersCollection.updateOne(
          { _id: currentOrder._id, paymentStatus: { $in: ['PENDING', 'UNPAID', 'FAILED'] } },
          { $set: { paymentStatus: 'PAID', updatedAt: now } },
          { session },
        );
        await appendPaymentAudit({ actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_VERIFIED_PAID', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, amountMinor: currentPayment.amountMinor } }, session);
        return { redirectUrl: buildClientRedirectUrl('success', baseRedirect), outcome: 'success', ...baseRedirect };
      }

      if (mismatch) {
        await paymentsCollection.updateOne(
          { _id: currentPayment._id },
          { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: verificationNote } }, $set: { updatedAt: now } },
          { session },
        );
        await appendPaymentAudit({ actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_VERIFICATION_MISMATCH', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId } }, session);
        return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_mismatch' }), outcome: 'fail', ...baseRedirect };
      }

      // If validation was attempted but unavailable, do not make a destructive state transition.
      // Record the event and let IPN/timeout/retry reconcile safely.
      if (validationUnavailable) {
        await paymentsCollection.updateOne(
          { _id: currentPayment._id },
          { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: verificationNote } }, $set: { updatedAt: now } },
          { session },
        );
        return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_unavailable' }), outcome: 'fail', ...baseRedirect };
      }

      // No-val_id fail/cancel callback: do a minimal payload-to-record sanity check before finalizing.
      // This is not proof of gateway authenticity, but prevents obvious tampering.
      if (!payload.val_id) {
        const payloadCurrency = getSafeString(payload.currency)?.toUpperCase();
        if (payloadCurrency && payloadCurrency !== currentPayment.currency) {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id },
            { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult([verificationNote, 'CURRENCY_MISMATCH']) } }, $set: { updatedAt: now } },
            { session },
          );
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_mismatch' }), outcome: 'fail', ...baseRedirect };
        }
        const payloadAmountMinor = payload.amount !== undefined ? parseAmountToMinor(payload.amount) : null;
        if (payload.amount !== undefined && payloadAmountMinor === null) {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id },
            { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult([verificationNote, 'AMOUNT_INVALID']) } }, $set: { updatedAt: now } },
            { session },
          );
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_failed' }), outcome: 'fail', ...baseRedirect };
        }
        if (payloadAmountMinor !== null && (payloadAmountMinor !== currentPayment.amountMinor || payloadAmountMinor !== currentOrder.totalMinor)) {
          await paymentsCollection.updateOne(
            { _id: currentPayment._id },
            { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult([verificationNote, 'AMOUNT_MISMATCH']) } }, $set: { updatedAt: now } },
            { session },
          );
          await appendPaymentAudit(
            { actorId: 'SYSTEM', actorRole: 'SYSTEM', action: 'PAYMENT_VERIFICATION_MISMATCH', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, reason: 'AMOUNT_MISMATCH' } },
            session,
          );
          return { redirectUrl: buildClientRedirectUrl('fail', { ...baseRedirect, reason: 'verification_mismatch' }), outcome: 'fail', ...baseRedirect };
        }
      }

      const nextPaymentStatus = expectedOutcome === 'fail' ? 'FAILED' : 'CANCELLED';
      const nextOrderPaymentStatus = expectedOutcome === 'fail' ? 'FAILED' : 'CANCELLED';

      const updatedPayment = await paymentsCollection.findOneAndUpdate(
        { _id: currentPayment._id, status: { $in: ['INITIATED', 'PENDING'] } },
        {
          $set: { status: nextPaymentStatus, updatedAt: now },
          $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: verificationNote } },
        },
        { session, returnDocument: 'after' },
      );

      if (updatedPayment) {
        if (currentOrder.paymentStatus !== 'PAID') {
          await cancelUnpaidOnlineOrder(
            currentOrder,
            nextOrderPaymentStatus,
            'SYSTEM',
            'SYSTEM',
            expectedOutcome === 'fail' ? 'Payment failed' : 'Payment cancelled',
            session,
          );
        }

        await appendPaymentAudit(
          { actorId: 'SYSTEM', actorRole: 'SYSTEM', action: expectedOutcome === 'fail' ? 'PAYMENT_FAILED' : 'PAYMENT_CANCELLED', targetId: currentPayment._id.toHexString(), safeMetadata: { orderId: currentOrder._id.toHexString(), transactionId: currentPayment.transactionId, status: nextPaymentStatus } },
          session,
        );
      } else {
        await paymentsCollection.updateOne(
          { _id: currentPayment._id },
          { $push: { callbackEvents: { eventType, receivedAt: now, verificationResult: safeEventResult([verificationNote, 'DUPLICATE_IGNORED']) } }, $set: { updatedAt: now } },
          { session },
        );
      }

      return { redirectUrl: buildClientRedirectUrl(expectedOutcome, baseRedirect), outcome: expectedOutcome, ...baseRedirect };
    });
  } finally {
    await session.endSession();
  }
};

const handleBrowserCallback = async (
  payload: SslcommerzCallbackPayload,
  expectedOutcome: CallbackOutcome,
): Promise<ProcessCallbackResult> => {
  const eventType: PaymentCallbackEventType =
    expectedOutcome === 'success' ? 'SUCCESS' : expectedOutcome === 'fail' ? 'FAIL' : 'CANCEL';
  try {
    return await processCallback(payload, expectedOutcome, eventType);
  } catch (error) {
    // Never leak internals to gateway/browser callback; redirect to failure/cancel page.
    const fallbackOutcome = expectedOutcome === 'cancel' ? 'cancel' : 'fail';
    const reason = error instanceof ApiError ? error.code.toLowerCase() : 'processing_error';
    return {
      redirectUrl: buildClientRedirectUrl(fallbackOutcome, {
        transactionId: payload.tran_id,
        reason,
      }),
      outcome: fallbackOutcome,
      ...(payload.tran_id ? { transactionId: payload.tran_id } : {}),
    };
  }
};

const handleIpn = async (payload: SslcommerzCallbackPayload): Promise<{ received: boolean }> => {
  const gatewayStatus = getSafeString(payload.status)?.toUpperCase();
  const outcome: CallbackOutcome =
    gatewayStatus === 'VALID' || gatewayStatus === 'VALIDATED'
      ? 'success'
      : gatewayStatus === 'FAILED'
        ? 'fail'
        : gatewayStatus === 'CANCELLED'
          ? 'cancel'
          : payload.val_id
            ? 'success'
            : 'fail';

  try {
    await processCallback(payload, outcome, 'IPN');
  } catch (error) {
    // IPN must be safely acknowledged/idempotent; log-worthy details stay server-side.
    if (!(error instanceof ApiError)) {
      // swallow unknown errors to avoid leaking internals; caller still gets {received:true}
    }
  }
  return { received: true };
};

export const paymentsService = {
  initiatePayment,
  getPaymentStatus,
  handleBrowserCallback,
  handleIpn,
  parseAmountToMinor,
  isRisky,
};

export default paymentsService;
