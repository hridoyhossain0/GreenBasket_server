import { ApiError } from '../../utils/apiError.js';
import { parseObjectId } from '../../utils/objectId.js';
const rejectUnknownFields = (payload, allowed) => {
    const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
    if (unknownFields.length > 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', {
            fields: unknownFields,
        });
    }
};
const readQueryString = (payload, field, max) => {
    const value = payload[field];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a single string value.`, { field });
    }
    const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' ');
    if (trimmed.length > max) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters.`, { field });
    }
    return trimmed || undefined;
};
const readQueryInteger = (payload, field, min, max) => {
    const value = payload[field];
    if (value === undefined)
        return undefined;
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
export const parseAdminTransactionsQuery = (query) => {
    const payload = requireRecord(query, 'Query parameters');
    rejectUnknownFields(payload, ['status', 'from', 'to', 'page', 'limit']);
    const paymentStatuses = [
        'INITIATED',
        'PENDING',
        'PAID',
        'FAILED',
        'CANCELLED',
        'REFUNDED',
    ];
    const status = (() => {
        const raw = payload.status;
        if (raw === undefined)
            return undefined;
        if (!paymentStatuses.includes(raw)) {
            throw new ApiError(400, 'VALIDATION_ERROR', `status must be one of: ${paymentStatuses.join(', ')}.`, { field: 'status' });
        }
        return raw;
    })();
    const from = (() => {
        const raw = payload.from;
        if (raw == null)
            return undefined; // null or undefined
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
        if (raw == null)
            return undefined; // null or undefined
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
    const limit = Math.min(readQueryInteger(payload, 'limit', 1, 50) ?? 20, 50);
    // Date-range validation: from must not be after to
    if (from && to && from > to) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'from must be before or equal to to.', {
            field: 'date range',
        });
    }
    return { status, from, to, page, limit };
};
function requireRecord(value, label) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be a JSON object.`);
    }
    return value;
}
