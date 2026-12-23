import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';
import { parsePageAndLimit } from '../products/products.validation.ts';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  type CheckoutOrderInput,
  type CheckoutQuoteInput,
  type DeliveryDetails,
  type OrderStatus,
  type OrderStatusUpdateInput,
  type PaymentMethod,
} from './orders.model.ts';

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

const readTrimmedString = (
  payload: UnknownRecord,
  field: string,
  min: number,
  max: number,
  errorCode = 'VALIDATION_ERROR',
): string => {
  const value = payload[field];
  if (typeof value !== 'string') {
    throw new ApiError(400, errorCode, `${field} is required.`, { field });
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(400, errorCode, `${field} must be between ${min} and ${max} characters.`, {
      field,
    });
  }
  return trimmed;
};

export const parseOrderIdParam = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'orderId is required.', { field: 'orderId' });
  }
  return parseObjectId(value, 'orderId').toHexString();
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

export const parsePaymentMethod = (value: unknown): PaymentMethod => {
  if (typeof value !== 'string' || !PAYMENT_METHODS.includes(value as PaymentMethod)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `paymentMethod must be one of: ${PAYMENT_METHODS.join(', ')}.`, {
      field: 'paymentMethod',
      allowed: PAYMENT_METHODS,
    });
  }
  return value as PaymentMethod;
};

export const parseDeliveryInput = (value: unknown): DeliveryDetails => {
  const payload = requireRecord(value, 'delivery');
  rejectUnknownFields(payload, ['customerName', 'contactNumber', 'address']);

  return {
    customerName: readTrimmedString(payload, 'customerName', 1, 120, 'DELIVERY_DETAILS_INVALID'),
    contactNumber: readTrimmedString(payload, 'contactNumber', 6, 30, 'DELIVERY_DETAILS_INVALID'),
    address: readTrimmedString(payload, 'address', 10, 500, 'DELIVERY_DETAILS_INVALID'),
  };
};

export const parseCheckoutQuoteRequest = (body: unknown): CheckoutQuoteInput => {
  if (body === undefined || body === null) return {};
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, ['paymentMethod']);
  if (payload.paymentMethod === undefined) return {};
  return { paymentMethod: parsePaymentMethod(payload.paymentMethod) };
};

export const parseCheckoutOrderRequest = (body: unknown): CheckoutOrderInput => {
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, ['delivery', 'paymentMethod']);
  return {
    delivery: parseDeliveryInput(payload.delivery),
    paymentMethod: parsePaymentMethod(payload.paymentMethod),
  };
};

export const parseOrderStatus = (value: unknown): OrderStatus => {
  if (typeof value !== 'string' || !ORDER_STATUSES.includes(value as OrderStatus)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `status must be one of: ${ORDER_STATUSES.join(', ')}.`, {
      field: 'status',
      allowed: ORDER_STATUSES,
    });
  }
  return value as OrderStatus;
};

export const parseOrderStatusUpdateRequest = (body: unknown): OrderStatusUpdateInput => {
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, ['status', 'note']);

  const status = parseOrderStatus(payload.status);
  let note: string | undefined;
  if (payload.note !== undefined) {
    note = readTrimmedString(payload, 'note', 0, 500);
  }

  return {
    status,
    ...(note !== undefined && note.length > 0 ? { note } : {}),
  };
};

export const parseListManagerOrdersQuery = (query: unknown): {
  status?: OrderStatus;
  page: number;
  limit: number;
} => {
  const payload = requireRecord(query, 'Query parameters');
  const { page, limit } = parsePageAndLimit(payload);
  const rawStatus = payload.status;
  const status = rawStatus === undefined ? undefined : parseOrderStatus(rawStatus);
  return {
    ...(status ? { status } : {}),
    page,
    limit,
  };
};
