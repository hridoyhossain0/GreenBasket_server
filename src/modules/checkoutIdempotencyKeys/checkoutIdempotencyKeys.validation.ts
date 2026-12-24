import { ApiError } from '../../utils/apiError.ts';

export const parseIdempotencyKey = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required.', {
      field: 'Idempotency-Key',
    });
  }

  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiError(
      400,
      'IDEMPOTENCY_KEY_INVALID',
      'Idempotency-Key must be 8-128 printable characters.',
      { field: 'Idempotency-Key' },
    );
  }

  return trimmed;
};
