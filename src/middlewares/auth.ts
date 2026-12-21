import type { NextFunction, Request, Response } from 'express';
import { ObjectId } from 'mongodb';
import { ApiError } from '../utils/apiError.ts';

export type UserRole = 'CUSTOMER' | 'STORE_MANAGER' | 'ADMIN';
export type UserStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

export interface AuthUser {
  id: string;
  role: UserRole;
  status: UserStatus;
  assignedStoreId: string | null;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

const VALID_ROLES: readonly UserRole[] = ['CUSTOMER', 'STORE_MANAGER', 'ADMIN'];
const VALID_STATUSES: readonly UserStatus[] = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

const parseOptionalObjectId = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return value;
};

export const requireAuth = (req: Request, _res: Response, next: NextFunction) => {
  const userId = req.header('x-user-id');
  const role = req.header('x-user-role');
  const status = req.header('x-user-status') || 'ACTIVE';
  const assignedStoreId = req.header('x-user-assigned-store-id');

  // Temporary dev auth bridge until Better Auth + JWT verification is wired.
  // It enforces role/status shape but is NOT production auth.
  if (!userId || !ObjectId.isValid(userId)) {
    return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
  }
  if (!role || !VALID_ROLES.includes(role as UserRole)) {
    return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
  }
  if (!VALID_STATUSES.includes(status as UserStatus)) {
    return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
  }

  req.authUser = {
    id: userId,
    role: role as UserRole,
    status: status as UserStatus,
    assignedStoreId: parseOptionalObjectId(assignedStoreId),
  };

  if (req.authUser.status !== 'ACTIVE') {
    return next(new ApiError(403, 'ACCOUNT_INACTIVE', 'Your account is not active.'));
  }

  return next();
};

export const requireRole = (...roles: UserRole[]) => {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
    }
    if (!roles.includes(req.authUser.role)) {
      return next(new ApiError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
    }
    return next();
  };
};
