import { ApiError } from '../utils/apiError.js';
export const notFoundHandler = (_req, _res, next) => {
    next(new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found.'));
};
export const errorHandler = (err, req, res, _next) => {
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
    const mongoError = err;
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
    if (err instanceof SyntaxError && 'body' in err) {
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
