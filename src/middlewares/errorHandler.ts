import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../utils/apiError.ts';

interface MongoDuplicateKeyError {
  code?: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
}

export const notFoundHandler = (_req: Request, _res: Response, next: NextFunction) => {
  next(new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found.'));
};

export const errorHandler = (err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = req.header('x-request-id') || undefined;

  if (err instanceof ApiError) {
    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
        ...(requestId ? { requestId } : {}),
      },
    });
  }

  const mongoError = err as MongoDuplicateKeyError;
  if (mongoError?.code === 11000) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'CONFLICT',
        message: 'A resource with the same unique value already exists.',
        details: {
          fields: Object.keys(mongoError.keyPattern || mongoError.keyValue || {}),
        },
        ...(requestId ? { requestId } : {}),
      },
    });
  }

  if (err instanceof SyntaxError && 'body' in (err as object)) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_JSON',
        message: 'Request body must be valid JSON.',
        ...(requestId ? { requestId } : {}),
      },
    });
  }

  console.error(err);
  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
      ...(requestId ? { requestId } : {}),
    },
  });
};
