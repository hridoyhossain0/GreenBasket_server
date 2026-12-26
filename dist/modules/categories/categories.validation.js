import { ApiError } from '../../utils/apiError.js';
import { isValidSlug, slugify } from '../../utils/slug.js';
import { isSafeImageUrl } from '../../utils/url.js';
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const requireRecord = (value) => {
    if (!isRecord(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed item must be a JSON object.');
    }
    return value;
};
const rejectUnknownFields = (payload, allowed) => {
    const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
    if (unknownFields.length > 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed item contains unsupported fields.', {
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
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, {
            field,
        });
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
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, {
            field,
        });
    }
    return trimmed || null;
};
const normalizeSlug = (name, rawSlug) => {
    const source = rawSlug?.trim() ? rawSlug : name;
    const normalized = slugify(source);
    if (!normalized || !isValidSlug(normalized)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'slug must be a URL-safe lowercase kebab-case value.', {
            field: 'slug',
        });
    }
    if (normalized.length < 2 || normalized.length > 80) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'slug must be between 2 and 80 characters.', {
            field: 'slug',
        });
    }
    return normalized;
};
const parseImageUrl = (payload) => {
    const imageUrl = readNullableOptionalString(payload, 'imageUrl', 1, 1000);
    if (imageUrl && !isSafeImageUrl(imageUrl)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'imageUrl must be a safe http(s) URL or root-relative path.', { field: 'imageUrl' });
    }
    return imageUrl;
};
export const parseCategorySeedInput = (body) => {
    const payload = requireRecord(body);
    rejectUnknownFields(payload, ['name', 'slug', 'description', 'imageUrl', 'isActive']);
    const name = readRequiredString(payload, 'name', 2, 100);
    const rawSlug = readNullableOptionalString(payload, 'slug', 2, 80);
    const description = readNullableOptionalString(payload, 'description', 1, 500);
    const imageUrl = parseImageUrl(payload);
    const rawIsActive = payload.isActive;
    if (rawIsActive !== undefined && typeof rawIsActive !== 'boolean') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'isActive must be a boolean.', { field: 'isActive' });
    }
    const result = {
        name,
        slug: normalizeSlug(name, rawSlug ?? undefined),
        isActive: rawIsActive ?? true,
    };
    if (description !== undefined && description !== null)
        result.description = description;
    if (imageUrl !== undefined && imageUrl !== null)
        result.imageUrl = imageUrl;
    return result;
};
export const parseCategorySeedList = (body) => {
    if (!Array.isArray(body) || body.length === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed data must be a non-empty array.');
    }
    const inputs = body.map(parseCategorySeedInput);
    const slugs = new Set();
    for (const input of inputs) {
        if (slugs.has(input.slug)) {
            throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed data contains duplicate slugs.', {
                field: 'slug',
                value: input.slug,
            });
        }
        slugs.add(input.slug);
    }
    return inputs;
};
