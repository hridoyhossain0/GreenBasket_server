import { createHash } from 'node:crypto';
import db from '../../config/db.js';
export const IDEMPOTENCY_SCOPES = ['CHECKOUT_ORDER', 'PAYMENT_INITIATE'];
export const IDEMPOTENCY_RETENTION_HOURS = 48;
export const checkoutIdempotencyKeysCollection = db.collection('checkoutIdempotencyKeys');
let checkoutIdempotencyIndexesEnsured = false;
export const ensureCheckoutIdempotencyIndexes = async () => {
    if (checkoutIdempotencyIndexesEnsured)
        return;
    await checkoutIdempotencyKeysCollection.createIndex({ customerId: 1, scope: 1, key: 1 }, { unique: true, name: 'uniq_checkout_idempotency_key' });
    await checkoutIdempotencyKeysCollection.createIndex({ expiresAt: 1 }, { name: 'checkout_idempotency_expires_ttl_idx', expireAfterSeconds: 0 });
    checkoutIdempotencyIndexesEnsured = true;
};
const toStableJson = (value) => {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => toStableJson(item)).join(',')}]`;
    }
    const record = value;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${toStableJson(record[key])}`).join(',')}}`;
};
export const hashIdempotencyPayload = (value) => createHash('sha256').update(toStableJson(value)).digest('hex');
