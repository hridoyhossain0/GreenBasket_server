import { ObjectId } from 'mongodb';
import { ApiError } from '../../utils/apiError.ts';
import { isSafeImageUrl } from '../../utils/url.ts';
import {
  PRODUCT_SORTS,
  PRODUCT_UNITS,
  type CreateProductInput,
  type ListManagerProductsQuery,
  type ListProductsQuery,
  type ProductImage,
  type ProductSort,
  type ProductUnit,
  type UpdateProductInput,
} from './products.model.ts';

type UnknownRecord = Record<string, unknown>;

const MAX_PRICE_MINOR = 1_000_000_000;
const MAX_STOCK_QUANTITY = 1_000_000;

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

const readRequiredString = (payload: UnknownRecord, field: string, min: number, max: number): string => {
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

const readOptionalString = (
  payload: UnknownRecord,
  field: string,
  min: number,
  max: number,
): string | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a string.`, { field });
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`, {
      field,
    });
  }
  return trimmed;
};

const readNullableOptionalString = (
  payload: UnknownRecord,
  field: string,
  min: number,
  max: number,
): string | null | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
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

const readInteger = (
  payload: UnknownRecord,
  field: string,
  min: number,
  max: number,
): number | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be an integer between ${min} and ${max}.`, {
      field,
    });
  }
  return value;
};

const readRequiredInteger = (
  payload: UnknownRecord,
  field: string,
  min: number,
  max: number,
): number => {
  const value = readInteger(payload, field, min, max);
  if (value === undefined) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} is required.`, { field });
  }
  return value;
};

const readBoolean = (payload: UnknownRecord, field: string): boolean | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a boolean.`, { field });
  }
  return value;
};

const readObjectIdString = (payload: UnknownRecord, field: string, required: boolean): string | undefined => {
  const value = payload[field];
  if (value === undefined) {
    if (required) {
      throw new ApiError(400, 'VALIDATION_ERROR', `${field} is required.`, { field });
    }
    return undefined;
  }
  if (typeof value !== 'string' || !ObjectId.isValid(value.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be a valid ObjectId.`, { field });
  }
  return value.trim();
};

const parseUnit = (value: unknown): ProductUnit => {
  if (typeof value !== 'string' || !PRODUCT_UNITS.includes(value as ProductUnit)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `unit must be one of: ${PRODUCT_UNITS.join(', ')}.`, {
      field: 'unit',
      allowed: PRODUCT_UNITS,
    });
  }
  return value as ProductUnit;
};

const parseImage = (value: unknown): ProductImage => {
  const payload = requireRecord(value, 'image');
  rejectUnknownFields(payload, ['url', 'storageKey', 'altText']);

  const url = readRequiredString(payload, 'url', 1, 1000);
  if (!isSafeImageUrl(url)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'image.url must be a safe http(s) URL or root-relative path.', {
      field: 'image.url',
    });
  }

  const storageKey = readNullableOptionalString(payload, 'storageKey', 1, 500);
  const altText = readNullableOptionalString(payload, 'altText', 1, 300);

  return {
    url,
    ...(storageKey !== undefined && storageKey !== null ? { storageKey } : {}),
    ...(altText !== undefined && altText !== null ? { altText } : {}),
  };
};

export const assertProductPriceInvariant = (
  regularPriceMinor: number,
  discountedPriceMinor: number | null,
): void => {
  if (discountedPriceMinor !== null && discountedPriceMinor >= regularPriceMinor) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'discountedPriceMinor must be positive and less than regularPriceMinor.',
      { field: 'discountedPriceMinor' },
    );
  }
};

const parseDiscountedPrice = (payload: UnknownRecord): number | null | undefined => {
  const value = payload.discountedPriceMinor;
  if (value === undefined) return undefined;
  if (value === null) return null;
  return readRequiredInteger(payload, 'discountedPriceMinor', 1, MAX_PRICE_MINOR);
};

export const parseCreateProductInput = (body: unknown): CreateProductInput => {
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, [
    'categoryId',
    'name',
    'description',
    'image',
    'unit',
    'regularPriceMinor',
    'discountedPriceMinor',
    'stockQuantity',
    'lowStockThreshold',
    'isFeatured',
  ]);

  const categoryId = readObjectIdString(payload, 'categoryId', true)!;
  const name = readRequiredString(payload, 'name', 1, 160);
  const description = readRequiredString(payload, 'description', 1, 5000);
  const image = parseImage(payload.image);
  const unit = parseUnit(payload.unit);
  const regularPriceMinor = readRequiredInteger(payload, 'regularPriceMinor', 1, MAX_PRICE_MINOR);
  const discountedPriceMinor = parseDiscountedPrice(payload);
  const stockQuantity = readRequiredInteger(payload, 'stockQuantity', 0, MAX_STOCK_QUANTITY);
  const lowStockThreshold = readInteger(payload, 'lowStockThreshold', 0, MAX_STOCK_QUANTITY);
  const isFeatured = readBoolean(payload, 'isFeatured');

  assertProductPriceInvariant(regularPriceMinor, discountedPriceMinor ?? null);

  return {
    categoryId,
    name,
    description,
    image,
    unit,
    regularPriceMinor,
    ...(discountedPriceMinor !== undefined ? { discountedPriceMinor } : {}),
    stockQuantity,
    ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
    ...(isFeatured !== undefined ? { isFeatured } : {}),
  };
};

