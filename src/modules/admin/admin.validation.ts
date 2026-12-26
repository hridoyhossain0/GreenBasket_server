import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import type { PaymentStatus } from '../payments/payments.model.ts';

type UnknownRecord = Record<string, unknown>;

const rejectUnknownFields = (payload: UnknownRecord, allowed: readonly string[]) => {
  const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
  if (unknownFields.length > 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', {
      fields: unknownFields,
    });
  }
};

const readQueryString = (payload: UnknownRecord, field: string, max: number): string | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a single string value.`, { field });
  }
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' ');
  if (trimmed.length > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters.`, { field });
  }
  return trimmed || undefined;
};

const readQueryInteger = (payload: UnknownRecord, field: string, min: number, max: number): number | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be an integer between ${min} and ${max}.`, {
      field,
    });
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be an integer between ${min} and ${max}.`, {
      field,
    });
  }
  return parsed;
};

export const parseAdminTransactionsQuery = (query: unknown): {
  status: PaymentStatus | undefined;
  from: Date | undefined;
  to: Date | undefined;
  page: number;
  limit: number;
} => {
  const payload = requireRecord(query, 'Query parameters') as UnknownRecord & { [k: string]: unknown };
  rejectUnknownFields(payload, ['status', 'from', 'to', 'page', 'limit']);

  const paymentStatuses = [
    'INITIATED',
    'PENDING',
    'PAID',
    'FAILED',
    'CANCELLED',
    'REFUNDED',
  ] as const;

  const status = (() => {
    const raw = payload.status;
    if (raw === undefined) return undefined;
    if (!paymentStatuses.includes(raw as PaymentStatus)) {
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        `status must be one of: ${paymentStatuses.join(', ')}.`,
        { field: 'status' },
      );
    }
    return raw as PaymentStatus;
  })();

  const from = (() => {
    const raw = payload.from;
    if (raw == null) return undefined; // null or undefined
    if (typeof raw !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'from must be a valid date-time string.', { field: 'from' });
    }
    const date = new Date(raw);
    if (isNaN(date.getTime())) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'from must be a valid date-time string.', { field: 'from' });
    }
    return date;
  })();

  const to = (() => {
    const raw = payload.to;
    if (raw == null) return undefined; // null or undefined
    if (typeof raw !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'to must be a valid date-time string.', { field: 'to' });
    }
    const date = new Date(raw);
    if (isNaN(date.getTime())) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'to must be a valid date-time string.', { field: 'to' });
    }
    return date;
  })();

  const page = readQueryInteger(payload, 'page', 1, 100000) ?? 1;
  const limit = Math.min(
    readQueryInteger(payload, 'limit', 1, 50) ?? 20,
    50,
  );

  // Date-range validation: from must not be after to
  if (from && to && from > to) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'from must be before or equal to to.', {
      field: 'date range',
    });
  }

  return { status, from, to, page, limit };
};

function requireRecord(value: unknown, label: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be a JSON object.`);
  }
  return value as UnknownRecord;
}