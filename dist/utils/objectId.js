import { ObjectId } from 'mongodb';
import { ApiError } from './apiError.js';
export const parseObjectId = (value, fieldName) => {
    if (!ObjectId.isValid(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid ObjectId.`, {
            field: fieldName,
        });
    }
    return new ObjectId(value);
};
