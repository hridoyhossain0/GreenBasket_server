import { ApiError } from '../../utils/apiError.js';
import { isValidSlug, slugify } from '../../utils/slug.js';
import { STORE_STATUSES, } from './stores.model.js';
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
const readRequiredString = (payload, field, min, max) => {
    const value = payload[field];
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} is required.`, { field });
    }
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, { field });
    }
    return trimmed;
};
const readOptionalString = (payload, field, min, max) => {
    const value = payload[field];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a string.`, { field });
    }
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, { field });
    }
    return trimmed;
};
const readNullableOptionalString = (payload, field, min, max) => {
    const value = payload[field];
    if (value === undefined)
        return undefined;
    if (value === null)
        return null;
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a string or null.`, { field });
    }
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, { field });
    }
    return trimmed;
};
const parseStatus = (value, field = 'status') => {
    if (typeof value !== 'string' || !STORE_STATUSES.includes(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be one of: ${STORE_STATUSES.join(', ')}.`, {
            field,
            allowed: STORE_STATUSES,
        });
    }
    return value;
};
const normalizeSlug = (name, rawSlug) => {
    const source = rawSlug?.trim() ? rawSlug : name;
    const normalized = slugify(source);
    if (!normalized || !isValidSlug(normalized)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'slug must be a URL-safe lowercase kebab-case value.', { field: 'slug' });
    }
    if (normalized.length < 2 || normalized.length > 80) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'slug must be between 2 and 80 characters.', {
            field: 'slug',
        });
    }
    return normalized;
};
function parseContactNumber(payload, required) {
    const value = required
        ? readRequiredString(payload, 'contactNumber', 7, 30)
        : readOptionalString(payload, 'contactNumber', 7, 30);
    if (value === undefined)
        return undefined;
    // Basic Bangladesh-friendly phone format; keeps validation intentionally pragmatic.
    const phonePattern = /^[0-9+()\-\s]+$/;
    if (!phonePattern.test(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'contactNumber contains invalid characters.', {
            field: 'contactNumber',
        });
    }
    return value;
}
;
export const parseCreateStoreInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, [
        'name',
        'slug',
        'description',
        'address',
        'contactNumber',
        'managerId',
        'status',
    ]);
    const name = readRequiredString(payload, 'name', 2, 120);
    const slugInput = readOptionalString(payload, 'slug', 2, 80);
    const description = readOptionalString(payload, 'description', 1, 1000);
    const address = readRequiredString(payload, 'address', 5, 300);
    const contactNumber = parseContactNumber(payload, true);
    const status = payload.status === undefined ? undefined : parseStatus(payload.status);
    const managerIdValue = payload.managerId;
    let managerId;
    if (managerIdValue === undefined) {
        managerId = undefined;
    }
    else if (managerIdValue === null || managerIdValue === '') {
        managerId = null;
    }
    else if (typeof managerIdValue === 'string') {
        managerId = managerIdValue.trim();
    }
    else {
        throw new ApiError(400, 'VALIDATION_ERROR', 'managerId must be a string ObjectId or null.', {
            field: 'managerId',
        });
    }
    return {
        name,
        slug: normalizeSlug(name, slugInput),
        ...(description ? { description } : {}),
        address,
        contactNumber,
        ...(managerId !== undefined ? { managerId } : {}),
        ...(status ? { status } : {}),
    };
};
export const parseUpdateStoreInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, ['name', 'slug', 'description', 'address', 'contactNumber', 'status']);
    const name = readOptionalString(payload, 'name', 2, 120);
    const slugInput = readOptionalString(payload, 'slug', 2, 80);
    const description = readNullableOptionalString(payload, 'description', 1, 1000);
    const address = readOptionalString(payload, 'address', 5, 300);
    const contactNumber = parseContactNumber(payload, false);
    const status = payload.status === undefined ? undefined : parseStatus(payload.status);
    if (name === undefined &&
        slugInput === undefined &&
        description === undefined &&
        address === undefined &&
        contactNumber === undefined &&
        status === undefined) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'At least one field must be provided for update.');
    }
    const normalizedSlug = slugInput !== undefined ? normalizeSlug(slugInput, slugInput) : undefined;
    return {
        ...(name !== undefined ? { name } : {}),
        ...(normalizedSlug !== undefined ? { slug: normalizedSlug } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(address !== undefined ? { address } : {}),
        ...(contactNumber !== undefined ? { contactNumber } : {}),
        ...(status !== undefined ? { status } : {}),
    };
};
export const parseAssignStoreManagerInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, ['managerId']);
    if (!Object.prototype.hasOwnProperty.call(payload, 'managerId')) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'managerId is required.', { field: 'managerId' });
    }
    const value = payload.managerId;
    if (value === null || value === '') {
        return { managerId: null };
    }
    if (typeof value !== 'string' || !value.trim()) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'managerId must be a string ObjectId or null.', {
            field: 'managerId',
        });
    }
    return { managerId: value.trim() };
};
