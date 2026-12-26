import { ApiError } from '../../utils/apiError.js';
import { parseObjectId } from '../../utils/objectId.js';
import { parsePageAndLimit } from '../products/products.validation.js';
import { ORDER_STATUSES, PAYMENT_METHODS, } from './orders.model.js';
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const requireRecord = (value, label) => {
    if (!isRecord(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be a JSON object.`);
    }
    return value;
};
const rejectUnknownFields = (payload, allowed) => {
    const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
    if (unknownFields.length > 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', {
            fields: unknownFields,
        });
    }
};
const readTrimmedString = (payload, field, min, max, errorCode = 'VALIDATION_ERROR') => {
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
export const parseOrderIdParam = (value) => {
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'orderId is required.', { field: 'orderId' });
    }
    return parseObjectId(value, 'orderId').toHexString();
};
export const parsePaymentMethod = (value) => {
    if (typeof value !== 'string' || !PAYMENT_METHODS.includes(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `paymentMethod must be one of: ${PAYMENT_METHODS.join(', ')}.`, {
            field: 'paymentMethod',
            allowed: PAYMENT_METHODS,
        });
    }
    return value;
};
export const parseDeliveryInput = (value) => {
    const payload = requireRecord(value, 'delivery');
    rejectUnknownFields(payload, ['customerName', 'contactNumber', 'address']);
    return {
        customerName: readTrimmedString(payload, 'customerName', 1, 120, 'DELIVERY_DETAILS_INVALID'),
        contactNumber: readTrimmedString(payload, 'contactNumber', 6, 30, 'DELIVERY_DETAILS_INVALID'),
        address: readTrimmedString(payload, 'address', 10, 500, 'DELIVERY_DETAILS_INVALID'),
    };
};
export const parseCheckoutQuoteRequest = (body) => {
    if (body === undefined || body === null)
        return {};
    const payload = requireRecord(body, 'Request body');
    rejectUnknownFields(payload, ['paymentMethod']);
    if (payload.paymentMethod === undefined)
        return {};
    return { paymentMethod: parsePaymentMethod(payload.paymentMethod) };
};
export const parseCheckoutOrderRequest = (body) => {
    const payload = requireRecord(body, 'Request body');
    rejectUnknownFields(payload, ['delivery', 'paymentMethod']);
    return {
        delivery: parseDeliveryInput(payload.delivery),
        paymentMethod: parsePaymentMethod(payload.paymentMethod),
    };
};
export const parseOrderStatus = (value) => {
    if (typeof value !== 'string' || !ORDER_STATUSES.includes(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `status must be one of: ${ORDER_STATUSES.join(', ')}.`, {
            field: 'status',
            allowed: ORDER_STATUSES,
        });
    }
    return value;
};
export const parseOrderStatusUpdateRequest = (body) => {
    const payload = requireRecord(body, 'Request body');
    rejectUnknownFields(payload, ['status', 'note']);
    const status = parseOrderStatus(payload.status);
    let note;
    if (payload.note !== undefined) {
        note = readTrimmedString(payload, 'note', 0, 500);
    }
    return {
        status,
        ...(note !== undefined && note.length > 0 ? { note } : {}),
    };
};
const parseListOrdersQuery = (query) => {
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
export const parseListManagerOrdersQuery = parseListOrdersQuery;
export const parseListCustomerOrdersQuery = parseListOrdersQuery;
