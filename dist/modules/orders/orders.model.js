import { randomBytes } from 'node:crypto';
import db from '../../config/db.js';
import { ensureCheckoutIdempotencyIndexes } from '../checkoutIdempotencyKeys/checkoutIdempotencyKeys.model.js';
export const ORDER_STATUSES = [
    'PENDING',
    'CONFIRMED',
    'PROCESSING',
    'READY_FOR_DELIVERY',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
    'REJECTED',
];
export const ORDER_PAYMENT_STATUSES = [
    'UNPAID',
    'PENDING',
    'PAID',
    'FAILED',
    'CANCELLED',
    'REFUNDED',
];
export const PAYMENT_METHODS = ['COD', 'SSLCOMMERZ'];
export const DEFAULT_DELIVERY_FEE_MINOR = 6000;
export const DEFAULT_FREE_DELIVERY_THRESHOLD_MINOR = 100000;
export const DEFAULT_PAYMENT_PENDING_TIMEOUT_MINUTES = 30;
export const MAX_ORDER_NUMBER_RETRIES = 5;
export const TERMINAL_ORDER_STATUSES = ['DELIVERED', 'CANCELLED', 'REJECTED'];
export const NON_FULFILLED_TERMINAL_STATUSES = ['CANCELLED', 'REJECTED'];
/** Locked lifecycle in docs/decisions.md §6. */
export const ALLOWED_ORDER_TRANSITIONS = {
    PENDING: ['CONFIRMED', 'CANCELLED', 'REJECTED'],
    CONFIRMED: ['PROCESSING', 'CANCELLED', 'REJECTED'],
    PROCESSING: ['READY_FOR_DELIVERY', 'CANCELLED'],
    READY_FOR_DELIVERY: ['OUT_FOR_DELIVERY', 'CANCELLED'],
    OUT_FOR_DELIVERY: ['DELIVERED'],
    DELIVERED: [],
    CANCELLED: [],
    REJECTED: [],
};
export const ADMIN_ONLY_TRANSITIONS = new Set([
    'READY_FOR_DELIVERY>CANCELLED',
]);
export const ordersCollection = db.collection('orders');
export const auditLogsCollection = db.collection('auditLogs');
let orderIndexesEnsured = false;
export const ensureOrderIndexes = async () => {
    if (orderIndexesEnsured)
        return;
    await ordersCollection.createIndex({ orderNumber: 1 }, { unique: true, name: 'uniq_order_number' });
    await ordersCollection.createIndex({ customerId: 1, createdAt: -1 }, { name: 'order_customer_created_idx' });
    await ordersCollection.createIndex({ storeId: 1, status: 1, createdAt: -1 }, { name: 'order_store_status_created_idx' });
    await ordersCollection.createIndex({ paymentStatus: 1, createdAt: 1 }, { name: 'order_payment_created_idx' });
    await ordersCollection.createIndex({ checkoutGroupId: 1 }, { name: 'order_checkout_group_idx' });
    await ensureCheckoutIdempotencyIndexes();
    await auditLogsCollection.createIndex({ targetType: 1, targetId: 1, createdAt: -1 }, { name: 'audit_target_created_idx' });
    await auditLogsCollection.createIndex({ actorId: 1, createdAt: -1 }, { name: 'audit_actor_created_idx' });
    await auditLogsCollection.createIndex({ createdAt: -1 }, { name: 'audit_created_idx' });
    orderIndexesEnsured = true;
};
const ORDER_NUMBER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ORDER_NUMBER_RANDOM_BYTES_LIMIT = 256 - (256 % ORDER_NUMBER_ALPHABET.length);
export const generateOrderNumber = (now = new Date()) => {
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    let suffix = '';
    while (suffix.length < 8) {
        for (const byte of randomBytes(16)) {
            if (byte >= ORDER_NUMBER_RANDOM_BYTES_LIMIT)
                continue;
            suffix += ORDER_NUMBER_ALPHABET[byte % ORDER_NUMBER_ALPHABET.length];
            if (suffix.length === 8)
                break;
        }
    }
    return `GB-${year}${month}${day}-${suffix}`;
};
const readPositiveIntegerEnv = (name, fallback) => {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '')
        return fallback;
    const parsed = Number(raw.trim());
    if (!Number.isSafeInteger(parsed) || parsed < 0)
        return fallback;
    return parsed;
};
export const getDeliveryFeeSettings = () => ({
    feeMinor: readPositiveIntegerEnv('DELIVERY_FEE_MINOR', DEFAULT_DELIVERY_FEE_MINOR),
    freeThresholdMinor: readPositiveIntegerEnv('FREE_DELIVERY_THRESHOLD_MINOR', DEFAULT_FREE_DELIVERY_THRESHOLD_MINOR),
});
export const calculateDeliveryFeeMinor = (subtotalMinor, discountMinor) => {
    const { feeMinor, freeThresholdMinor } = getDeliveryFeeSettings();
    return subtotalMinor - discountMinor >= freeThresholdMinor ? 0 : feeMinor;
};
export const getPaymentPendingTimeoutMinutes = () => {
    const parsed = Number(process.env.PAYMENT_PENDING_TIMEOUT_MINUTES);
    if (!Number.isSafeInteger(parsed) || parsed <= 0)
        return DEFAULT_PAYMENT_PENDING_TIMEOUT_MINUTES;
    return parsed;
};
export const toOrderItemResponse = (item) => ({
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
export const toOrderResponse = (order, enrichment = {}) => ({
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