export const parseUpdateProductInput = (body: unknown): UpdateProductInput => {
  const payload = requireRecord(body, 'Request body');
  rejectUnknownFields(payload, [
    'categoryId',
    'name',
    'description',
    'image',
    'unit',
    'regularPriceMinor',
    'discountedPriceMinor',
    'stockQuantity',
    'lowStockThreshold',
    'isActive',
    'isFeatured',
  ]);

  const categoryId = readObjectIdString(payload, 'categoryId', false);
  const name = readOptionalString(payload, 'name', 1, 160);
  const description = readOptionalString(payload, 'description', 1, 5000);
  const image = payload.image === undefined ? undefined : parseImage(payload.image);
  const unit = payload.unit === undefined ? undefined : parseUnit(payload.unit);
  const regularPriceMinor = readInteger(payload, 'regularPriceMinor', 1, MAX_PRICE_MINOR);
  const discountedPriceMinor = parseDiscountedPrice(payload);
  const stockQuantity = readInteger(payload, 'stockQuantity', 0, MAX_STOCK_QUANTITY);
  const lowStockThreshold = readInteger(payload, 'lowStockThreshold', 0, MAX_STOCK_QUANTITY);
  const isActive = readBoolean(payload, 'isActive');
  const isFeatured = readBoolean(payload, 'isFeatured');

  if (
    categoryId === undefined &&
    name === undefined &&
    description === undefined &&
    image === undefined &&
    unit === undefined &&
    regularPriceMinor === undefined &&
    discountedPriceMinor === undefined &&
    stockQuantity === undefined &&
    lowStockThreshold === undefined &&
    isActive === undefined &&
    isFeatured === undefined
  ) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'At least one field must be provided for update.');
  }

  return {
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(image !== undefined ? { image } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(regularPriceMinor !== undefined ? { regularPriceMinor } : {}),
    ...(discountedPriceMinor !== undefined ? { discountedPriceMinor } : {}),
    ...(stockQuantity !== undefined ? { stockQuantity } : {}),
    ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    ...(isFeatured !== undefined ? { isFeatured } : {}),
  };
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

const readQueryBoolean = (payload: UnknownRecord, field: string): boolean | undefined => {
  const value = payload[field];
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ApiError(400, 'VALIDATION_ERROR', `${field} must be "true" or "false".`, { field });
};

const readQuerySort = (payload: UnknownRecord): ProductSort => {
  const value = payload.sort;
  if (value === undefined) return 'newest';
  if (typeof value !== 'string' || !PRODUCT_SORTS.includes(value as ProductSort)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `sort must be one of: ${PRODUCT_SORTS.join(', ')}.`, {
      field: 'sort',
      allowed: PRODUCT_SORTS,
    });
  }
  return value as ProductSort;
};

export const parsePageAndLimit = (query: unknown): { page: number; limit: number } => {
  const payload = requireRecord(query, 'Query parameters');
  const page = readQueryInteger(payload, 'page', 1, 100000) ?? 1;
  const limit = readQueryInteger(payload, 'limit', 1, 50) ?? 12;
  return { page, limit };
};

export const parseListManagerProductsQuery = (query: unknown): ListManagerProductsQuery => {
  const payload = requireRecord(query, 'Query parameters');
  const { page, limit } = parsePageAndLimit(payload);
  const q = readQueryString(payload, 'q', 120);
  const isActive = readQueryBoolean(payload, 'isActive');

  return {
    ...(q ? { q } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    page,
    limit,
  };
};

export const parseListProductsQuery = (query: unknown): ListProductsQuery => {
  const payload = requireRecord(query, 'Query parameters');
  const { page, limit } = parsePageAndLimit(payload);

  const q = readQueryString(payload, 'q', 120);
  const categoryId = readQueryString(payload, 'categoryId', 40);
  const storeId = readQueryString(payload, 'storeId', 40);

  if (categoryId && !ObjectId.isValid(categoryId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'categoryId must be a valid ObjectId.', {
      field: 'categoryId',
    });
  }
  if (storeId && !ObjectId.isValid(storeId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'storeId must be a valid ObjectId.', { field: 'storeId' });
  }

  const minPriceMinor = readQueryInteger(payload, 'minPriceMinor', 0, MAX_PRICE_MINOR);
  const maxPriceMinor = readQueryInteger(payload, 'maxPriceMinor', 0, MAX_PRICE_MINOR);
  if (minPriceMinor !== undefined && maxPriceMinor !== undefined && minPriceMinor > maxPriceMinor) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'minPriceMinor must not exceed maxPriceMinor.', {
      field: 'minPriceMinor',
    });
  }

  const inStock = readQueryBoolean(payload, 'inStock');
  const discounted = readQueryBoolean(payload, 'discounted');

  return {
    ...(q ? { q } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(storeId ? { storeId } : {}),
    ...(minPriceMinor !== undefined ? { minPriceMinor } : {}),
    ...(maxPriceMinor !== undefined ? { maxPriceMinor } : {}),
    ...(inStock !== undefined ? { inStock } : {}),
    ...(discounted !== undefined ? { discounted } : {}),
    sort: readQuerySort(payload),
    page,
    limit,
  };
};
