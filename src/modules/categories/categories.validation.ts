import { ApiError } from '../../utils/apiError.ts';
import { isValidSlug, slugify } from '../../utils/slug.ts';
import { isSafeImageUrl } from '../../utils/url.ts';
import type { SeedCategoryInput } from './categories.model.ts';

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireRecord = (value: unknown): UnknownRecord => {
  if (!isRecord(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed item must be a JSON object.');
  }
  return value;
};

const rejectUnknownFields = (payload: UnknownRecord, allowed: readonly string[]) => {
  const unknownFields = Object.keys(payload).filter((key) => !allowed.includes(key));
  if (unknownFields.length > 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed item contains unsupported fields.', {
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

const normalizeSlug = (name: string, rawSlug?: string): string => {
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

const parseImageUrl = (payload: UnknownRecord): string | null | undefined => {
  const imageUrl = readNullableOptionalString(payload, 'imageUrl', 1, 1000);
  if (imageUrl && !isSafeImageUrl(imageUrl)) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'imageUrl must be a safe http(s) URL or root-relative path.',
      { field: 'imageUrl' },
    );
  }
  return imageUrl;
};

export const parseCategorySeedInput = (body: unknown): SeedCategoryInput & { slug: string } => {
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

  const result: SeedCategoryInput & { slug: string } = {
    name,
    slug: normalizeSlug(name, rawSlug ?? undefined),
    isActive: rawIsActive ?? true,
  };

  if (description !== undefined && description !== null) result.description = description;
  if (imageUrl !== undefined && imageUrl !== null) result.imageUrl = imageUrl;

  return result;
};

export const parseCategorySeedList = (body: unknown): Array<SeedCategoryInput & { slug: string }> => {
  if (!Array.isArray(body) || body.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Category seed data must be a non-empty array.');
  }

  const inputs = body.map(parseCategorySeedInput);
  const slugs = new Set<string>();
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
