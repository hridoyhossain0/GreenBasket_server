import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import type { PaymentInitiateInput, SslcommerzCallbackPayload } from './payments.model.ts';

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireRecord = (value: unknown, label: string): UnknownRecord => {
  if (!isRecord(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be a JSON object.`);
  }
  return value;
};

const rejectUnknownFields = (payload: UnknownRecord, allowed: readonly string[]) => {
  const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
  if (unknownFields.length > 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', {
      fields: unknownFields,
    });
  }
};

/**
 * Safely extract a single string from query/body values.
 * Handles urlencoded/query shapes: string, string[] (takes first), or missing.
 */
const pickString = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed.length > 0) return trimmed;
      }
    }
  }
  return undefined;
};

export const parsePaymentIdParam = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'paymentId is required.', { field: 'paymentId' });
  }
  return parseObjectId(value, 'paymentId').toHexString();
};

export const parseInitiatePaymentRequest = (body: unknown): PaymentInitiateInput => {
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, ['orderId']);

  const orderId = payload.orderId;
  if (typeof orderId !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'orderId is required.', { field: 'orderId' });
  }

  return {
    orderId: parseObjectId(orderId, 'orderId').toHexString(),
  };
};

export const parseIdempotencyKey = (value: string | undefined): string => {
  if (value === undefined || value.trim() === '') {
    throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required.', {
      field: 'Idempotency-Key',
    });
  }
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiError(400, 'IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 8-128 printable characters.', {
      field: 'Idempotency-Key',
    });
  }
  return trimmed;
};

/**
 * Parse SSLCommerz callback/IPN payload from either:
 * - GET query object (req.query)
 * - POST urlencoded body (req.body)
 *
 * Only extracts expected string fields; unknown/unsafe values are ignored.
 * This does NOT trust the payload as proof of payment.
 */
export const parseSslcommerzCallbackPayload = (source: unknown): SslcommerzCallbackPayload => {
  const record = isRecord(source) ? source : {};

  const tran_id = pickString(record.tran_id);
  const val_id = pickString(record.val_id);
  const status = pickString(record.status);
  const amount = pickString(record.amount);
  const currency = pickString(record.currency);
  const store_id = pickString(record.store_id);
  const risk_level = pickString(record.risk_level);

  return {
    ...(tran_id !== undefined ? { tran_id } : {}),
    ...(val_id !== undefined ? { val_id } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(amount !== undefined ? { amount } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(store_id !== undefined ? { store_id } : {}),
    ...(risk_level !== undefined ? { risk_level } : {}),
  };
};
