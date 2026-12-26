import { ApiError } from '../../utils/apiError.js';
import { parseObjectId } from '../../utils/objectId.js';
import { MAX_CART_LINE_QUANTITY, } from './carts.model.js';
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const requireRecord = (value) => {
    if (!isRecord(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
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
const parseQuantity = (value) => {
    if (typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > MAX_CART_LINE_QUANTITY) {
        throw new ApiError(400, 'INVALID_QUANTITY', `quantity must be an integer between 1 and ${MAX_CART_LINE_QUANTITY}.`, { field: 'quantity' });
    }
    return value;
};
export const parseAddCartItemInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, ['productId', 'quantity']);
    const productId = payload.productId;
    if (typeof productId !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'productId is required.', { field: 'productId' });
    }
    parseObjectId(productId, 'productId');
    return {
        productId: productId.trim(),
        quantity: parseQuantity(payload.quantity),
    };
};
export const parseUpdateCartItemInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, ['quantity']);
    if (!Object.prototype.hasOwnProperty.call(payload, 'quantity')) {
        throw new ApiError(400, 'INVALID_QUANTITY', 'quantity is required.', { field: 'quantity' });
    }
    return { quantity: parseQuantity(payload.quantity) };
};
export const parseCartItemIdParam = (value) => {
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'itemId is required.', { field: 'itemId' });
    }
    const trimmed = value.trim();
    if (trimmed.length < 1 || trimmed.length > 100) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'itemId must be between 1 and 100 characters.', {
            field: 'itemId',
        });
    }
    return trimmed;
};
