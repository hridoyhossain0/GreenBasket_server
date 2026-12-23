import { createHash, randomBytes } from 'node:crypto';
import type { Collection, ObjectId, WithId } from 'mongodb';
import db from '../../config/db.ts';
import type { UserRole } from '../../middlewares/auth.ts';
import type { CartItemResponse } from '../carts/carts.model.ts';
import type { ProductUnit } from '../products/products.model.ts';

export const ORDER_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'READY_FOR_DELIVERY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'REJECTED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_PAYMENT_STATUSES = [
  'UNPAID',
  'PENDING',
  'PAID',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ['COD', 'SSLCOMMERZ'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const IDEMPOTENCY_SCOPES = ['CHECKOUT_ORDER', 'PAYMENT_INITIATE'] as const;
export type IdempotencyScope = (typeof IDEMPOTENCY_SCOPES)[number];

export const DEFAULT_DELIVERY_FEE_MINOR = 6000;
export const DEFAULT_FREE_DELIVERY_THRESHOLD_MINOR = 100000;
export const IDEMPOTENCY_RETENTION_HOURS = 48;
export const DEFAULT_PAYMENT_PENDING_TIMEOUT_MINUTES = 30;
export const MAX_ORDER_NUMBER_RETRIES = 5;

export const TERMINAL_ORDER_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED', 'REJECTED'];
export const NON_FULFILLED_TERMINAL_STATUSES: readonly OrderStatus[] = ['CANCELLED', 'REJECTED'];

/** Locked lifecycle in docs/decisions.md §6. */
export const ALLOWED_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING: ['CONFIRMED', 'CANCELLED', 'REJECTED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED', 'REJECTED'],
  PROCESSING: ['READY_FOR_DELIVERY', 'CANCELLED'],
  READY_FOR_DELIVERY: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  REJECTED: [],
};

export const ADMIN_ONLY_TRANSITIONS: ReadonlySet<string> = new Set([
  'READY_FOR_DELIVERY>CANCELLED',
]);

export interface DeliveryDetails {
  customerName: string;
  contactNumber: string;
  address: string;
}

export interface OrderItemSnapshot {
  productId: ObjectId;
  productName: string;
  imageUrl: string;
  unit: ProductUnit;
  quantity: number;
  unitPriceMinor: number;
  lineSubtotalMinor: number;
  discountMinor: number;
  lineTotalMinor: number;
}

export interface OrderStatusHistoryEntry {
  status: OrderStatus;
  changedBy: string;
  changedAt: Date;
  note?: string | null;
}

export interface OrderDocument {
  orderNumber: string;
  checkoutGroupId: string | null;
  customerId: ObjectId;
  storeId: ObjectId;
  items: OrderItemSnapshot[];
  delivery: DeliveryDetails;
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number;
  totalMinor: number;
  paymentMethod: PaymentMethod;
  paymentStatus: OrderPaymentStatus;
  status: OrderStatus;
  statusHistory: OrderStatusHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
  /** Internal idempotent stock-release marker; never returned in API responses. */
  stockReleasedAt?: Date | null;
}

export type Order = WithId<OrderDocument>;

export interface OrderItemResponse {
  productId: string;
  productName: string;
  imageUrl: string;
  unit: ProductUnit;
  quantity: number;
  unitPriceMinor: number;
  lineSubtotalMinor: number;
  discountMinor: number;
  lineTotalMinor: number;
}

export interface OrderStatusHistoryResponse {
  status: OrderStatus;
  changedBy: string;
  changedAt: string;
  note?: string | null;
}

export interface OrderResponse {
  id: string;
  orderNumber: string;
  checkoutGroupId: string | null;
  customerId: string;
  customerName?: string;
  storeId: string;
  storeName?: string;
  items: OrderItemResponse[];
  delivery: DeliveryDetails;
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number;
  totalMinor: number;
  paymentMethod: PaymentMethod;
  paymentStatus: OrderPaymentStatus;
  status: OrderStatus;
  statusHistory: OrderStatusHistoryResponse[];
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
}

export interface OrderEnrichment {
  customerName?: string;
  storeName?: string;
}

export interface CheckoutQuoteInput {
  paymentMethod?: PaymentMethod;
}

export interface CheckoutQuoteResponse {
  currency: 'BDT';
  storeId: string | null;
  items: CartItemResponse[];
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number;
  totalMinor: number;
}

export interface CheckoutOrderInput {
  delivery: DeliveryDetails;
  paymentMethod: PaymentMethod;
}

export interface CheckoutOrderResult {
  order: OrderResponse;
  payment: null;
}

export interface OrderStatusUpdateInput {
  status: OrderStatus;
  note?: string;
}

export interface CheckoutIdempotencyDocument {
  customerId: ObjectId;
  key: string;
  scope: IdempotencyScope;
  payloadHash: string;
  result: CheckoutOrderResult;
  createdAt: Date;
  expiresAt: Date;
}

export type AuditActorRole = UserRole | 'SYSTEM';

export interface AuditLogDocument {
  actorId: string;
  actorRole: AuditActorRole;
  action: string;
  targetType: string;
  targetId: string;
  safeMetadata?: Record<string, unknown>;
  createdAt: Date;
}

export const ordersCollection: Collection<OrderDocument> = db.collection<OrderDocument>('orders');
export const checkoutIdempotencyKeysCollection: Collection<CheckoutIdempotencyDocument> =
  db.collection<CheckoutIdempotencyDocument>('checkoutIdempotencyKeys');
export const auditLogsCollection: Collection<AuditLogDocument> =
  db.collection<AuditLogDocument>('auditLogs');

let orderIndexesEnsured = false;

export const ensureOrderIndexes = async (): Promise<void> => {
  if (orderIndexesEnsured) return;

  await ordersCollection.createIndex({ orderNumber: 1 }, { unique: true, name: 'uniq_order_number' });
  await ordersCollection.createIndex(
    { customerId: 1, createdAt: -1 },
    { name: 'order_customer_created_idx' },
  );
  await ordersCollection.createIndex(
    { storeId: 1, status: 1, createdAt: -1 },
    { name: 'order_store_status_created_idx' },
  );
  await ordersCollection.createIndex(
    { paymentStatus: 1, createdAt: 1 },
    { name: 'order_payment_created_idx' },
  );
  await ordersCollection.createIndex({ checkoutGroupId: 1 }, { name: 'order_checkout_group_idx' });

  await checkoutIdempotencyKeysCollection.createIndex(
    { customerId: 1, scope: 1, key: 1 },
    { unique: true, name: 'uniq_checkout_idempotency_key' },
  );
  await checkoutIdempotencyKeysCollection.createIndex(
    { expiresAt: 1 },
    { name: 'checkout_idempotency_expires_ttl_idx', expireAfterSeconds: 0 },
  );

  await auditLogsCollection.createIndex(
    { targetType: 1, targetId: 1, createdAt: -1 },
    { name: 'audit_target_created_idx' },
  );
  await auditLogsCollection.createIndex(
    { actorId: 1, createdAt: -1 },
    { name: 'audit_actor_created_idx' },
  );
  await auditLogsCollection.createIndex({ createdAt: -1 }, { name: 'audit_created_idx' });

  orderIndexesEnsured = true;
};

const ORDER_NUMBER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ORDER_NUMBER_RANDOM_BYTES_LIMIT = 256 - (256 % ORDER_NUMBER_ALPHABET.length);

export const generateOrderNumber = (now = new Date()): string => {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  let suffix = '';
  while (suffix.length < 8) {
    for (const byte of randomBytes(16)) {
      if (byte >= ORDER_NUMBER_RANDOM_BYTES_LIMIT) continue;
      suffix += ORDER_NUMBER_ALPHABET[byte % ORDER_NUMBER_ALPHABET.length];
      if (suffix.length === 8) break;
    }
  }
  return `GB-${year}${month}${day}-${suffix}`;
};

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonicalize((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

/** Stable SHA-256 digest of the business payload for idempotency comparison. */
export const hashIdempotencyPayload = (payload: unknown): string =>
  createHash('sha256').update(JSON.stringify(canonicalize(payload))).digest('hex');

const readPositiveIntegerEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) return fallback;
  return parsed;
};

export const getDeliveryFeeSettings = (): { feeMinor: number; freeThresholdMinor: number } => ({
  feeMinor: readPositiveIntegerEnv('DELIVERY_FEE_MINOR', DEFAULT_DELIVERY_FEE_MINOR),
  freeThresholdMinor: readPositiveIntegerEnv(
    'FREE_DELIVERY_THRESHOLD_MINOR',
    DEFAULT_FREE_DELIVERY_THRESHOLD_MINOR,
  ),
});

export const calculateDeliveryFeeMinor = (subtotalMinor: number, discountMinor: number): number => {
  const { feeMinor, freeThresholdMinor } = getDeliveryFeeSettings();
  return subtotalMinor - discountMinor >= freeThresholdMinor ? 0 : feeMinor;
};

export const getPaymentPendingTimeoutMinutes = (): number => {
  const parsed = Number(process.env.PAYMENT_PENDING_TIMEOUT_MINUTES);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return DEFAULT_PAYMENT_PENDING_TIMEOUT_MINUTES;
  return parsed;
};

export const toOrderItemResponse = (item: OrderItemSnapshot): OrderItemResponse => ({
  productId: item.productId.toHexString(),
  productName: item.productName,
  imageUrl: item.imageUrl,
  unit: item.unit,
  quantity: item.quantity,
  unitPriceMinor: item.unitPriceMinor,
  lineSubtotalMinor: item.lineSubtotalMinor,
  discountMinor: item.discountMinor,
  lineTotalMinor: item.lineTotalMinor,
});

export const toOrderResponse = (
  order: Order,
  enrichment: OrderEnrichment = {},
): OrderResponse => ({
  id: order._id.toHexString(),
  orderNumber: order.orderNumber,
  checkoutGroupId: order.checkoutGroupId,
  customerId: order.customerId.toHexString(),
  ...(enrichment.customerName ? { customerName: enrichment.customerName } : {}),
  storeId: order.storeId.toHexString(),
  ...(enrichment.storeName ? { storeName: enrichment.storeName } : {}),
  items: order.items.map(toOrderItemResponse),
  delivery: order.delivery,
  subtotalMinor: order.subtotalMinor,
  discountMinor: order.discountMinor,
  deliveryFeeMinor: order.deliveryFeeMinor,
  totalMinor: order.totalMinor,
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentStatus,
  status: order.status,
  statusHistory: order.statusHistory.map((entry) => ({
    status: entry.status,
    changedBy: entry.changedBy,
    changedAt: entry.changedAt.toISOString(),
    ...(entry.note !== undefined && entry.note !== null ? { note: entry.note } : {}),
  })),
  createdAt: order.createdAt.toISOString(),
  updatedAt: order.updatedAt.toISOString(),
  cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
});
