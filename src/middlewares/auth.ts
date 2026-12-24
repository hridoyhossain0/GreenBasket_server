import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { ObjectId } from 'mongodb';
import db from '../config/db.ts';
import {
  BETTER_AUTH_BASE_URL,
  BETTER_AUTH_JWT_AUDIENCE,
  BETTER_AUTH_JWT_ISSUER,
  BETTER_AUTH_USER_COLLECTION,
} from '../config/env.ts';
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

interface StoredAuthUser {
  _id: ObjectId;
  role?: unknown;
  status?: unknown;
  assignedStoreId?: unknown;
}

const VALID_ROLES: readonly UserRole[] = ['CUSTOMER', 'STORE_MANAGER', 'ADMIN'];
const VALID_STATUSES: readonly UserStatus[] = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];

let cachedJwks: { url: string; key: JWTVerifyGetKey } | null = null;

const ALLOWED_ALGORITHMS = ['EdDSA'];

const getJwks = (): JWTVerifyGetKey => {
  const url = new URL('/api/auth/jwks', BETTER_AUTH_BASE_URL()).toString();
  if (!cachedJwks || cachedJwks.url !== url) {
    cachedJwks = {
      url,
      // jose caches JWKS (10m) and refreshes immediately on unknown kid.
      key: createRemoteJWKSet(new URL(url), { cooldownDuration: 0 }),
    };
  }
  return cachedJwks.key;
};

const getBearerToken = (req: Request): string => {
  const header = req.header('authorization');
  if (!header) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  return token;
};

const normalizeObjectIdString = (value: unknown, fieldName: string): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof ObjectId) return value.toHexString();
  if (typeof value === 'string' && ObjectId.isValid(value)) return value;
  throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication token is invalid.', { field: fieldName });
};

const normalizeRequiredObjectIdString = (value: unknown): string => {
  const normalized = normalizeObjectIdString(value, 'sub');
  if (!normalized) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication token is invalid.');
  }
  return normalized;
};

const normalizeRole = (value: unknown): UserRole => {
  if (typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value)) {
    return value as UserRole;
  }
  throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
};

const normalizeStatus = (value: unknown): UserStatus => {
  if (typeof value === 'string' && (VALID_STATUSES as readonly string[]).includes(value)) {
    return value as UserStatus;
  }
  throw new ApiError(403, 'ACCOUNT_INACTIVE', 'This account is inactive.');
};

const loadTrustedUser = async (userId: string): Promise<AuthUser> => {
  const objectId = new ObjectId(userId);
  const user = await db.collection<StoredAuthUser>(BETTER_AUTH_USER_COLLECTION()).findOne(
    { _id: objectId },
    { projection: { role: 1, status: 1, assignedStoreId: 1 } },
  );

  if (!user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  const role = normalizeRole(user.role);
  const status = normalizeStatus(user.status);
  const assignedStoreId = normalizeObjectIdString(user.assignedStoreId ?? null, 'assignedStoreId');

  return {
    id: objectId.toHexString(),
    role,
    status,
    assignedStoreId,
  };
};

export const requireAuth = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const token = getBearerToken(req);

    const { payload } = await jwtVerify(token, getJwks(), {
      algorithms: ALLOWED_ALGORITHMS,
      issuer: BETTER_AUTH_JWT_ISSUER(),
      audience: BETTER_AUTH_JWT_AUDIENCE(),
    });

    const userId = normalizeRequiredObjectIdString(payload.sub);
    const authUser = await loadTrustedUser(userId);

    if (authUser.status !== 'ACTIVE') {
      throw new ApiError(403, 'ACCOUNT_INACTIVE', 'This account is inactive.');
    }

    // Never trust x-user-* headers or token role/status claims for authorization.
    req.authUser = authUser;
    next();
  } catch (error) {
    if (error instanceof ApiError) {
      next(error);
      return;
    }

    // jose errors (signature/expiry/claims/JWKS fetch/parse) are treated as unauthenticated.
    next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
  }
};

export const requireActiveAccount = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.authUser) {
    return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
  }

  if (req.authUser.status !== 'ACTIVE') {
    return next(new ApiError(403, 'ACCOUNT_INACTIVE', 'This account is inactive.'));
  }

  next();
};

export const requireRole = (...roles: UserRole[]) => {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return next(new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
    }

    if (!roles.includes(req.authUser.role)) {
      return next(new ApiError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
    }

    next();
  };
};

export const getAuthUserOrThrow = (req: Request): AuthUser => {
  if (!req.authUser) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  return req.authUser;
};
