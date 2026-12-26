import { randomBytes } from 'node:crypto';
import db from '../../config/db.js';
export const PAYMENT_GATEWAYS = ['SSLCOMMERZ'];
export const PAYMENT_STATUSES = [
    'INITIATED',
    'PENDING',
    'PAID',
    'FAILED',
    'CANCELLED',
    'REFUNDED',
];
export const PAYMENT_CALLBACK_EVENT_TYPES = ['SUCCESS', 'FAIL', 'CANCEL', 'IPN'];
export const PAYMENT_CURRENCIES = ['BDT'];
export const paymentsCollection = db.collection('payments');
let paymentIndexesEnsured = false;
export const ensurePaymentIndexes = async () => {
    if (paymentIndexesEnsured)
        return;
    await paymentsCollection.createIndex({ transactionId: 1 }, {
        unique: true,
        name: 'uniq_payment_transaction_id',
        // transactionId is always set at initiation, but keep partial guard defensive.
        partialFilterExpression: { transactionId: { $type: 'string' } },
    });
    await paymentsCollection.createIndex({ orderId: 1 }, { unique: true, name: 'uniq_payment_order_id' });
    await paymentsCollection.createIndex({ customerId: 1, createdAt: -1 }, { name: 'payment_customer_created_idx' });
    await paymentsCollection.createIndex({ status: 1, createdAt: 1 }, { name: 'payment_status_created_idx' });
    paymentIndexesEnsured = true;
};
/** Locked format: GBP-<24-char lowercase hex>, unique per payment attempt. */
export const generateTransactionId = () => `GBP-${randomBytes(12).toString('hex')}`;
export const isValidTransactionId = (value) => /^GBP-[a-f0-9]{24}$/.test(value);
export const toPaymentSummary = (payment) => ({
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
export const toPaymentInitiation = (payment, gatewayPageUrl) => ({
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
        : 'https://sandbox.sslcommerz.com').replace(/\/$/, '');
    return { storeId, storePassword, isLive, apiBaseUrl };
};
export const getPaymentCallbackBaseUrl = () => {
    const explicit = process.env.API_PUBLIC_BASE_URL?.trim();
    if (explicit)
        return explicit.replace(/\/$/, '');
    const port = process.env.PORT?.trim() || '3000';
    return `http://localhost:${port}/api/v1`;
};
export const getClientPaymentResultBaseUrl = () => {
    const explicit = process.env.CLIENT_BASE_URL?.trim();
    if (explicit)
        return explicit.replace(/\/$/, '');
    return 'http://localhost:3000';
};
