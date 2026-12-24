import { createHash } from 'node:crypto';
import type { Collection, ObjectId } from 'mongodb';
import db from '../../config/db.ts';

export const IDEMPOTENCY_SCOPES = ['CHECKOUT_ORDER', 'PAYMENT_INITIATE'] as const;
export type IdempotencyScope = (typeof IDEMPOTENCY_SCOPES)[number];

export const IDEMPOTENCY_RETENTION_HOURS = 48;

export interface CheckoutIdempotencyDocument<T = unknown> {
  customerId: ObjectId;
  key: string;
  scope: IdempotencyScope;
  payloadHash: string;
  result: T;
  createdAt: Date;
  expiresAt: Date;
}

export const checkoutIdempotencyKeysCollection: Collection<CheckoutIdempotencyDocument> =
  db.collection<CheckoutIdempotencyDocument>('checkoutIdempotencyKeys');

let checkoutIdempotencyIndexesEnsured = false;

export const ensureCheckoutIdempotencyIndexes = async (): Promise<void> => {
  if (checkoutIdempotencyIndexesEnsured) return;

  await checkoutIdempotencyKeysCollection.createIndex(
    { customerId: 1, scope: 1, key: 1 },
    { unique: true, name: 'uniq_checkout_idempotency_key' },
  );
  await checkoutIdempotencyKeysCollection.createIndex(
    { expiresAt: 1 },
    { name: 'checkout_idempotency_expires_ttl_idx', expireAfterSeconds: 0 },
  );

  checkoutIdempotencyIndexesEnsured = true;
};

const toStableJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => toStableJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${toStableJson(record[key])}`).join(',')}}`;
};

export const hashIdempotencyPayload = (value: unknown): string =>
  createHash('sha256').update(toStableJson(value)).digest('hex');
