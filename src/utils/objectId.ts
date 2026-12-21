import { ObjectId } from 'mongodb';
import { ApiError } from './apiError.ts';

export const parseObjectId = (value: string, fieldName: string): ObjectId => {
  if (!ObjectId.isValid(value)) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid ObjectId.`, {
      field: fieldName,
    });
  }
  return new ObjectId(value);
};
