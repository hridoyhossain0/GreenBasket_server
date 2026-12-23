import { randomBytes } from 'node:crypto';
import type { Collection, ObjectId, WithId } from 'mongodb';
import db from '../../config/db.ts';

export const PAYMENT_GATEWAYS = ['SSLCOMMERZ'] as const;
export type PaymentGateway = (typeof PAYMENT_GATEWAYS)[number];

export const PAYMENT_STATUSES = [
  'INITIATED',
  'PENDING',
  'PAID',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_CALLBACK_EVENT_TYPES = ['SUCCESS', 'FAIL', 'CANCEL', 'IPN'] as const;
export type PaymentCallbackEventType = (typeof PAYMENT_CALLBACK_EVENT_TYPES)[number];

export const PAYMENT_CURRENCIES = ['BDT'] as const;
export type PaymentCurrency = (typeof PAYMENT_CURRENCIES)[number];

export interface PaymentCallbackEvent {
  eventType: PaymentCallbackEventType;
  receivedAt: Date;
  verificationResult: string;
}

export interface PaymentDocument {
  orderId: ObjectId;
  customerId: ObjectId;
  gateway: PaymentGateway;
  transactionId: string;
  gatewaySessionKey: string | null;
  amountMinor: number;
  currency: PaymentCurrency;
  status: PaymentStatus;
  verifiedAt: Date | null;
  gatewayPayloadReference: string | null;
  callbackEvents: PaymentCallbackEvent[];
  createdAt: Date;
  updatedAt: Date;
}

export type Payment = WithId<PaymentDocument>;

export interface PaymentSummary {
  id: string;
  orderId: string;
  customerId: string;
  gateway: PaymentGateway;
  transactionId: string;
  amountMinor: number;
  currency: PaymentCurrency;
  status: PaymentStatus;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentInitiation {
  paymentId: string;
  orderId: string;
  transactionId: string;
  gatewayPageUrl: string;
  amountMinor: number;
  currency: PaymentCurrency;
  status: PaymentStatus;
}

export interface PaymentInitiateInput {
  orderId: string;
}

export interface SslcommerzCallbackPayload {
  tran_id?: string;
  val_id?: string;
  status?: string;
  amount?: string;
  currency?: string;
  store_id?: string;
  risk_level?: string;
  [key: string]: string | undefined;
}

export interface SslcommerzValidationResult {
  status?: string;
  tran_id?: string;
  val_id?: string;
  amount?: string;
  currency?: string;
  currency_type?: string;
  currency_amount?: string;
  store_amount?: string;
  risk_level?: string;
  risk_title?: string;
  tran_date?: string;
  [key: string]: unknown;
}

export const paymentsCollection: Collection<PaymentDocument> =
  db.collection<PaymentDocument>('payments');

let paymentIndexesEnsured = false;

export const ensurePaymentIndexes = async (): Promise<void> => {
  if (paymentIndexesEnsured) return;

  await paymentsCollection.createIndex(
    { transactionId: 1 },
    {
      unique: true,
      name: 'uniq_payment_transaction_id',
      // transactionId is always set at initiation, but keep partial guard defensive.
      partialFilterExpression: { transactionId: { $type: 'string' } },
    },
  );
  await paymentsCollection.createIndex(
    { orderId: 1 },
    { unique: true, name: 'uniq_payment_order_id' },
  );
  await paymentsCollection.createIndex(
    { customerId: 1, createdAt: -1 },
    { name: 'payment_customer_created_idx' },
  );
  await paymentsCollection.createIndex(
    { status: 1, createdAt: 1 },
    { name: 'payment_status_created_idx' },
  );

  paymentIndexesEnsured = true;
};

/** Locked format: GBP-<24-char lowercase hex>, unique per payment attempt. */
export const generateTransactionId = (): string => `GBP-${randomBytes(12).toString('hex')}`;

export const isValidTransactionId = (value: string): boolean => /^GBP-[a-f0-9]{24}$/.test(value);

export const toPaymentSummary = (payment: Payment): PaymentSummary => ({
  id: payment._id.toHexString(),
  orderId: payment.orderId.toHexString(),
  customerId: payment.customerId.toHexString(),
  gateway: payment.gateway,
  transactionId: payment.transactionId,
  amountMinor: payment.amountMinor,
  currency: payment.currency,
  status: payment.status,
  verifiedAt: payment.verifiedAt ? payment.verifiedAt.toISOString() : null,
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
});

export const toPaymentInitiation = (payment: Payment, gatewayPageUrl: string): PaymentInitiation => ({
  paymentId: payment._id.toHexString(),
  orderId: payment.orderId.toHexString(),
  transactionId: payment.transactionId,
  gatewayPageUrl,
  amountMinor: payment.amountMinor,
  currency: payment.currency,
  status: payment.status,
});

export const getSslcommerzConfig = () => {
  const storeId = process.env.SSLCOMMERZ_STORE_ID?.trim() ?? '';
  const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD?.trim() ?? '';
  const isLive = (process.env.SSLCOMMERZ_IS_LIVE ?? 'false').trim().toLowerCase() === 'true';
  const apiBaseUrl = (isLive
    ? 'https://securepay.sslcommerz.com'
    : 'https://sandbox.sslcommerz.com'
  ).replace(/\/$/, '');

  return { storeId, storePassword, isLive, apiBaseUrl };
};

export const getPaymentCallbackBaseUrl = (): string => {
  const explicit = process.env.API_PUBLIC_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, '');

  const port = process.env.PORT?.trim() || '3000';
  return `http://localhost:${port}/api/v1`;
};

export const getClientPaymentResultBaseUrl = (): string => {
  const explicit = process.env.CLIENT_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, '');
  return 'http://localhost:3000';
};
