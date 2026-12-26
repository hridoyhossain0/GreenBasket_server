import type { UserStatus } from '../../middlewares/auth.ts';
import { ApiError } from '../../utils/apiError.ts';
import { parseObjectId } from '../../utils/objectId.ts';

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const USER_STATUSES: readonly UserStatus[] = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

export interface UpdateProfileInput {
  name?: string;
  image?: string | null;
}

export interface AccountStatusUpdateInput {
  status: UserStatus;
}

export const parseUserIdParam = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{24}$/.test(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'userId must be a valid ObjectId.', { field: 'userId' });
  }
  return parseObjectId(value, 'userId').toHexString();
};

export const parseAccountStatusUpdateRequest = (body: unknown): AccountStatusUpdateInput => {
  if (!isRecord(body)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  const unknownFields = Object.keys(body).filter((key) => key !== 'status');
  if (unknownFields.length > 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', { fields: unknownFields });
  }

  if (typeof body.status !== 'string' || !USER_STATUSES.includes(body.status as UserStatus)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `status must be one of: ${USER_STATUSES.join(', ')}.`, {
      field: 'status',
      allowed: USER_STATUSES,
    });
  }

  return { status: body.status as UserStatus };
};

export const parseUpdateProfileInput = (value: unknown): UpdateProfileInput => {
  if (!isRecord(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
  }

  const allowed = ['name', 'image'];
  const unknownFields = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknownFields.length > 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request contains unsupported fields.', { fields: unknownFields });
  }

  const input: UpdateProfileInput = {};

  if ('name' in value) {
    if (typeof value.name !== 'string' || value.name.trim().length < 1 || value.name.trim().length > 120) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'name must be a string between 1 and 120 characters.', { field: 'name' });
    }
    input.name = value.name.trim();
  }

  if ('image' in value) {
    if (value.image === null) {
      input.image = null;
    } else if (typeof value.image === 'string') {
      const trimmed = value.image.trim();
      if (!trimmed) {
        input.image = null;
      } else {
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new ApiError(400, 'VALIDATION_ERROR', 'image must be a valid URL.', { field: 'image' });
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new ApiError(400, 'VALIDATION_ERROR', 'image must be an http(s) URL.', { field: 'image' });
        }
        input.image = trimmed;
      }
    } else {
      throw new ApiError(400, 'VALIDATION_ERROR', 'image must be a string URL or null.', { field: 'image' });
    }
  }

  if (Object.keys(input).length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'At least one profile field must be provided.');
  }

  return input;
};
